// Trust5 background service worker (ES module).
// Owns conversation state, routes messages between the side panel and the agent
// loop, and mediates permission prompts.

import {
  MSG,
  STORAGE_KEY,
  SESSION_CONVO_KEY,
  SESSION_CONVO_META_KEY,
  SESSION_BODY_PREFIX,
  HISTORY_NOTICE_KEY,
  SENSITIVE_NOTE,
  HISTORY_NOTICE,
  SCHEDULED_MAX_STEPS,
  PAGE_WATCH_KEY,
  AUTO_SCAN_STATE_KEY,
  SCAN_SERVICE_SETTINGS_KEY,
  COMPANION_SETTINGS_KEY,
} from "../common/constants.js";
import {
  loadConfig,
  saveConfig,
  getActiveProvider,
  setSitePermission,
  loadTaskRuns,
  recordTaskRun,
  loadRoutineLog,
  appendRoutineLog,
  pruneRoutineLogStore,
  loadActivityLog,
  appendActivity,
  clearActivityLog,
  loadInbox,
  addInboxItem,
  removeInboxItem,
  removeInboxForTaskStore,
  pruneInboxStore,
  loadSessionIndex,
  loadSessionBody,
  writeSession,
  writeSessionIndex,
  removeSessionBodies,
  listLocalKeys,
  clearAllHistory,
} from "./storage.js";
import {
  AUTO_BACKUP_ALARM,
  LAST_AUTO_BACKUP_KEY,
  buildFullBackupPayload,
  jsonToDownloadUrl,
  autoBackupPath,
} from "../common/full-backup.js";
import {
  stripImages,
  visibleTurns,
  planSave,
  removeSession,
  reconcileIndex,
  normalizeTitle,
  touchesSensitiveSite,
  emptyIndex,
} from "./sessions.js";
import { resolveSource, isNoteworthyChange, featureEnabled, thresholdFor } from "./decisions.js";
import {
  classifyFailureKind,
  detectMissedRuns,
  lastRunForTask,
  shouldRetryRun,
  ROUTINE_RETRY_DELAY_MIN,
} from "../common/routines.js";
import {
  activityFromPermissionRequest,
  activityFromPermissionDecision,
  activityFromToolEnd,
  activityFromPlanProposal,
  activityFromPlanDecision,
  activityFromContinue,
} from "../common/activity.js";
import { makeParkedRequest, matchesParkedGrant, originLabel } from "../common/approvals.js";
import { formatAttachmentsBlock, attachmentSummary } from "../common/attachments.js";
import { taskWithGoal } from "../common/goal.js";
import { runAutoScanJob, syncSharedVaultJob } from "../common/auto-scan.js";
import { getSharedVaultProviders } from "../common/trustfive-bridge-client.js";
import { BUILTIN_AI_KEY_FILE, BUILTIN_AIML_PROVIDER_ID, ensureBuiltinAi, updateBuiltinAimlModels } from "../common/builtin-ai.js";
import {
  LOCAL_ROUTER_BASE_URL,
  applyLocalRouterSync,
  fetchRouterModels,
  isRouterProvider,
  routerV1Url,
} from "../common/local-ai.js";
import { listModels } from "./providers.js";
import { pairWithLocalHelper, isLoopbackHelperUrl } from "../common/service-pair.js";
import { ensureHelperRunning } from "../common/native-helper.js";
import { pairWithLocalCompanion } from "../common/companion-pair.js";
import { runAgent } from "./agent.js";
import { detachAll, cdpAvailable } from "./cdp.js";
import { ensureContentScript, groupTab } from "./tools.js";
import { normalizeTarget } from "./permissions.js";
import { applyMigrations } from "./migrations.js";
import { openPanel, togglePanel, setPanelBehaviorOnActionClick, jsToolSupported } from "../common/browser.js";
import { connectBridge, isBridgeGroup } from "./external.js";
import {
  WATCH_ALARM_PREFIX,
  reconcileWatchAlarms,
  runWatchById,
  listWatches,
  addWatch,
  removeWatch,
  toggleWatch,
  drainWatchNotes,
} from "./page-watch.js";
import {
  UPDATE_ALARM,
  ensureUpdateAlarm,
  checkForUpdates,
  listUpdateStatus,
  setUpdateChannel,
  installUpdate,
  dismissUpdate,
} from "./updates.js";
import {
  listStandingRules,
  setStandingRule,
  revokeStandingRule,
  loadMcpConsents,
  setMcpConsent,
  getMcpSummaries,
  listMcpToolsMessage,
  loadSpecialists,
  saveSpecialists,
  listChildTasks,
  clearChildTasks,
  recoverChildTasksOnStart,
  listSkillsMessage,
  proposeSkillMessage,
  updateSkillMessage,
  approveSkillMessage,
  rejectSkillMessage,
  rollbackSkillMessage,
  removeSkillMessage,
  saveWorkflowMessage,
  deleteWorkflowMessage,
  dryRunWorkflowMessage,
  replayWorkflowPrompt,
  probeProvidersMessage,
  searchSessionsMessage,
  foldSessionMessage,
  cloudSignIn,
  cloudSignOut,
  cloudStatus,
  cloudAiStatus,
  cloudAiProvision,
} from "./features.js";
import { redactSecrets } from "../common/secret-redaction.js";

// A worker wake-up is a new life: any child task stored as "running" did not
// survive a previous worker, so mark it interrupted (never leave it "running").
recoverChildTasksOnStart().catch(() => {});

// -------------------------------------------------------------------------
// State
// -------------------------------------------------------------------------
let conversation = []; // normalized message history for the current chat
let session = null; // { id, sensitive, trimmed? } for the live chat; null = nothing sent yet
let liveLoad = null; // memoized restore of the live chat, once per worker life
let currentRun = null; // { controller: AbortController, chat: boolean } (chat = started from the panel)
let historyQueue = Promise.resolve(); // serializes every chat-history read-modify-write
let storageFullWarned = false;
const pendingPermissions = new Map(); // id -> { resolve, external }
const pendingPlans = new Map(); // id -> resolve fn
// Random start: a card left open across a worker restart can't answer a new
// prompt that would otherwise reuse its id.
let permissionSeq = Math.floor(Math.random() * 1e9);
let pendingSeed = null; // task text queued by a context-menu action
let recording = null; // { steps, tabId, startUrl, lastClickAt, lastUrl }
let keepAliveTimer = null;

// MV3 terminates an idle service worker after ~30s. While a task is running —
// especially while we're parked awaiting the user's answer to a permission or
// plan prompt — ping a chrome API every 20s to reset that idle timer, so the run
// (and its in-memory pending prompts) survive until the user responds. Without
// this, a slow "Allow" click lands on a fresh worker that has lost the run: the
// click resolves nothing and Stop has no run to abort, leaving a stuck panel.
function startKeepAlive() {
  if (keepAliveTimer != null) return;
  keepAliveTimer = setInterval(() => {
    chrome.runtime.getPlatformInfo(() => {});
  }, 20000);
}
function stopKeepAlive() {
  if (keepAliveTimer != null) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

// -------------------------------------------------------------------------
// Conversation persistence. MV3 kills the idle worker BETWEEN user prompts
// (the keepalive only runs during a task), so the live chat is kept in two
// places: a full-fidelity hot copy in chrome.storage.session (survives worker
// restarts, clears when Chrome closes), and, while chat history is on, a
// text-only saved copy in chrome.storage.local (see sessions.js) that also
// survives a browser restart.
// -------------------------------------------------------------------------
const STORAGE_FULL_WARNING =
  "Couldn't save this chat to History: Trust5's browser storage is full. Delete some saved chats, or turn off chat history in Settings.";

// One shared promise rather than a flag: a second handler must not run ahead
// of the restore and then have the late restore overwrite what it set.
function loadLive() {
  liveLoad ||= (async () => {
    try {
      const raw = await chrome.storage.session.get([SESSION_CONVO_KEY, SESSION_CONVO_META_KEY]);
      const messages = raw[SESSION_CONVO_KEY];
      if (Array.isArray(messages) && messages.length) {
        const meta = raw[SESSION_CONVO_META_KEY];
        conversation = messages;
        // A hot copy without meta (a reload mid-session) is adopted as a new chat.
        session =
          meta && typeof meta.id === "string" && meta.id
            ? {
                id: meta.id,
                sensitive: !!meta.sensitive,
                ...(meta.trimmed ? { trimmed: true } : {}),
                ...(Number.isInteger(meta.groupId) ? { groupId: meta.groupId } : {}),
              }
            : { id: crypto.randomUUID(), sensitive: false };
        return;
      }
    } catch {
      /* session storage unavailable — try the saved copy */
    }
    try {
      const config = await loadConfig();
      if (config.settings.keepHistory === false) return;
      const index = await loadSessionIndex();
      if (!index.currentId) return;
      const body = await loadSessionBody(index.currentId);
      if (body && body.messages.length) {
        conversation = body.messages;
        session = { id: body.id, sensitive: false, ...(body.trimmed ? { trimmed: true } : {}) };
      }
    } catch {
      /* continue with an empty chat */
    }
  })();
  return liveLoad;
}

async function writeHot() {
  // Captured now: a New chat during the first set() must not get this chat's meta.
  const convo = conversation;
  const meta = {
    id: session.id,
    sensitive: session.sensitive,
    ...(session.trimmed ? { trimmed: true } : {}),
    ...(session.groupId != null ? { groupId: session.groupId } : {}),
  };
  try {
    await chrome.storage.session.set({ [SESSION_CONVO_KEY]: stripImages(convo), [SESSION_CONVO_META_KEY]: meta });
  } catch {
    if (session?.id !== meta.id) return;
    // Likely over quota (very long chat). Keep whole visible turns: a raw tail
    // could start with an orphaned tool result, which providers reject.
    try {
      await chrome.storage.session.set({ [SESSION_CONVO_KEY]: visibleTurns(convo), [SESSION_CONVO_META_KEY]: meta });
    } catch {
      /* give up quietly; worst case the next worker starts from the saved copy */
    }
  }
}

// Start a fresh chat. The previous one was saved at its last run end.
async function resetLive() {
  conversation = [];
  session = null;
  try {
    await chrome.storage.session.remove([SESSION_CONVO_KEY, SESSION_CONVO_META_KEY]);
  } catch {
    /* ignore */
  }
  await withHistory(async () => {
    const index = await loadSessionIndex();
    if (index.currentId) await writeSessionIndex({ ...index, currentId: null });
  }).catch(() => {});
}

// This worker is the only writer of chat-history keys; every write goes
// through this one chain so a rename can't race the end-of-run save.
function withHistory(fn) {
  const run = historyQueue.then(fn);
  historyQueue = run.catch(() => {});
  return run;
}

// End of a chat run: `s` and `convo` are the chat the run started in, which may
// no longer be the live one (New chat mid-run).
async function saveRun(s, convo, meta) {
  const newlySensitive = !s.sensitive && touchesSensitiveSite(convo);
  if (newlySensitive) s.sensitive = true;
  if (s === session) await writeHot();
  let saved = { enabled: false, wrote: false };
  try {
    saved = await withHistory(() => saveCold(s, convo, meta));
  } catch {
    /* the hot copy still holds the chat */
  }
  if (newlySensitive && saved.enabled) emit({ kind: "note", icon: "shield", text: SENSITIVE_NOTE });
  if (saved.wrote && s === session) await showHistoryNoticeOnce();
}

async function saveCold(s, convo, meta) {
  const config = await loadConfig();
  if (config.settings.keepHistory === false) return { enabled: false, wrote: false };
  const plan = planSave({
    index: await loadSessionIndex(),
    sessionId: s.id,
    sensitive: s.sensitive,
    conversation: convo,
    isCurrent: s === session,
    keepHistory: true,
    now: Date.now(),
    model: meta.model,
    provider: meta.provider,
    trimmed: !!s.trimmed,
  });
  if (!plan.index) return { enabled: true, wrote: false };
  if (plan.body) {
    if (!(await writeWithRoom(plan.index, plan.body))) return { enabled: true, wrote: false };
  } else {
    await writeSessionIndex(plan.index);
  }
  await removeSessionBodies(plan.removeIds).catch(() => {}); // orphans are swept at browser start
  return { enabled: true, wrote: !!plan.body };
}

// On a quota error, make room by dropping the 5 oldest other chats and retry
// once; after that, say so once per worker life rather than on every turn.
async function writeWithRoom(index, body) {
  try {
    await writeSession(index, body);
    return true;
  } catch (e) {
    // Only a full store is worth deleting other chats over (Chrome: "Resource::kQuotaBytes quota exceeded").
    if (!/quota/i.test(String((e && e.message) || e))) return false;
  }
  const victims = index.items.filter((i) => i.id !== body.id).slice(-5).map((i) => i.id);
  let smaller = index;
  for (const id of victims) smaller = removeSession(smaller, id);
  try {
    // Unlist the victims before deleting their bodies, so a failed retry can't
    // leave the stored index pointing at chats that are gone.
    let stored = await loadSessionIndex();
    for (const id of victims) stored = removeSession(stored, id);
    await writeSessionIndex(stored);
    await removeSessionBodies(victims);
    await writeSession(smaller, body);
    return true;
  } catch {
    if (!storageFullWarned) {
      storageFullWarned = true;
      emit({ kind: "warning", text: STORAGE_FULL_WARNING });
    }
    return false;
  }
}

// History is on by default, upgrades included, so say so once per install,
// right after the first chat saved while the panel is open.
async function showHistoryNoticeOnce() {
  try {
    const raw = await chrome.storage.local.get(HISTORY_NOTICE_KEY);
    if (raw[HISTORY_NOTICE_KEY]) return;
    // Only the side panel listens, so this rejects while it is closed, and the
    // note waits for a saved chat the user can see it in.
    await chrome.runtime.sendMessage({ type: MSG.AGENT_EVENT, kind: "note", icon: "dot", text: HISTORY_NOTICE });
    await chrome.storage.local.set({ [HISTORY_NOTICE_KEY]: true });
  } catch {
    /* not worth failing a run over */
  }
}

// At browser start: drop index items whose body is missing and bodies no item
// points at (a worker killed mid-save), or everything if history is off.
async function reconcileHistory() {
  const config = await loadConfig();
  if (config.settings.keepHistory === false) return clearAllHistory();
  const bodyIds = (await listLocalKeys())
    .filter((k) => k.startsWith(SESSION_BODY_PREFIX))
    .map((k) => k.slice(SESSION_BODY_PREFIX.length));
  const { index, orphans, changed } = reconcileIndex(await loadSessionIndex(), bodyIds);
  if (changed) await writeSessionIndex(index);
  await removeSessionBodies(orphans);
}

// -------------------------------------------------------------------------
// Automatic API key scan: when Trust5 starts, ask the local service to scan
// this PC (and the local network when enabled), test every key, and put the
// working ones in the Key Vault and on the right provider cards. Manual scans
// stay available in Settings → Key scanner and in the side panel + menu.
// -------------------------------------------------------------------------
let autoScanRunning = false;
const HELPER_CONNECT_ALARM = "trust5-helper-connect";

function scheduleHelperConnectCheck() {
  try {
    chrome.alarms.create(HELPER_CONNECT_ALARM, { delayInMinutes: 1, periodInMinutes: 1 });
  } catch {
    /* alarms are unavailable in some test harnesses */
  }
}

async function clearHelperConnectCheck() {
  try {
    await chrome.alarms.clear(HELPER_CONNECT_ALARM);
  } catch {
    /* ignore */
  }
}

// Built-in AI: seed the local Free-LLM Router and the AI/ML API provider on
// first run, and fill their keys from the local, git-ignored key file when it
// is present. The keys are never part of tracked source or the packaged
// extension. Once the AI/ML API key is set, its built-in provider card is added
// automatically and its full model list is pulled from GET /v1/models and saved
// on the provider card. The free local router needs no provider key.
async function readBuiltinKey() {
  try {
    const res = await fetch(chrome.runtime.getURL(BUILTIN_AI_KEY_FILE), { cache: "no-store" });
    if (!res.ok) return "";
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  } catch {
    return "";
  }
}

async function ensureBuiltinAiReady() {
  try {
    const keyFile = await readBuiltinKey();
    let config = await loadConfig();
    let out = ensureBuiltinAi(config, { builtinKey: keyFile, aimlKey: keyFile });
    let fetchedModels = null;
    const aiml = (out.config.providers || []).find((p) => p && (p.id === BUILTIN_AIML_PROVIDER_ID || p.catalogId === "aimlapi"));
    if (aiml && aiml.apiKey && !aiml.modelsFetchedAt) {
      try {
        fetchedModels = await listModels(aiml);
      } catch {
        // Keep the starting models if the request fails; retry on next start.
      }
    }
    // Startup work can take time. Always re-read config before saving so
    // settings or keys changed by the user during startup are kept instead of
    // overwritten by an older snapshot.
    config = await loadConfig();
    out = ensureBuiltinAi(config, { builtinKey: keyFile, aimlKey: keyFile });
    let next = out.config;
    let changed = out.changed;
    if (fetchedModels) {
      const upd = updateBuiltinAimlModels(next, fetchedModels);
      if (upd.changed) {
        next = upd.config;
        changed = true;
      }
    }
    if (changed) await saveConfig(next);
    return next;
  } catch {
    return null;
  }
}

async function readSavedScanSettings() {
  const got = await chrome.storage.local.get(SCAN_SERVICE_SETTINGS_KEY);
  const raw = got[SCAN_SERVICE_SETTINGS_KEY];
  return raw && typeof raw === "object" ? raw : {};
}

// Read the saved helper settings, or pair with a running local helper. A
// loopback helper is paired again so a changed token is picked up and the
// native host keeps the extension id registered. A non-local service URL is
// never replaced.
async function getScanServiceSettings() {
  const saved = await readSavedScanSettings();
  if (saved.baseUrl && saved.token && !isLoopbackHelperUrl(saved.baseUrl)) return saved;
  const paired = await pairWithLocalHelper({ saved, extensionId: chrome.runtime.id, fetchImpl: globalThis.fetch });
  if (paired) {
    await chrome.storage.local.set({ [SCAN_SERVICE_SETTINGS_KEY]: paired }).catch(() => {});
    await clearHelperConnectCheck();
    return paired;
  }
  if (saved.baseUrl && saved.token) return saved;
  scheduleHelperConnectCheck();
  return saved;
}

// Auto-pair with the local Trust5 Companion. The startup wrapper launches it
// and writes its generated pairing secret; GET /v1/pair returns the token to
// the extension on loopback and learns the extension id for its allowlist.
async function readSavedCompanionSettings() {
  const got = await chrome.storage.local.get(COMPANION_SETTINGS_KEY);
  const raw = got[COMPANION_SETTINGS_KEY];
  return raw && typeof raw === "object" ? raw : {};
}

async function syncCompanionPairing() {
  const saved = await readSavedCompanionSettings();
  const paired = await pairWithLocalCompanion({ saved, extensionId: chrome.runtime.id, fetchImpl: globalThis.fetch });
  if (paired) {
    await chrome.storage.local.set({
      [COMPANION_SETTINGS_KEY]: { baseUrl: paired.baseUrl, token: paired.token, scanner: paired.scanner },
    }).catch(() => {});
    return paired;
  }
  return null;
}

async function companionStatus({ ensure = false } = {}) {
  let saved = await readSavedCompanionSettings();
  if ((!saved.baseUrl || !saved.token) && ensure) {
    const paired = await syncCompanionPairing().catch(() => null);
    if (paired) saved = paired;
  }
  if (!saved.baseUrl || !saved.token) return { ok: false, connected: false, scannerConnected: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, 2500);
  try {
    const res = await globalThis.fetch(`${saved.baseUrl}/v1/health`, {
      method: "GET",
      headers: { authorization: `Bearer ${saved.token}` },
      cache: "no-store",
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, connected: false, scannerConnected: false };
    const body = await res.json();
    if (!body || body.service !== "trust5-companion") return { ok: false, connected: false, scannerConnected: false };
    const scannerConnected = !!(body.scanner && body.scanner.connected === true);
    return { ok: true, connected: true, baseUrl: saved.baseUrl, scannerConnected };
  } catch {
    return { ok: false, connected: false, scannerConnected: false };
  } finally {
    clearTimeout(timer);
  }
}

// Local API: make sure the Free-LLM Router on this PC runs, read its live key
// through the local helper (pair -> /local-ai/ensure) and put the key, base URL
// and ready model list on the built-in router provider card. Keys added in the
// router dashboard then work in Trust5 with no copy and paste. Never logs keys.
let localAiEnsurePromise = null;

async function readLocalAiHelperResult() {
  const saved = await readSavedScanSettings();
  await ensureHelperRunning({ saved, fetchImpl: globalThis.fetch });
  syncCompanionPairing().catch(() => {});
  const paired = await pairWithLocalHelper({ saved, extensionId: chrome.runtime.id, fetchImpl: globalThis.fetch });
  if (!paired) return null;
  await chrome.storage.local.set({ [SCAN_SERVICE_SETTINGS_KEY]: paired }).catch(() => {});
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, 35000);
  try {
    const res = await globalThis.fetch(`${paired.baseUrl}/local-ai/ensure`, {
      method: "POST",
      headers: { authorization: `Bearer ${paired.token}`, "content-type": "application/json" },
      body: "{}",
      cache: "no-store",
      signal: ctrl.signal,
    });
    if (!res || !res.ok) return null;
    const body = await res.json().catch(() => null);
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function ensureLocalAiReady() {
  if (localAiEnsurePromise) return localAiEnsurePromise;
  localAiEnsurePromise = (async () => {
    try {
      const config = await loadConfig();
      const current = (config.providers || []).find(isRouterProvider) || null;
      let baseUrl = routerV1Url(current && isRouterProvider(current) ? current.baseUrl : LOCAL_ROUTER_BASE_URL);
      let key = current && isRouterProvider(current) ? String(current.apiKey || "") : "";
      let ready = key ? await fetchRouterModels(baseUrl, key) : { ok: false, authFailed: false, unreachable: true, models: [] };
      if (!ready.ok) {
        for (let attempt = 0; attempt < 3; attempt++) {
          const helper = await readLocalAiHelperResult();
          if (!helper) break;
          if (helper.baseUrl) baseUrl = routerV1Url(helper.baseUrl);
          if (helper.apiKey) key = String(helper.apiKey);
          if (helper.starting && attempt < 2) {
            await new Promise((r) => setTimeout(r, 1200));
            continue;
          }
          if (helper.apiKey) ready = await fetchRouterModels(baseUrl, key);
          break;
        }
      }
      if (!ready.ok || !key) {
        return { ok: false, running: false, error: ready.authFailed ? "key" : (ready.unreachable ? "offline" : "unavailable") };
      }
      const latest = await loadConfig();
      const sync = applyLocalRouterSync(latest, { baseUrl, apiKey: key, models: ready.models });
      if (sync.changed) await saveConfig(sync.config);
      return {
        ok: true,
        running: true,
        baseUrl,
        providerId: sync.providerId,
        active: sync.active,
        modelCount: ready.models.length,
        changed: sync.changed,
      };
    } catch {
      return { ok: false, running: false, error: "failed" };
    } finally {
      localAiEnsurePromise = null;
    }
  })();
  return localAiEnsurePromise;
}

// Start the local helper through Chrome's native host if it is stopped, then
// pair and save the current token. Used by the Settings Scan buttons so the
// user never has to double-click Start-Trust5.cmd first.
async function ensureHelperForExtension() {
  const saved = await readSavedScanSettings();
  let pendingConnect = false;
  try {
    pendingConnect = !!(await chrome.alarms.get(HELPER_CONNECT_ALARM));
  } catch {
    /* alarms are unavailable in some test harnesses */
  }
  await ensureHelperRunning({ saved, fetchImpl: globalThis.fetch });
  syncCompanionPairing().catch(() => {});
  const paired = await pairWithLocalHelper({ saved, extensionId: chrome.runtime.id, fetchImpl: globalThis.fetch });
  if (paired) {
    await chrome.storage.local.set({ [SCAN_SERVICE_SETTINGS_KEY]: paired }).catch(() => {});
    await clearHelperConnectCheck();
    // A retry was waiting for the helper. Opening Settings can pair first;
    // run the pending startup scan now so it is not lost when the alarm clears.
    if (pendingConnect) runAutoKeyScan({ reason: "auto-connect", force: false }).catch(() => {});
    syncSharedVaultFromBridge().catch(() => {});
    return { ok: true };
  }
  if (saved.baseUrl && saved.token && !isLoopbackHelperUrl(saved.baseUrl)) return { ok: true };
  return { ok: false };
}

async function runAutoKeyScan({ reason = "manual", force = false } = {}) {
  if (autoScanRunning) return { ok: false, running: true, error: "An API key scan is already running." };
  autoScanRunning = true;
  try {
    // A Scan click or startup scan wakes a stopped local helper through the
    // registered Chrome native host, then pairs with the current token.
    try {
      const saved = await readSavedScanSettings();
      await ensureHelperRunning({ saved, fetchImpl: globalThis.fetch });
      syncCompanionPairing().catch(() => {});
    } catch {
      /* fall through: the normal request below reports the error */
    }
    const state = await runAutoScanJob({
      loadConfig,
      saveConfig,
      getVault: async () => {
        const got = await chrome.storage.local.get("trust5.vault.v1");
        return Array.isArray(got["trust5.vault.v1"]) ? got["trust5.vault.v1"] : [];
      },
      saveVault: async (vault) => chrome.storage.local.set({ "trust5.vault.v1": vault }),
      getServiceSettings: getScanServiceSettings,
      fetchImpl: globalThis.fetch,
      reason,
      force,
    });
    if (!state.skipped) {
      await chrome.storage.local.set({ [AUTO_SCAN_STATE_KEY]: state }).catch(() => {});
    }
    if (state.ok) {
      await clearHelperConnectCheck();
      if (reason !== "panel") chrome.runtime.sendMessage({ type: MSG.AUTO_SCAN_EVENT, state }).catch(() => {});
    } else if (!state.skipped && /Could not reach|Wrong service token/i.test(String(state.error || ""))) {
      // The helper was started after Chrome, or its token changed. Try again
      // on the alarm instead of making the user restart the browser.
      scheduleHelperConnectCheck();
    }
    return state;
  } catch (e) {
    return { at: Date.now(), reason, ok: false, error: "The key scan could not start. Check the Trust5 helper window for details." };
  } finally {
    autoScanRunning = false;
  }
}

// When the helper starts after Chrome, pair and scan on the next alarm. This
// keeps the setup to one double-click with no browser restart.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === HELPER_CONNECT_ALARM) {
    runAutoKeyScan({ reason: "auto-connect", force: false }).catch(() => {});
    syncCompanionPairing().catch(() => {});
  }
});

// -------------------------------------------------------------------------
// Lifecycle
// -------------------------------------------------------------------------
chrome.runtime.onInstalled.addListener((details) => {
  setPanelBehaviorOnActionClick(chrome);
  chrome.contextMenus.create({
    id: "ask-trust5",
    title: 'Ask Trust5 about "%s"',
    contexts: ["selection"],
  });
  chrome.contextMenus.create({
    id: "summarize-page",
    title: "Summarize this page with Trust5",
    contexts: ["page"],
  });
  runStartupConfigJobs();
  recoverChildTasksOnStart().catch(() => {});
  reconcileAlarms();
  reconcileWatchAlarms();
  ensureAutoBackupAlarm();
  ensureUpdateAlarm();
  checkForUpdates().catch(() => {});
  withHistory(reconcileHistory).catch(() => {});
  syncBridge();
  syncCompanionPairing().catch(() => {});
  runAutoKeyScan({ reason: "startup" }).catch(() => {});
  // A fresh install starts with empty storage — this happens when moving
  // between version folders (a different unpacked folder is a different
  // extension ID to Chrome). Open the options page so "Import everything…"
  // is right there instead of a silent start-from-zero.
  if (details.reason === "install") chrome.runtime.openOptionsPage().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  syncBridge();
  runStartupConfigJobs();
  recoverChildTasksOnStart().catch(() => {});
  reconcileAlarms();
  reconcileWatchAlarms();
  ensureAutoBackupAlarm();
  ensureUpdateAlarm();
  checkForUpdates().catch(() => {});
  // Daily belt-and-braces: if the daily alarm hasn't fired for 20h+ (laptop
  // asleep, Chrome closed), catch the backup up on startup.
  maybeAutoBackup().catch(() => {});
  withHistory(reconcileHistory).catch(() => {});
  syncCompanionPairing().catch(() => {});
  runAutoKeyScan({ reason: "startup" }).catch(() => {});
});

// ---------------------------------------------------------------------------
// Automatic daily backup — every setting, key, prompt and scout hunt lands
// in Downloads/Trust5 Backups/trust5-full-backup-YYYY-MM-DD.json without
// anyone lifting a finger. Even a total storage loss (new extension folder,
// reinstall, new machine) is then one "Import everything…" away from home.
// The storage keys below mirror the literals the options page persists.
const BACKUP_STORAGE = {
  usageKey: "trust5.usage.v1",
  freewalkKey: "trust5.freewalk.v1",
  taskRunsKey: "trust5.taskRuns.v1",
  routineLogKey: "trust5.routineLog.v1",
  activityLogKey: "trust5.activityLog.v1",
  inboxKey: "trust5.approvalInbox.v1",
  memoryKey: "trust5.memory.v1",
  scoutKey: "trust5.scoutLog.v1",
  hostsKey: "trust5.hosts.v1",
  vaultKey: "trust5.vault.v1",
};
const AUTO_BACKUP_STALE_MS = 20 * 60 * 60 * 1000;

async function ensureAutoBackupAlarm() {
  const existing = await chrome.alarms.get(AUTO_BACKUP_ALARM);
  if (!existing) {
    chrome.alarms.create(AUTO_BACKUP_ALARM, { delayInMinutes: 30, periodInMinutes: 1440 });
  }
}

async function maybeAutoBackup() {
  let last = 0;
  try {
    const got = await chrome.storage.local.get(LAST_AUTO_BACKUP_KEY);
    last = Number(got[LAST_AUTO_BACKUP_KEY]) || 0;
  } catch {}
  if (Date.now() - last < AUTO_BACKUP_STALE_MS) return;
  await doAutoBackup();
}

async function doAutoBackup() {
  const grab = async (key) => {
    const storageKey = BACKUP_STORAGE[key];
    if (!storageKey) return undefined;
    try {
      return (await chrome.storage.local.get(storageKey))[storageKey];
    } catch {
      return undefined;
    }
  };
  const config = await loadConfig();
  const payload = await buildFullBackupPayload(grab, {
    config,
    vault: (await grab("vaultKey")) || [],
    freewalk: (await grab("freewalkKey")) || [],
    scoutLog: (await grab("scoutKey")) || [],
  });
  // MV3 service workers have no createObjectURL — a data: URL is the vehicle.
  await chrome.downloads.download({
    url: jsonToDownloadUrl(payload),
    filename: autoBackupPath(),
    conflictAction: "uniquify",
    saveAs: false,
  });
  await chrome.storage.local.set({ [LAST_AUTO_BACKUP_KEY]: Date.now() });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_BACKUP_ALARM) doAutoBackup().catch(() => {});
});

// Firefox has no sidePanel, so the icon click needs its own listener: setPanelBehavior
// above is Chrome-only. Guarded by sidebarAction.toggle so Chrome gets no second listener.
function bindIconClickToPanel() {
  if (typeof chrome.sidebarAction?.toggle !== "function") return;
  chrome.action.onClicked.addListener(() => togglePanel(chrome));
}
bindIconClickToPanel();

// Apply one-time config migrations to an existing stored config. Does nothing on
// a fresh install (no stored config yet), so it can't clobber a config that's
// being written concurrently at first run.
// Startup config jobs write the whole config object. Run them one after the
// other so a migration write cannot overwrite provider keys added by built-in
// setup, or settings the user saved while startup was still running.
async function runStartupConfigJobs() {
  try {
    await runMigrations();
    await ensureBuiltinAiReady();
  } catch {
    /* startup setup is best effort */
  }
  try { await ensureLocalAiReady(); } catch { /* local router is optional */ }
  try { await syncSharedVaultFromBridge(); } catch { /* bridge is optional */ }
}

// Pull providers from the shared Trust5 vault through the native bridge. This
// is how providers saved by Trust5 Desktop or the PC scanner reach the
// extension with no manual copy. A missing bridge is a quiet no-op.
async function syncSharedVaultFromBridge() {
  const got = await chrome.storage.local.get("trust5.vault.v1").catch(() => ({}));
  const state = await syncSharedVaultJob({
    loadConfig,
    saveConfig,
    getVault: async () => (Array.isArray(got["trust5.vault.v1"]) ? got["trust5.vault.v1"] : []),
    saveVault: async (vault) => chrome.storage.local.set({ "trust5.vault.v1": vault }),
    pullProviders: () => getSharedVaultProviders({ runtime: chrome.runtime, timeoutMs: 8000 }),
  });
  if (state && state.ok) {
    // Keep the raw provider list in the storage key the TrustFive Agent
    // specification uses, so the extension and desktop show the same set.
    await chrome.storage.local.set({ tfProviders: state.providers || [] }).catch(() => {});
  }
  return state;
}

async function runMigrations() {
  const raw = await chrome.storage.local.get(STORAGE_KEY);
  if (!raw[STORAGE_KEY]) return;
  // Re-read just before saving so a late user save is kept.
  const latestRaw = await chrome.storage.local.get(STORAGE_KEY);
  const source = latestRaw[STORAGE_KEY] || raw[STORAGE_KEY];
  const { config, changed } = applyMigrations(source);
  if (changed) await chrome.storage.local.set({ [STORAGE_KEY]: config });
}

// The native bridge for local agents: connected while the setting is on and
// the optional nativeMessaging permission is granted. An open native port keeps
// this worker alive, so requests aren't dropped. A lost bridge is retried by alarm.
const BRIDGE_ALARM = "osk:bridge-retry";
let bridgePort = null;
let bridgeSync = null;
// Single-flight: overlapping calls (startup, alarms, config and permission
// events) must not start two hosts.
let bridgeResync = false;
function syncBridge() {
  // A call that arrives mid-sync runs once more afterwards: the running one
  // may have read the config before the change that prompted this call.
  if (bridgeSync) {
    bridgeResync = true;
    return bridgeSync;
  }
  bridgeSync = (async () => {
    do {
      bridgeResync = false;
      await syncBridgeOnce();
    } while (bridgeResync);
  })().finally(() => (bridgeSync = null));
  return bridgeSync;
}
async function syncBridgeOnce() {
  const on =
    !!(await loadConfig()).settings.enableExternal &&
    typeof chrome.runtime.connectNative === "function" &&
    (await chrome.permissions.contains({ permissions: ["nativeMessaging"] }).catch(() => false));
  if (on && !bridgePort) {
    try {
      const port = connectBridge({
        loadConfig,
        requestPermission,
        isBusy: () => !!currentRun,
        activity: bridgeActivity,
        available: () => ({ cdpAvailable: cdpAvailable(), jsAvailable: jsToolSupported(chrome) }),
        detachAll,
        onClose: () => {
          if (bridgePort === port) bridgePort = null;
          chrome.alarms.create(BRIDGE_ALARM, { delayInMinutes: 5 });
        },
      });
      bridgePort = port;
    } catch {
      bridgePort = null; // bridge not installed: native/install.mjs
    }
  } else if (!on && bridgePort) {
    const port = bridgePort;
    bridgePort = null;
    port.disconnect();
  }
  if (!on) chrome.alarms.clear(BRIDGE_ALARM).catch(() => {});
}
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === BRIDGE_ALARM) syncBridge();
});
chrome.permissions.onAdded?.addListener(() => syncBridge());
chrome.permissions.onRemoved?.addListener(() => syncBridge());
// A worker woken by any event reconnects; a connected one stays awake.
syncBridge();

// Re-register scheduled-task alarms whenever the config changes.
const SCHED_PREFIX = "osk:sched:";
const RETRY_PREFIX = "osk:retry:";
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[STORAGE_KEY]) return;
  reconcileAlarms();
  syncBridge();
  const { oldValue, newValue } = changes[STORAGE_KEY];
  // Deleting a scheduled task also drops its routine run history.
  const nextTasks = Array.isArray(newValue?.scheduledTasks) ? newValue.scheduledTasks : [];
  pruneRoutineLogStore(nextTasks.map((t) => t.id)).catch(() => {});
  // A deleted or paused task cannot be resumed, so its parked questions go too.
  pruneInboxStore(nextTasks).catch(() => {});
  // Turning chat history off deletes it, whichever page wrote the setting. The
  // live chat carries on in the hot copy only, as before chat history existed.
  if (oldValue?.settings?.keepHistory !== false && newValue?.settings?.keepHistory === false) {
    withHistory(clearAllHistory).catch(() => {});
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name.startsWith(SCHED_PREFIX)) {
    runScheduledById(alarm.name.slice(SCHED_PREFIX.length)).catch(() => {});
  } else if (alarm.name.startsWith(RETRY_PREFIX)) {
    // One automatic retry after a failed scheduled run.
    const name = alarm.name;
    chrome.alarms.clear(name).catch(() => {});
    runScheduledById(name.slice(RETRY_PREFIX.length), { trigger: "retry", attempt: 2 }).catch(() => {});
  }
});

// Page watches: one timer per enabled watch, and the watch list re-syncs from
// storage whenever it changes, whichever page wrote it.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[PAGE_WATCH_KEY]) reconcileWatchAlarms().catch(() => {});
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name.startsWith(WATCH_ALARM_PREFIX)) {
    runWatchById(alarm.name.slice(WATCH_ALARM_PREFIX.length)).catch(() => {});
  }
});

// Update checks: startup, every six hours, or the manual button.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM) checkForUpdates().catch(() => {});
});

// Idempotent on purpose: an alarm that already has the right period is left
// exactly as it is, including its next fire time. Clearing and re-creating every
// alarm on each config change pushed every task's next run out by its full
// interval — so anything that wrote the config regularly could starve a
// long-interval task indefinitely (an hourly task resetting a daily one).
async function reconcileAlarms() {
  const config = await loadConfig();
  const tasks = new Map((config.scheduledTasks || []).map((t) => [t.id, t]));
  const wanted = new Map();
  for (const t of config.scheduledTasks || []) {
    const minutes = Number(t.intervalMinutes) || 0;
    if (t.enabled && minutes > 0) wanted.set(SCHED_PREFIX + t.id, minutes);
  }
  for (const a of await chrome.alarms.getAll()) {
    if (a.name.startsWith(RETRY_PREFIX)) {
      // A pending retry is one-shot. Keep it only while its task still exists
      // and is enabled; a deleted or paused task loses its retry.
      const t = tasks.get(a.name.slice(RETRY_PREFIX.length));
      if (!t || !t.enabled) await chrome.alarms.clear(a.name);
      continue;
    }
    if (!a.name.startsWith(SCHED_PREFIX)) continue;
    // `has` first: a stray one-shot alarm (no period) for a deleted task must
    // not match an undefined `wanted` entry and survive as "already correct".
    if (wanted.has(a.name) && wanted.get(a.name) === a.periodInMinutes) wanted.delete(a.name); // already correct
    else await chrome.alarms.clear(a.name); // stale period, or the task is gone
  }
  for (const [name, minutes] of wanted) {
    chrome.alarms.create(name, { periodInMinutes: minutes, delayInMinutes: minutes });
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  let task = null;
  if (info.menuItemId === "ask-trust5" && info.selectionText) {
    task = `Regarding this selected text from the page:\n\n"""${String(info.selectionText).replace(/"""/g, '"')}"""\n\nPlease help me with it.`;
  } else if (info.menuItemId === "summarize-page") {
    task = "Summarize the current page for me.";
  }
  if (!task) return;
  pendingSeed = task;
  if (tab && tab.id != null) {
    // The try/catch stays: openPanel resolves neutral on a refusal, so this guards a namespace that throws outright.
    try {
      await openPanel(chrome, tab.id);
    } catch {
      /* user may need to click the icon */
    }
  }
  // Nudge an already-open panel to pick up the seed.
  chrome.runtime.sendMessage({ type: MSG.AGENT_EVENT, kind: "seed", task }).catch(() => {});
});

// -------------------------------------------------------------------------
// Messaging
// -------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  switch (msg.type) {
    case MSG.GET_STATE: {
      handleGetState().then(sendResponse);
      return true;
    }
    case MSG.RUN_TASK: {
      handleRunTask(msg).then(sendResponse);
      return true;
    }
    case MSG.NEW_CHAT: {
      loadLive()
        .then(resetLive)
        .then(() => sendResponse({ ok: true }));
      return true;
    }
    case MSG.LIST_SESSIONS: {
      listSessions().catch(failed).then(sendResponse);
      return true;
    }
    case MSG.OPEN_SESSION: {
      openSession(msg.id).catch(failed).then(sendResponse);
      return true;
    }
    case MSG.RENAME_SESSION: {
      renameSession(msg.id, msg.title).catch(failed).then(sendResponse);
      return true;
    }
    case MSG.DELETE_SESSION: {
      deleteSession(msg.id).catch(failed).then(sendResponse);
      return true;
    }
    case MSG.CLEAR_SESSIONS: {
      clearSessions().catch(failed).then(sendResponse);
      return true;
    }
    case MSG.STOP_TASK: {
      if (currentRun) currentRun.controller.abort();
      // Also cancel any pending permission or plan prompt.
      // A local agent's card isn't part of the chat run: Stop leaves it be.
      for (const [id, p] of pendingPermissions) {
        if (p.external) continue;
        pendingPermissions.delete(id);
        p.resolve("decline");
      }
      for (const [, resolve] of pendingPlans) resolve(false);
      pendingPlans.clear();
      // Always un-stick the panel: if the run is live its finally also emits idle
      // (harmless), and if the worker restarted there's no run to end otherwise.
      if (!currentRun && !recording) stopKeepAlive();
      emit({ kind: "idle" });
      sendResponse({ ok: true });
      return false;
    }
    case MSG.PERMISSION_RESPONSE: {
      const pending = pendingPermissions.get(msg.id);
      if (pending) {
        pendingPermissions.delete(msg.id);
        pending.resolve(msg.choice);
      } else if (!currentRun) {
        // The run was lost (e.g. the worker restarted before this answer landed).
        // Nothing to resolve — reset the panel instead of leaving it "Working".
        emit({ kind: "idle" });
      }
      sendResponse({ ok: true });
      return false;
    }
    case MSG.PLAN_RESPONSE: {
      const resolve = pendingPlans.get(msg.id);
      if (resolve) {
        pendingPlans.delete(msg.id);
        resolve(!!msg.approved);
      } else if (!currentRun) {
        emit({ kind: "idle" });
      }
      sendResponse({ ok: true });
      return false;
    }
    case MSG.WATCH_LIST: {
      listWatches()
        .then((watches) => sendResponse({ ok: true, watches }))
        .catch(() => sendResponse({ ok: false, error: "failed" }));
      return true;
    }
    case MSG.WATCH_ADD: {
      addWatch(msg).catch(failed).then(sendResponse);
      return true;
    }
    case MSG.WATCH_REMOVE: {
      removeWatch(msg.id).catch(failed).then(sendResponse);
      return true;
    }
    case MSG.WATCH_TOGGLE: {
      toggleWatch(msg.id, msg.enabled).catch(failed).then(sendResponse);
      return true;
    }
    case MSG.WATCH_CHECK: {
      runWatchById(msg.id, { force: true }).catch(failed).then(sendResponse);
      return true;
    }
    case MSG.WATCH_DRAIN: {
      drainWatchNotes()
        .then((notes) => sendResponse({ ok: true, notes }))
        .catch(() => sendResponse({ ok: false, notes: [] }));
      return true;
    }
    case MSG.AUTO_SCAN_NOW: {
      runAutoKeyScan({ reason: msg.reason || "manual", force: true }).then(sendResponse).catch(failed);
      return true;
    }
    case MSG.ENSURE_HELPER: {
      ensureHelperForExtension().then(sendResponse).catch(failed);
      return true;
    }
    case MSG.ENSURE_LOCAL_AI: {
      ensureLocalAiReady().then(sendResponse).catch(failed);
      return true;
    }
    case MSG.COMPANION_STATUS: {
      companionStatus({ ensure: msg.ensure !== false }).then(sendResponse).catch(failed);
      return true;
    }
    case MSG.UPDATE_STATUS: {
      listUpdateStatus().catch(failed).then(sendResponse);
      return true;
    }
    case MSG.UPDATE_CHECK: {
      checkForUpdates({ manual: !!msg.manual }).catch(failed).then(sendResponse);
      return true;
    }
    case MSG.UPDATE_CHANNEL: {
      setUpdateChannel(msg.channel).catch(failed).then(sendResponse);
      return true;
    }
    case MSG.UPDATE_INSTALL: {
      installUpdate().catch(failed).then(sendResponse);
      return true;
    }
    case MSG.UPDATE_DISMISS: {
      dismissUpdate(msg.version).catch(failed).then(sendResponse);
      return true;
    }
    case MSG.ACTIVITY_LIST: {
      loadActivityLog()
        .then((entries) => sendResponse({ ok: true, entries }))
        .catch(() => sendResponse({ ok: false, entries: [] }));
      return true;
    }
    case MSG.ACTIVITY_CLEAR: {
      clearActivityLog().then(() => sendResponse({ ok: true })).catch(failed);
      return true;
    }
    case MSG.INBOX_LIST: {
      loadInbox()
        .then((items) => sendResponse({ ok: true, items }))
        .catch(() => sendResponse({ ok: false, items: [] }));
      return true;
    }
    case MSG.INBOX_APPROVE: {
      approveInboxItem(msg.id).then(sendResponse).catch(failed);
      return true;
    }
    case MSG.INBOX_DECLINE: {
      declineInboxItem(msg.id).then(sendResponse).catch(failed);
      return true;
    }
    case MSG.RUN_SCHEDULED: {
      runScheduledById(msg.id, { trigger: "manual" }).then(() => sendResponse({ ok: true }));
      return true;
    }
    case MSG.START_RECORDING: {
      startRecording().then(sendResponse);
      return true;
    }
    case MSG.STOP_RECORDING: {
      sendResponse(stopRecording());
      return false;
    }
    case MSG.CS_STEP: {
      if (recording && msg.step) pushStep(msg.step);
      sendResponse({ ok: true });
      return false;
    }
    case MSG.STANDING_RULES_LIST:
    case MSG.STANDING_RULE_SET:
    case MSG.STANDING_RULE_REVOKE:
    case MSG.MCP_CONSENTS_GET:
    case MSG.MCP_CONSENT_SET:
    case MSG.MCP_SUMMARIES:
    case MSG.MCP_TOOLS_LIST:
    case MSG.SPECIALISTS_GET:
    case MSG.SPECIALISTS_SAVE:
    case MSG.CHILD_TASKS_GET:
    case MSG.CHILD_TASKS_CLEAR:
    case MSG.SKILLS_GET:
    case MSG.SKILL_PROPOSE:
    case MSG.SKILL_UPDATE:
    case MSG.SKILL_APPROVE:
    case MSG.SKILL_REJECT:
    case MSG.SKILL_ROLLBACK:
    case MSG.SKILL_REMOVE:
    case MSG.WORKFLOW_SAVE:
    case MSG.WORKFLOW_DELETE:
    case MSG.WORKFLOW_DRYRUN:
    case MSG.PROVIDERS_PROBE:
    case MSG.SESSIONS_SEARCH:
    case MSG.SESSION_FOLD:
    case MSG.CLOUD_SIGN_IN:
    case MSG.CLOUD_SIGN_OUT:
    case MSG.CLOUD_STATUS:
    case MSG.CLOUD_AI_STATUS:
    case MSG.CLOUD_AI_PROVISION: {
      handleFeatureMessage(msg).catch(failed).then(sendResponse);
      return true;
    }
    default:
      return false;
  }
});

// Standing rules, MCP consent, specialists, child tasks, skills, workflows,
// provider discovery, history search and cloud account messages.
async function handleFeatureMessage(msg) {
  try {
    switch (msg.type) {
      case MSG.STANDING_RULES_LIST:
        return await listStandingRules();
      case MSG.STANDING_RULE_SET:
        return await setStandingRule(msg.origin, msg.rule);
      case MSG.STANDING_RULE_REVOKE:
        return await revokeStandingRule(msg.origin);
      case MSG.MCP_CONSENTS_GET:
        return { ok: true, consents: await loadMcpConsents() };
      case MSG.MCP_CONSENT_SET:
        return await setMcpConsent({ serverId: msg.serverId, toolName: msg.toolName, decision: msg.decision, serverLevel: msg.serverLevel });
      case MSG.MCP_SUMMARIES:
        return await getMcpSummaries();
      case MSG.MCP_TOOLS_LIST:
        return await listMcpToolsMessage({ serverId: msg.serverId });
      case MSG.SPECIALISTS_GET:
        return { ok: true, specialists: await loadSpecialists() };
      case MSG.SPECIALISTS_SAVE:
        return await saveSpecialists(msg.specialists);
      case MSG.CHILD_TASKS_GET:
        return await listChildTasks(msg.parentTaskId);
      case MSG.CHILD_TASKS_CLEAR:
        return await clearChildTasks();
      case MSG.SKILLS_GET:
        return await listSkillsMessage();
      case MSG.SKILL_PROPOSE:
        return await proposeSkillMessage(msg.skill ?? msg.proposal);
      case MSG.SKILL_UPDATE:
        return await updateSkillMessage(msg.id, msg.changes);
      case MSG.SKILL_APPROVE:
        return await approveSkillMessage(msg.id, msg.version);
      case MSG.SKILL_REJECT:
        return await rejectSkillMessage(msg.id);
      case MSG.SKILL_ROLLBACK:
        return await rollbackSkillMessage(msg.id, msg.version);
      case MSG.SKILL_REMOVE:
        return await removeSkillMessage(msg.id);
      case MSG.WORKFLOW_SAVE:
        return await saveWorkflowMessage(msg.workflow ?? { ...msg });
      case MSG.WORKFLOW_DELETE:
        return await deleteWorkflowMessage(msg.id);
      case MSG.WORKFLOW_DRYRUN:
        return dryRunWorkflowMessage(msg.workflow ?? { ...msg });
      case MSG.PROVIDERS_PROBE:
        return await probeProvidersMessage(msg.url, { apiKey: msg.apiKey });
      case MSG.SESSIONS_SEARCH:
        return await searchSessionsMessage(msg.query, msg.limit ? { limit: msg.limit } : {});
      case MSG.SESSION_FOLD:
        return await foldSessionMessage(msg.id);
      case MSG.CLOUD_SIGN_IN:
        return await cloudSignIn({ email: msg.email, password: msg.password, baseUrl: msg.baseUrl });
      case MSG.CLOUD_SIGN_OUT:
        return await cloudSignOut();
      case MSG.CLOUD_STATUS:
        return await cloudStatus();
      case MSG.CLOUD_AI_STATUS:
        return await cloudAiStatus();
      case MSG.CLOUD_AI_PROVISION:
        return await cloudAiProvision({ mode: msg.mode });
      default:
        return { ok: false, error: "unknown" };
    }
  } catch (e) {
    return { ok: false, error: redactSecrets(String((e && e.message) || e)) };
  }
}

async function handleGetState() {
  const { config, provider } = await getActiveProvider();
  await loadLive();
  const seed = pendingSeed;
  pendingSeed = null;
  return {
    ok: true,
    configured: !!(provider && config.activeModel),
    providerName: provider ? provider.name : null,
    model: config.activeModel || null,
    autonomy: config.settings.autonomy,
    running: !!currentRun,
    recording: !!recording,
    recordingSteps: recording ? recording.steps.length : 0,
    seed,
    history: conversationHistory(),
    // The sensitive-site note only makes sense while there is a History to keep out of.
    sensitive: !!(session && session.sensitive) && config.settings.keepHistory !== false,
    trimmed: !!(session && session.trimmed),
  };
}

// A compact, renderable projection of the conversation for the side panel —
// exactly what a saved chat keeps, so History keeps what you see.
function conversationHistory() {
  return visibleTurns(conversation).map((m) => ({ role: m.role, text: m.content }));
}

// -------------------------------------------------------------------------
// Chat history messages (side panel History menu, Settings → Chat history)
// -------------------------------------------------------------------------
const failed = () => ({ ok: false, error: "failed" });
const chatRunning = () => !!(currentRun && currentRun.chat);

async function listSessions() {
  await loadLive();
  const config = await loadConfig();
  const enabled = config.settings.keepHistory !== false;
  const index = enabled ? await withHistory(loadSessionIndex) : emptyIndex();
  return { ok: true, enabled, currentId: session ? session.id : null, running: chatRunning(), items: index.items };
}

async function openSession(id) {
  await loadLive();
  // Switching mid-run would either kill the task or leave it writing into a
  // chat that is no longer on screen.
  if (chatRunning()) return { ok: false, error: "busy" };
  if (session && session.id === id) {
    return { ok: true, id, history: conversationHistory(), trimmed: !!session.trimmed };
  }
  const config = await loadConfig();
  if (config.settings.keepHistory === false) return { ok: false, error: "disabled" };
  const body = typeof id === "string" && id ? await loadSessionBody(id) : null;
  if (!body || !body.messages.length) {
    await withHistory(async () => {
      const index = await loadSessionIndex();
      if (index.items.some((i) => i.id === id)) await writeSessionIndex(removeSession(index, id));
      if (body) await removeSessionBodies([id]); // a body with no messages
    }).catch(() => {});
    return { ok: false, error: "not-found" };
  }
  if (chatRunning()) return { ok: false, error: "busy" }; // a run may have started while we read
  conversation = body.messages;
  session = { id, sensitive: false, ...(body.trimmed ? { trimmed: true } : {}) };
  await writeHot();
  // Opening doesn't touch updatedAt, so a glance at an old chat doesn't reorder the list.
  await withHistory(async () => {
    const index = await loadSessionIndex();
    if (index.currentId !== id && index.items.some((i) => i.id === id)) {
      await writeSessionIndex({ ...index, currentId: id });
    }
  }).catch(() => {});
  return { ok: true, id, history: conversationHistory(), trimmed: !!body.trimmed };
}

async function renameSession(id, title) {
  const name = normalizeTitle(title);
  if (!name) return { ok: false, error: "invalid" };
  return withHistory(async () => {
    const index = await loadSessionIndex();
    if (!index.items.some((i) => i.id === id)) return { ok: false, error: "not-found" };
    await writeSessionIndex({ ...index, items: index.items.map((i) => (i.id === id ? { ...i, title: name } : i)) });
    return { ok: true, title: name };
  });
}

async function deleteSession(id) {
  if (typeof id !== "string" || !id) return { ok: true, wasCurrent: false };
  await loadLive();
  const wasCurrent = !!session && session.id === id;
  if (wasCurrent) {
    if (chatRunning()) return { ok: false, error: "busy" };
    // Reset before deleting, so the chat's next turn can't quietly re-create it.
    await resetLive();
  }
  await withHistory(async () => {
    const index = await loadSessionIndex();
    if (index.items.some((i) => i.id === id)) await writeSessionIndex(removeSession(index, id));
    await removeSessionBodies([id]);
  });
  if (wasCurrent) emit({ kind: "chat_reset" });
  return { ok: true, wasCurrent };
}

async function clearSessions() {
  await loadLive();
  if (chatRunning()) return { ok: false, error: "busy" };
  await resetLive();
  await withHistory(clearAllHistory);
  emit({ kind: "chat_reset" });
  return { ok: true };
}

async function handleRunTask(msg) {
  if (currentRun) return { ok: false, error: "A task is already running." };

  let active = await getActiveProvider();
  // Work from word go: when Trust5 has no provider yet, or uses the local API,
  // start the local router if needed and refresh its key and models first.
  if (!active.provider || !active.config.activeModel || isRouterProvider(active.provider)) {
    await ensureLocalAiReady().catch(() => {});
    active = await getActiveProvider();
  }
  const { config, provider } = active;
  if (!provider) {
    emit({ kind: "error", error: "No provider configured. Open Settings to add one." });
    emit({ kind: "idle" });
    return { ok: false, error: "not-configured" };
  }
  if (!config.activeModel) {
    emit({ kind: "error", error: "No model selected. Open Settings to choose a model." });
    emit({ kind: "idle" });
    return { ok: false, error: "no-model" };
  }

  await loadLive();
  if (msg.newChat) await resetLive();
  if (!session) session = { id: crypto.randomUUID(), sensitive: false };
  // The user message carries three things from the Add menu, folded into one
  // content string: the persistent goal (if set), the task text, and any
  // attached files as a fenced-off context block. Caps were applied when the
  // panel collected them; here they are just formatted.
  const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
  // A workflow replay is filtered through the dry-run guard first: secret-field
  // steps are never replayed, and a workflow with no safe steps does not run.
  let taskText = msg.task;
  if (msg.source === "workflow") {
    const wfs = Array.isArray(config.workflows) ? config.workflows : [];
    const wf = wfs.find(
      (w) => w && ((msg.workflowId && w.id === msg.workflowId) || (typeof msg.task === "string" && w.name && msg.task.includes(`saved workflow named "${w.name}"`))),
    );
    if (wf) {
      const replay = replayWorkflowPrompt(wf, msg.task);
      if (!replay.ok) {
        emit({ kind: "error", error: replay.error });
        emit({ kind: "idle" });
        return { ok: false, error: "workflow-blocked" };
      }
      taskText = replay.prompt;
    }
  }
  const content = [taskWithGoal(taskText, msg.goal), formatAttachmentsBlock(attachments)].filter(Boolean).join("\n\n");
  // A replayed workflow's steps carry page-written labels: not the user's words.
  conversation.push(msg.source === "workflow" ? { role: "user", content, seeded: true } : { role: "user", content });
  emit({ kind: "user_echo", text: taskText, files: attachments.length ? attachmentSummary(attachments) : "" });
  // Captured now: New chat mid-run must not redirect this run's save.
  const runSession = session;
  const runConversation = conversation;
  const saveMeta = { model: config.activeModel, provider: provider.name };

  const controller = new AbortController();
  currentRun = { controller, chat: true };

  const initialTabId = await getActiveContentTabId();
  if (initialTabId == null) {
    emit({ kind: "error", error: "Could not find an active tab to work on." });
    emit({ kind: "idle" });
    currentRun = null;
    return { ok: false, error: "no-tab" };
  }

  // One tab group per chat, like Claude in Chrome. A chat started on a tab
  // that's already in a group works in that group (the user's own, kept as
  // named); otherwise the tab joins the chat's Trust5 group.
  const groupRunTab = async (tabId) => {
    const id = await groupTab(tabId, runSession.groupId);
    if (id == null || id === runSession.groupId) return;
    runSession.groupId = id;
    if (runSession === session) await writeHot();
  };
  const initialTab = await chrome.tabs.get(initialTabId).catch(() => null);
  if (initialTab && isBridgeGroup(initialTab.groupId)) {
    // A local agent's tab: the chat works there without joining or adopting the
    // agent's group, so neither one reaches the other's tabs through it.
  } else if (initialTab && Number.isInteger(initialTab.groupId) && initialTab.groupId !== -1) {
    if (runSession.groupId !== initialTab.groupId) {
      runSession.groupId = initialTab.groupId;
      if (runSession === session) await writeHot();
    }
  } else if (initialTab) {
    await groupRunTab(initialTabId);
  }

  // Keep the worker alive for the whole run (incl. while awaiting prompts).
  startKeepAlive();

  // Run the loop (do not await the sendResponse on it — events stream async).
  runAgent({
    conversation,
    config,
    provider,
    initialTabId,
    startHere: msg.source !== "workflow", // a replay says where to start
    parentTaskId: runSession ? runSession.id : null,
    signal: controller.signal,
    emit,
    requestPermission,
    requestPlanApproval,
    requestContinue,
    saveSitePermission: (origin, value) => setSitePermission(origin, value),
    scanApiKeys: () => runAutoKeyScan({ reason: "agent", force: true }),
    groupTab: groupRunTab,
    getGroupId: () => runSession.groupId,
  })
    .catch((e) => emit({ kind: "error", error: String(e.message || e) }))
    .finally(async () => {
      // Detach the debugger (removes the "debugging this browser" banner).
      await detachAll().catch(() => {});
      // Before idle, so whoever waits for idle sees the saved chat.
      await saveRun(runSession, runConversation, saveMeta).catch(() => {});
      currentRun = null;
      if (!recording) stopKeepAlive(); // an active recording still needs it
      emit({ kind: "idle" });
    });

  return { ok: true };
}

// Ask the side panel to approve an action. Resolves to "once" | "always" | "decline".
function requestPermission(details) {
  const id = ++permissionSeq;
  const { timeoutMs, ...card } = details;
  const source = card.external ? "external" : "chat";
  appendActivity(activityFromPermissionRequest(card, { source })).catch(() => {});
  const answer = new Promise((resolve) => {
    pendingPermissions.set(id, { resolve, external: !!card.external });
    // A card nobody answers in time is retired, so a late click can't approve
    // something its caller already gave up on.
    if (timeoutMs) {
      setTimeout(() => {
        if (!pendingPermissions.has(id)) return;
        pendingPermissions.delete(id);
        chrome.runtime.sendMessage({ type: MSG.PERMISSION_CANCEL, id }).catch(() => {});
        resolve("timeout");
      }, timeoutMs);
    }
    chrome.runtime
      .sendMessage({ type: MSG.PERMISSION_REQUEST, id, ...card })
      .catch(() => {
        // Side panel not reachable — fail safe by declining. A caller that
        // wants to tell this apart from the user's "no" names its own value.
        pendingPermissions.delete(id);
        resolve(card.unreachable || "decline");
      });
  });
  return answer.then((choice) => {
    appendActivity(activityFromPermissionDecision(card, choice, { source })).catch(() => {});
    return choice;
  });
}

// One line in the panel for each local-agent call. Resolves false when no
// panel took it: then nobody is watching, and the call doesn't run.
async function bridgeActivity(entry) {
  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.BRIDGE_ACTIVITY, ...entry });
    return res?.ok === true;
  } catch {
    return false;
  }
}

// -------------------------------------------------------------------------
// Workflow recording — capture user actions on a tab as steps
// -------------------------------------------------------------------------
async function startRecording() {
  const tabId = await getActiveContentTabId();
  if (tabId == null) return { ok: false, error: "No page to record on." };
  let startUrl = "";
  try {
    startUrl = (await chrome.tabs.get(tabId)).url || "";
  } catch {
    /* ignore */
  }
  recording = { steps: [], tabId, startUrl, lastClickAt: 0, lastUrl: startUrl };
  chrome.tabs.onUpdated.addListener(recordingOnUpdated);
  await ensureContentScript(tabId);
  chrome.tabs.sendMessage(tabId, { type: MSG.CS_RECORD, on: true }).catch(() => {});
  // A quiet stretch while the user reads the page would otherwise let MV3 kill
  // the worker — taking the in-memory recording with it.
  startKeepAlive();
  return { ok: true, startUrl };
}

function stopRecording() {
  chrome.tabs.onUpdated.removeListener(recordingOnUpdated);
  const result = recording
    ? { ok: true, steps: recording.steps, startUrl: recording.startUrl }
    : { ok: true, steps: [], startUrl: "" };
  if (recording) chrome.tabs.sendMessage(recording.tabId, { type: MSG.CS_RECORD, on: false }).catch(() => {});
  recording = null;
  if (!currentRun) stopKeepAlive(); // a running task still needs the keepalive
  return result;
}

function pushStep(step) {
  if (!recording) return;
  if (step.action === "click") recording.lastClickAt = Date.now();
  recording.steps.push(step);
  chrome.runtime.sendMessage({ type: MSG.RECORDING_STEP, step, count: recording.steps.length }).catch(() => {});
}

function recordingOnUpdated(tabId, changeInfo) {
  if (!recording || tabId !== recording.tabId) return;
  if (changeInfo.url && changeInfo.url !== recording.lastUrl) {
    recording.lastUrl = changeInfo.url;
    // Skip navigations that a just-recorded click caused (avoid duplicates).
    const causedByClick = Date.now() - (recording.lastClickAt || 0) < 1500;
    if (!causedByClick && /^https?:/i.test(changeInfo.url)) {
      pushStep({ action: "navigate", description: `Go to ${changeInfo.url}` });
    }
  }
  if (changeInfo.status === "complete") {
    // The fresh content script on the new page needs re-arming.
    chrome.tabs.sendMessage(tabId, { type: MSG.CS_RECORD, on: true }).catch(() => {});
  }
}

// -------------------------------------------------------------------------
// Scheduled tasks (run unattended via alarms, or "run now" from Settings)
// -------------------------------------------------------------------------
// "Needs you" inbox decisions. Approving removes the parked question and runs
// the task once more with a single-use grant for the exact parked action.
// Declining removes it and records the decision; the task is not run.
async function approveInboxItem(id) {
  const inbox = await loadInbox();
  const item = inbox.find((x) => x.id === id);
  if (!item) return { ok: false, error: "not-found" };
  const config = await loadConfig();
  const task = (config.scheduledTasks || []).find((t) => t.id === item.taskId);
  if (!task || !task.enabled) return { ok: false, error: "task-unavailable" };
  await removeInboxItem(id);
  appendActivity(activityFromPermissionDecision(item, "once", { source: "scheduled" })).catch(() => {});
  runScheduledById(item.taskId, { trigger: "approval", approval: item }).catch(() => {});
  return { ok: true };
}

async function declineInboxItem(id) {
  const inbox = await loadInbox();
  const item = inbox.find((x) => x.id === id);
  if (!item) return { ok: false, error: "not-found" };
  await removeInboxItem(id);
  appendActivity(activityFromPermissionDecision(item, "decline", { source: "scheduled" })).catch(() => {});
  return { ok: true };
}

async function runScheduledById(id, { trigger = "schedule", attempt = 1, approval = null } = {}) {
  const config = await loadConfig();
  const task = (config.scheduledTasks || []).find((t) => t.id === id);
  if (!task) return;
  // A pending retry is only for a task the user still has switched on.
  if (trigger === "retry" && !task.enabled) return;
  if (trigger === "approval" && !task.enabled) return;
  await runScheduledTask(task, { trigger, attempt, approval });
}

// One line in the routine run log (ROUTINE_LOG_KEY). Logging must never break
// a run: a storage failure is swallowed.
async function logRoutineRun(task, { status, summary, errorKind = "none", retryScheduled = false, meta, startedAt }) {
  const finishedAt = Date.now();
  try {
    await appendRoutineLog({
      id: crypto.randomUUID(),
      taskId: task.id,
      taskName: task.name || "Scheduled task",
      trigger: meta.trigger,
      attempt: meta.attempt,
      status,
      startedAt,
      finishedAt,
      durationMs: finishedAt - startedAt,
      missed: meta.missed || 0,
      errorKind,
      retryScheduled,
      summary: String(summary || "").slice(0, 500),
    });
  } catch {
    /* the log is a record, not a dependency of the run */
  }
}

async function skipScheduled(task, reason, errorKind, meta, startedAt) {
  notify(task.name, "Skipped — " + reason);
  await logRoutineRun(task, { status: "skipped", summary: reason, errorKind, retryScheduled: false, meta, startedAt });
}

async function runScheduledTask(task, { trigger = "schedule", attempt = 1, approval = null } = {}) {
  const startedAt = Date.now();
  const meta = { trigger, attempt, missed: 0 };
  // Clear a retry that was waiting for this task: this run supersedes it
  // (a failure below can schedule its own single retry).
  chrome.alarms.clear(RETRY_PREFIX + task.id).catch(() => {});
  // A normal or manual run supersedes any older parked question for the task.
  // An approval run consumes the grant passed in (already removed from inbox).
  if (trigger !== "approval") await removeInboxForTaskStore(task.id).catch(() => {});
  if (trigger === "schedule") {
    // Chrome does not replay alarms missed while it was closed. Run once now
    // and record how many slots were skipped, instead of catching up in a burst.
    const log = await loadRoutineLog().catch(() => []);
    meta.missed = detectMissedRuns(lastRunForTask(log, task.id), task.intervalMinutes, startedAt);
  }
  if (currentRun) {
    await skipScheduled(task, "another task was already running.", "busy", meta, startedAt);
    return;
  }
  const { config, provider } = await getActiveProvider();
  if (!provider || !config.activeModel) {
    await skipScheduled(task, "no model configured.", "no-model", meta, startedAt);
    return;
  }

  let tabId;
  // An approved run restarts on the page where the question was parked (same
  // origin as the approved card), so earlier navigation is not repeated.
  const resumeUrl = trigger === "approval" && approval ? approval.url : "";
  const targetUrl = resumeUrl || task.url;
  try {
    if (targetUrl) {
      const url = normalizeTarget(targetUrl);
      if (!url) {
        await skipScheduled(task, "the task's address isn't an http(s) web address.", "bad-url", meta, startedAt);
        return;
      }
      const tab = await chrome.tabs.create({ url, active: true });
      tabId = tab.id;
      await waitTabComplete(tabId);
    } else {
      tabId = await getActiveContentTabId();
    }
  } catch {
    await skipScheduled(task, "couldn't open the target page.", "page-error", meta, startedAt);
    return;
  }
  if (tabId == null) {
    await skipScheduled(task, "no page available to run on.", "no-page", meta, startedAt);
    return;
  }

  const controller = new AbortController();
  currentRun = { controller, chat: false }; // never recorded in chat history
  startKeepAlive();
  const conversation = [{ role: "user", content: task.prompt }];
  let summary = "";
  let errored = false;
  // Set when this run parked a confirmation request in the "needs you" inbox.
  let parked = null;
  let pendingGrant = trigger === "approval" && approval ? approval : null;
  try {
    await runAgent({
      conversation,
      // Unattended runs act without asking (no one is watching to approve).
      // and with a small step cap of their own: no one can stop a stuck run.
      config: { ...config, settings: { ...config.settings, autonomy: "auto", maxSteps: Math.min(config.settings.maxSteps || SCHEDULED_MAX_STEPS, SCHEDULED_MAX_STEPS) } },
      provider,
      initialTabId: tabId,
      parentTaskId: "sched:" + task.id + ":" + startedAt,
      signal: controller.signal,
      emit: (ev) => {
        if (ev.kind === "tool_end") appendActivity(activityFromToolEnd(redactEvent(ev), { source: "scheduled" })).catch(() => {});
        if (ev.kind === "finish" && ev.summary) summary = ev.summary;
        else if (ev.kind === "assistant_end" && ev.content) summary = ev.content;
        else if (ev.kind === "error") {
          errored = true;
          if (!summary) summary = "Error: " + ev.error;
        } else if (ev.kind === "tool_end" && ev.ok === false && /Declined by user/.test(ev.summary || "")) {
          // Nobody is here to answer a confirmation, so requestPermission below
          // declines and cuts the run short. If it parked the question, the run
          // is "waiting", not failed: the user can approve it in the inbox.
          if (!parked) {
            errored = true;
            if (!summary) {
              summary = `Stopped: this needed your confirmation for ${ev.name}, and unattended runs can't ask.`;
            }
          }
        }
      },
      // Unattended runs never self-approve. The first confirmation request is
      // parked in the inbox and the call is declined; on an approved re-run, a
      // single-use grant lets ONLY the exact parked action through once.
      requestPermission: async (details) => {
        const grant = pendingGrant;
        pendingGrant = null;
        if (grant && matchesParkedGrant(grant, details)) return "once";
        const pageUrl = await chrome.tabs
          .get(tabId)
          .then((t) => (t && t.url) || "")
          .catch(() => "");
        parked = makeParkedRequest({ id: crypto.randomUUID(), task, details, url: pageUrl, now: Date.now() });
        if (parked) {
          await addInboxItem(parked).catch(() => {});
          appendActivity(activityFromPermissionRequest(details, { source: "scheduled" })).catch(() => {});
        }
        return "decline";
      },
      requestPlanApproval: async () => false,
      requestContinue: async () => false, // unattended: the step limit is final
      saveSitePermission: () => {},
      scanApiKeys: () => runAutoKeyScan({ reason: "agent", force: true }),
    });
  } catch (e) {
    errored = true;
    summary = "Error: " + (e.message || e);
  } finally {
    await detachAll().catch(() => {});
    currentRun = null;
    if (!recording) stopKeepAlive();
  }
  if (parked) {
    summary = `Needs your approval: ${parked.label || parked.toolName} on ${originLabel(parked.origin) || "this site"}`;
    errored = false;
  }
  await finishScheduledRun(task, summary, errored, { meta, startedAt, parked });
}

// Notify (or, with the change-only smart check on, stay quiet when this run said
// the same thing as the last one), then remember what this run produced so the
// next one has something to compare against.
async function finishScheduledRun(task, summary, errored, { meta = { trigger: "schedule", attempt: 1, missed: 0 }, startedAt = Date.now(), parked = null } = {}) {
  const title = task.name || "Scheduled task";
  const message = summary || "Done.";
  const config = await loadConfig();
  const prev = (await loadTaskRuns())[task.id] || {};
  // A failed run always speaks up, and so does the very first run of a task:
  // there is nothing to compare it against yet.
  const src = errored ? null : resolveSource(config);
  const changeOnly = !!src && featureEnabled(config, "changeOnly") && prev.lastResult != null;

  let suppressed = Number(prev.suppressedCount) || 0;
  let notifiedChange = false;
  if (!changeOnly) {
    notify(title, message);
    notifiedChange = true;
  } else {
    const r = await isNoteworthyChange(src, {
      taskName: task.name,
      prompt: task.prompt,
      previous: prev.lastResult,
      current: summary,
    });
    // null = the check didn't answer; fall back to today's behavior and notify.
    if (r === null || r.probability >= thresholdFor(config)) {
      notify(title, message);
      notifiedChange = true;
    } else {
      suppressed++;
      // Every sixth quiet run, say so — a task that never speaks looks broken.
      if (suppressed % 6 === 0) notify(title, "(No change in the last 6 runs.) " + message);
    }
  }

  // Persisted even when the feature is off: it costs nothing and means turning
  // it on later has a baseline to work from.
  try {
    await recordTaskRun(
      task.id,
      {
        lastResult: String(summary || "").slice(0, 2000),
        lastRunAt: Date.now(),
        suppressedCount: notifiedChange ? 0 : suppressed,
      },
      (config.scheduledTasks || []).map((t) => t.id),
    );
  } catch {
    /* the notification already went out; losing the baseline isn't fatal */
  }

  // Routine run log + one automatic retry for a scheduled failure. The task is
  // re-read from storage so a task paused or deleted during the run is not
  // retried.
  const status = parked ? "waiting" : errored ? "failed" : "ok";
  const errorKind = parked ? "approval" : errored ? classifyFailureKind(summary) : "none";
  const current = (config.scheduledTasks || []).find((t) => t.id === task.id) || null;
  const retryEligible = shouldRetryRun(
    { ...task, enabled: !!current && current.enabled !== false },
    { status, trigger: meta.trigger, attempt: meta.attempt, errorKind },
  );
  let retryScheduled = false;
  if (retryEligible) {
    try {
      chrome.alarms.create(RETRY_PREFIX + task.id, { delayInMinutes: ROUTINE_RETRY_DELAY_MIN });
      retryScheduled = true;
    } catch {
      /* an alarm that can't be set is left out of the log */
    }
  }
  await logRoutineRun(task, { status, summary, errorKind, retryScheduled, meta, startedAt });
}

function notify(title, message) {
  try {
    chrome.notifications.create({
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title: "Trust5 — " + (title || "Scheduled task"),
      message: String(message || "").slice(0, 400),
    });
  } catch {
    /* notifications may be unavailable */
  }
}

function waitTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      setTimeout(resolve, 400);
    };
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") finish();
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.get(tabId).then((t) => t && t.status === "complete" && finish()).catch(() => {});
  });
}

// Ask the side panel to approve the agent's plan. Resolves to true/false.
function requestPlanApproval(plan) {
  const id = ++permissionSeq;
  appendActivity(activityFromPlanProposal(plan)).catch(() => {});
  const answer = new Promise((resolve) => {
    pendingPlans.set(id, resolve);
    chrome.runtime.sendMessage({ type: MSG.PLAN_REQUEST, id, plan }).catch(() => {
      pendingPlans.delete(id);
      resolve(false);
    });
  });
  return answer.then((approved) => {
    appendActivity(activityFromPlanDecision(plan, approved)).catch(() => {});
    return approved;
  });
}

// The run used its step budget: ask the side panel whether to keep going.
// Resolves to true/false; answered through PLAN_RESPONSE.
function requestContinue(steps) {
  const id = ++permissionSeq;
  const answer = new Promise((resolve) => {
    pendingPlans.set(id, resolve);
    chrome.runtime.sendMessage({ type: MSG.CONTINUE_REQUEST, id, steps }).catch(() => {
      pendingPlans.delete(id);
      resolve(false);
    });
  });
  return answer.then((approved) => {
    appendActivity(activityFromContinue(steps, approved)).catch(() => {});
    return approved;
  });
}

// Mask secret-looking values in error text and tool summaries before they are
// logged or shown. Chat replies and page text the model needs are not touched.
function redactEvent(event) {
  if (!event || typeof event !== "object") return event;
  if (event.kind !== "tool_end" && event.kind !== "error" && event.kind !== "warning") return event;
  const next = { ...event };
  if (typeof next.summary === "string") next.summary = redactSecrets(next.summary);
  if (typeof next.error === "string") next.error = redactSecrets(next.error);
  if (typeof next.text === "string") next.text = redactSecrets(next.text);
  return next;
}

function emit(event) {
  // Every finished tool call joins the durable activity log with its approval
  // provenance. Recording is best-effort and never delays the streamed event.
  const safeEvent = redactEvent(event);
  if (safeEvent && safeEvent.kind === "tool_end") {
    appendActivity(activityFromToolEnd(safeEvent, { source: "chat" })).catch(() => {});
  }
  chrome.runtime.sendMessage({ type: MSG.AGENT_EVENT, ...safeEvent }).catch(() => {});
}

async function getActiveContentTabId() {
  let tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tabs.length) tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs.find((t) => t.url && /^https?:/i.test(t.url)) || tabs[0];
  return tab ? tab.id : null;
}
