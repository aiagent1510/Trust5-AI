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
  redactSecretsForBackup,
} from "../common/full-backup.js";
import { upsertOpenBotMcpServer } from "../common/openbot-connect.js";
import {
  PC_BACKUP_ALARM,
  PC_BACKUP_META_KEY,
  collectExtensionState,
  isStateKey,
  loadStateFromHelper,
  normalizeSavedState,
  restoreChunks,
  saveStateToHelper,
  shouldAutoRestore,
  stateFingerprint,
  stateTooLarge,
} from "../common/pc-backup.js";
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
import { runAutoScanJob, syncSharedVaultJob, pushSharedVaultJob } from "../common/auto-scan.js";
import {
  getSharedVaultProviders,
  saveSharedVaultProvider,
  saveHelperRun,
  checkpointHelperRun,
  finishHelperRun,
  getResumableHelperRun,
  resumeHelperRun,
  setHelperRun247,
} from "../common/trustfive-bridge-client.js";
import { BUILTIN_AI_KEY_FILE, BUILTIN_AIML_PROVIDER_ID, ensureBuiltinAi, updateBuiltinAimlModels } from "../common/builtin-ai.js";
import {
  LOCAL_ROUTER_BASE_URL,
  applyLocalRouterSync,
  fetchRouterModels,
  isRouterProvider,
  routerIsTrust5,
  routerV1Url,
} from "../common/local-ai.js";
import { callModel, listModels } from "./providers.js";
import { pairWithLocalHelper, isLoopbackHelperUrl } from "../common/service-pair.js";
import { ensureHelperRunning } from "../common/native-helper.js";
import { pairWithLocalCompanion } from "../common/companion-pair.js";
import { runAgent } from "./agent.js";
import { runTeam } from "./team-chat.js";
import { detachAll, cdpAvailable } from "./cdp.js";
import { ensureContentScript, groupTab } from "./tools.js";
import { normalizeTarget } from "./permissions.js";
import { applyMigrations } from "./migrations.js";
import { openPanel, togglePanel, setPanelBehaviorOnActionClick, jsToolSupported } from "../common/browser.js";
import { TEAM_CHAT_KEY, createTeamState, normalizeTeamState, pickTeamRoute, teamModelCatalog, teamRosterFor, newTeamMessage } from "../common/team-chat.js";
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
  REMOTE_ALARM,
  REMOTE_STATE_KEY,
  REMOTE_STEPS_MAX,
  normalizeRemoteSettings,
  parseTelegramCommand,
  remoteConfigured,
  remoteSmsConfigured,
  telegramBridgeConfigured,
  telegramConfigured,
} from "../common/remote.js";
import { findTelegramChatIds, pollSms, pollTelegram, sendSmsReply, sendTelegramMessage, telegramGetMe } from "./remote.js";
import { normalizeSmsSettings } from "../common/sms.js";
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
import {
  RUN_CHECKPOINT_KEY,
  newCheckpoint,
  normalizeCheckpoint,
  updateCheckpoint,
  markInterrupted,
  isResumable,
  resumeInfo,
  resumeConversation,
  limitConversationSize,
} from "../common/run-checkpoint.js";

// A worker wake-up is a new life: any child task stored as "running" did not
// survive a previous worker, so mark it interrupted (never leave it "running").
recoverChildTasksOnStart().catch(() => {});
// Same for a chat run: a checkpoint still marked "running" can be resumed.
recoverInterruptedRun().catch(() => {});

// -------------------------------------------------------------------------
// State
// -------------------------------------------------------------------------
let conversation = []; // normalized message history for the current chat
let session = null; // { id, sensitive, trimmed? } for the live chat; null = nothing sent yet
let liveLoad = null; // memoized restore of the live chat, once per worker life
let currentRun = null; // { controller: AbortController, chat: boolean } (chat = started from the panel)
let currentTeamRun = null; // { controller: AbortController } while the agent team works on a task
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
  await clearRunCheckpoint();
  helperDismissResume(); // in the background: New chat must answer at once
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

// -------------------------------------------------------------------------
// Durable run checkpoint: one chat run at a time, written after every model
// step to chrome.storage.local (the session-storage hot copy clears when
// Chrome closes). A run that dies with the browser stays resumable; a run
// that ends in this worker (done, error, Stop) clears its checkpoint.
// -------------------------------------------------------------------------
async function saveRunCheckpoint(cp) {
  if (!cp) return;
  try {
    await chrome.storage.local.set({ [RUN_CHECKPOINT_KEY]: cp });
  } catch {
    /* a failed checkpoint must not stop the task */
  }
}

async function loadRunCheckpoint() {
  try {
    const raw = await chrome.storage.local.get(RUN_CHECKPOINT_KEY);
    return normalizeCheckpoint(raw && raw[RUN_CHECKPOINT_KEY]);
  } catch {
    return null;
  }
}

async function clearRunCheckpoint() {
  try {
    await chrome.storage.local.remove(RUN_CHECKPOINT_KEY);
  } catch {
    /* ignore */
  }
}

async function recoverInterruptedRun() {
  const raw = await loadRunCheckpoint();
  if (!raw || raw.status !== "running" || currentRun) return null;
  const interrupted = markInterrupted(raw);
  await saveRunCheckpoint(interrupted);
  return interrupted;
}

// The PC helper keeps the durable copy of each run (service/run-store.mjs).
// Every call is best-effort: no bridge or no helper means the local Chrome
// storage checkpoint is the only copy, exactly as in 0.54.0.
const HELPER_RUN = { runtime: chrome.runtime, timeoutMs: 2500 };
let helperRunQueue = Promise.resolve();
let helperCheckpointsOff = false;

// Each bridge call opens its own native port, so unchecked parallel calls
// could deliver an older checkpoint after a newer one, or a finish before the
// last step. Every helper run call goes through this one chain.
function queueHelperRun(task) {
  const run = helperRunQueue.then(task, task).catch(() => null);
  helperRunQueue = run;
  return run;
}

// One checkpoint for the helper, in order. After the first failure (helper
// closed, bridge gone) the rest are skipped so calls cannot pile up and slow
// the run; the local checkpoint keeps saving every step either way.
function queueHelperCheckpoint(runId, checkpoint) {
  if (!runId || helperCheckpointsOff) return;
  const step = checkpoint ? checkpoint.step : undefined;
  // Stay under the helper's 2 MB body limit even for a max-size chat.
  const conversation = checkpoint ? limitConversationSize(checkpoint.conversation) : undefined;
  queueHelperRun(async () => {
    if (helperCheckpointsOff) return;
    const res = await checkpointHelperRun(runId, { step, conversation }, HELPER_RUN);
    if (!res || !res.ok) helperCheckpointsOff = true;
  });
}

async function helperStartRun(input) {
  try {
    const res = await saveHelperRun(input, HELPER_RUN);
    return res && res.ok && res.run && res.run.id ? res.run.id : null;
  } catch {
    return null;
  }
}

function helperRunToCheckpoint(run) {
  return {
    v: 1,
    status: "interrupted",
    sessionId: run.sessionId,
    task: run.task,
    source: run.source,
    tabId: run.tabId,
    groupId: run.groupId,
    model: run.model,
    provider: run.provider,
    step: Number.isInteger(run.step) && run.step >= 0 ? run.step : 0,
    notes: Array.isArray(run.notes) ? run.notes : [],
    conversation: Array.isArray(run.conversation) ? run.conversation : [],
    startedAt: Number.isFinite(run.createdAt) ? run.createdAt : 0,
    updatedAt: Number.isFinite(run.updatedAt) ? run.updatedAt : 0,
    reason: run.reason || "browser-closed",
  };
}

async function helperResumableRun() {
  try {
    const res = await getResumableHelperRun(HELPER_RUN);
    if (!res || !res.ok || !res.run) return null;
    const mapped = helperRunToCheckpoint(res.run);
    if (!isResumable(mapped)) return null;
    return { id: res.run.id, checkpoint: mapped };
  } catch {
    return null;
  }
}

// Mark the helper's resumable run dismissed/aborted. Raw step: the caller
// holds the run queue.
async function helperDismissRaw() {
  try {
    const res = await getResumableHelperRun(HELPER_RUN);
    if (!res || !res.ok || !res.run || !res.run.id) return;
    await finishHelperRun(res.run.id, { status: "aborted", reason: "dismissed" }, HELPER_RUN);
  } catch {
    /* helper is optional */
  }
}

function helperDismissResume() {
  return queueHelperRun(helperDismissRaw);
}

// Accepts a run id or the promise of one (a run registered in the background).
async function helperFinishRun(runIdOrPromise, endKind, endSummary) {
  const runId =
    runIdOrPromise && typeof runIdOrPromise.then === "function" ? await runIdOrPromise : runIdOrPromise;
  if (!runId) return;
  await queueHelperRun(async () => {
    try {
      await finishHelperRun(
        runId,
        {
          status: endKind,
          summary: endSummary,
          outcome: {
            success: endKind === "done" ? true : endKind === "failed" ? false : null,
            check: String(endSummary || "").slice(0, 500),
            thumbs: null,
          },
        },
        HELPER_RUN,
      );
    } catch {
      /* the local copy and the saved chat still hold the run */
    }
  });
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
const VAULT_SYNC_ALARM = "trust5-vault-sync";
const VAULT_SYNC_START_KEY = "trust5.vaultSyncStart.v1";
const VAULT_SYNC_WINDOW_MS = 10 * 60 * 1000;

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

// Read-only web data through the Companion (api-anything, tier 1 only). Pairs
// on demand so a fresh install works without copying a token.
async function callCompanionWebData({ url, fields, site, op, args } = {}) {
  let saved = await readSavedCompanionSettings();
  if (!saved.baseUrl || !saved.token) {
    const paired = await syncCompanionPairing().catch(() => null);
    if (paired) saved = paired;
  }
  if (!saved.baseUrl || !saved.token) {
    return {
      ok: false,
      error: "The Trust5 helper is not running on this PC.",
      next: "Start the Trust5 helper (run Install-Trust5.cmd once), then try again.",
    };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, 25000);
  try {
    const validArgs = args && typeof args === "object" && !Array.isArray(args);
    const payload = site || op
      ? { site: String(site || ""), op: String(op || ""), args: validArgs ? args : {}, fields: String(fields || "") }
      : { url: String(url || ""), fields: String(fields || "") };
    const res = await globalThis.fetch(`${saved.baseUrl}/v1/web/call`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${saved.token}` },
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: ctrl.signal,
    });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok) {
      const raw = body && body.error;
      const msg = (raw && (raw.message || (typeof raw === "string" ? raw : ""))) || `The Trust5 helper answered with HTTP ${res.status}.`;
      return {
        ok: false,
        error: res.status === 401 ? "The Trust5 helper rejected the pairing token. Restart the helper and try again." : msg,
        next: res.status === 401 ? "Restart the Trust5 helper, then try again." : "Check the website address and fields, then try again.",
      };
    }
    if (!body || typeof body !== "object") {
      return { ok: false, error: "The Trust5 helper sent an unexpected reply.", next: "Update Trust5 and the helper, then try again." };
    }
    return body;
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    return {
      ok: false,
      error: timedOut ? "The web data call took too long and was stopped." : "Could not reach the Trust5 helper.",
      next: "Start the Trust5 helper (run Install-Trust5.cmd once if it is not installed), then try again.",
    };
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
      // An old blue Free-LLM Router can answer the API while serving its own
      // dashboard. Ask the helper to replace it with the bundled Trust5-green
      // router before we accept it.
      const oldDashboard = ready.ok ? (await routerIsTrust5(baseUrl)) === false : false;
      if (!ready.ok || oldDashboard) {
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
      // The scan saved working keys. Pull the shared vault too, so keys that
      // were kept in the vault come back to the extension and the router.
      syncSharedVaultFromBridge().catch(() => {});
      if (reason !== "panel") chrome.runtime.sendMessage({ type: MSG.AUTO_SCAN_EVENT, state }).catch(() => {});
    } else if (!state.skipped && /Could not reach|Wrong service token/i.test(String(state.error || ""))) {
      // The helper was started after Chrome, or its token changed. Try again
      // on the alarm instead of making the user restart the browser.
      scheduleHelperConnectCheck();
    } else if (state.skipped && /helper is not running/i.test(String(state.error || ""))) {
      // First start after an install or an update: the helper is not up yet.
      // Try again on the alarm until it is reachable.
      scheduleHelperConnectCheck();
    }
    return state;
  } catch (e) {
    return { at: Date.now(), reason, ok: false, error: "The key scan could not start. Check the Trust5 helper window for details." };
  } finally {
    autoScanRunning = false;
  }
}

// ---------------------------------------------------------------------------
// PC backup: one encrypted snapshot of the whole extension storage (chats,
// settings, API keys, memory, activity, tasks, workflows) kept inside the
// helper vault on this PC. It saves by itself while you work, and it comes
// back by itself when the extension starts with empty storage (a reinstall,
// a new unpacked folder, or switching between store and unpacked copies).
// ---------------------------------------------------------------------------
let pcBackupRunning = null;
let pcBackupTimer = 0;

async function readPcBackupMeta() {
  try {
    const got = await chrome.storage.local.get(PC_BACKUP_META_KEY);
    const meta = got[PC_BACKUP_META_KEY];
    return meta && typeof meta === "object" ? meta : {};
  } catch {
    return {};
  }
}

async function ensurePcBackupAlarm() {
  const existing = await chrome.alarms.get(PC_BACKUP_ALARM).catch(() => null);
  if (!existing) {
    chrome.alarms.create(PC_BACKUP_ALARM, { delayInMinutes: 1, periodInMinutes: 1 });
  }
}

async function savePcBackupNow({ reason = "alarm", force = false } = {}) {
  if (pcBackupRunning) return pcBackupRunning;
  pcBackupRunning = (async () => {
    try {
      const all = await chrome.storage.local.get(null);
      const { data, keys, bytes } = collectExtensionState(all);
      if (!keys) return { ok: false, skipped: true, error: "There is nothing to back up yet." };
      if (stateTooLarge(bytes)) return { ok: false, skipped: true, error: "The saved state is too large for the PC backup." };
      const fp = stateFingerprint(data);
      const meta = await readPcBackupMeta();
      if (!force && meta.fingerprint === fp && meta.savedAt) {
        return { ok: true, unchanged: true, savedAt: meta.savedAt, keys, bytes };
      }
      const helper = await getScanServiceSettings();
      const res = await saveStateToHelper({ baseUrl: helper.baseUrl, token: helper.token, data });
      if (!res.ok) return { ok: false, error: res.error || "The PC helper could not save the backup." };
      const next = { savedAt: Number(res.savedAt) || Date.now(), keys, bytes, fingerprint: fp, reason };
      await chrome.storage.local.set({ [PC_BACKUP_META_KEY]: next });
      return { ok: true, savedAt: next.savedAt, keys, bytes };
    } catch {
      return { ok: false, error: "The PC backup could not be saved." };
    } finally {
      pcBackupRunning = null;
    }
  })();
  return pcBackupRunning;
}

async function restorePcState({ force = false, reason = "auto" } = {}) {
  try {
    const all = await chrome.storage.local.get(null);
    if (!force && !shouldAutoRestore(all)) {
      return { ok: true, skipped: true, error: "This browser profile already has its own data." };
    }
    const helper = await getScanServiceSettings();
    const res = await loadStateFromHelper({ baseUrl: helper.baseUrl, token: helper.token });
    if (!res.ok) return { ok: false, error: res.error || "The PC backup could not be read." };
    const data = normalizeSavedState(res.data);
    const keys = Object.keys(data);
    if (!res.exists || !keys.length) return { ok: false, empty: true, error: "No PC backup is saved on this PC yet." };
    // A manual restore replaces this browser's Trust5 data with the snapshot.
    if (force) {
      const remove = Object.keys(all).filter((key) => isStateKey(key) && !(key in data));
      if (remove.length) await chrome.storage.local.remove(remove);
    }
    for (const chunk of restoreChunks(data)) await chrome.storage.local.set(chunk);
    const bytes = new TextEncoder().encode(JSON.stringify(data)).length;
    await chrome.storage.local.set({
      [PC_BACKUP_META_KEY]: {
        savedAt: Number(res.savedAt) || 0,
        keys: keys.length,
        bytes,
        fingerprint: stateFingerprint(data),
        restoredAt: Date.now(),
        reason,
      },
    });
    return { ok: true, restored: true, keys: keys.length, bytes, savedAt: Number(res.savedAt) || 0 };
  } catch {
    return { ok: false, error: "The PC backup could not be restored." };
  }
}

// One alarm tick: restore first if this extension ID is empty, otherwise save
// when something changed. Fails quietly; the next minute tries again.
async function pcBackupTick(reason = "alarm") {
  try {
    const all = await chrome.storage.local.get(null);
    if (shouldAutoRestore(all)) {
      const res = await restorePcState({ force: false, reason });
      if (res && res.ok && res.restored) {
        runStartupConfigJobs();
        return res;
      }
      // Nothing to restore (or helper not ready): if the user has started to
      // set the panel up by hand, fall through and save that state instead.
      if (!res || !res.empty) return res;
    }
    return savePcBackupNow({ reason });
  } catch {
    return { ok: false, error: "The PC backup tick failed." };
  }
}

// Any change to user data saves a fresh snapshot shortly after (debounced).
// Meta writes are ignored by isStateKey, so saving never triggers itself.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (!Object.keys(changes).some((key) => isStateKey(key))) return;
  clearTimeout(pcBackupTimer);
  pcBackupTimer = setTimeout(() => {
    savePcBackupNow({ reason: "change" }).catch(() => {});
  }, 8000);
});

// When the helper starts after Chrome, pair and scan on the next alarm. This
// keeps the setup to one double-click with no browser restart.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === HELPER_CONNECT_ALARM) {
    runAutoKeyScan({ reason: "auto-connect", force: false }).catch(() => {});
    syncCompanionPairing().catch(() => {});
  } else if (alarm.name === VAULT_SYNC_ALARM) {
    runVaultSyncRetry().catch(() => {});
  } else if (alarm.name === KEY_SYNC_ALARM) {
    syncSharedVaultFromBridge().catch(() => {});
  } else if (alarm.name === PC_BACKUP_ALARM) {
    pcBackupTick("alarm").catch(() => {});
  }
});

// -------------------------------------------------------------------------
// Lifecycle
// -------------------------------------------------------------------------
// Context menus belong to the extension, not to one worker start. On an update
// they are already there, so creating them again fails with "duplicate id".
// Remove the old ones first, and read lastError in every callback so Chrome
// never logs an unchecked runtime error.
function setupContextMenus() {
  const add = (props) => chrome.contextMenus.create(props, () => void chrome.runtime.lastError);
  try {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      add({ id: "ask-trust5", title: 'Ask Trust5 about "%s"', contexts: ["selection"] });
      add({ id: "summarize-page", title: "Summarize this page with Trust5", contexts: ["page"] });
    });
  } catch {
    /* context menus unavailable: nothing to set up */
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  setPanelBehaviorOnActionClick(chrome);
  setupContextMenus();
  ensurePcBackupAlarm().catch(() => {});
  // Restore the chats, settings, keys and history first when this extension
  // ID is new (fresh install, new folder, store copy); otherwise save a
  // snapshot. Then do the normal startup work on the restored data.
  pcBackupTick(details.reason || "install")
    .catch(() => {})
    .finally(() => {
      runStartupConfigJobs();
      recoverChildTasksOnStart().catch(() => {});
      reconcileAlarms();
      reconcileWatchAlarms();
      ensureAutoBackupAlarm();
      ensureKeySyncAlarm().catch(() => {});
      ensureUpdateAlarm();
      checkForUpdates().catch(() => {});
      withHistory(reconcileHistory).catch(() => {});
      syncBridge();
      syncCompanionPairing().catch(() => {});
      runAutoKeyScan({ reason: "startup" }).catch(() => {});
      // Do not open a Settings tab here. A new tab covers the tabs the user
      // already has open. Chrome also does not let an extension open its side
      // panel without a click, so the chat opens on the toolbar icon (Ctrl+E).
    });
});

chrome.runtime.onStartup.addListener(() => {
  setPanelBehaviorOnActionClick(chrome);
  syncBridge();
  ensurePcBackupAlarm().catch(() => {});
  pcBackupTick("startup")
    .catch(() => {})
    .finally(() => {
      runStartupConfigJobs();
      recoverChildTasksOnStart().catch(() => {});
      reconcileAlarms();
      reconcileWatchAlarms();
      ensureAutoBackupAlarm();
      ensureKeySyncAlarm().catch(() => {});
      ensureUpdateAlarm();
      checkForUpdates().catch(() => {});
      // Daily belt-and-braces: if the daily alarm hasn't fired for 20h+ (laptop
      // asleep, Chrome closed), catch the backup up on startup.
      maybeAutoBackup().catch(() => {});
      withHistory(reconcileHistory).catch(() => {});
      syncCompanionPairing().catch(() => {});
      runAutoKeyScan({ reason: "startup" }).catch(() => {});
    });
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

// Every few minutes, sync keys between the extension and the shared vault.
// This brings keys added in the router dashboard into the extension and
// keeps every key in one encrypted vault, with no user action.
const KEY_SYNC_ALARM = "trust5-key-sync";
const KEY_SYNC_PERIOD_MIN = 5;

async function ensureKeySyncAlarm() {
  const existing = await chrome.alarms.get(KEY_SYNC_ALARM).catch(() => null);
  if (!existing) {
    chrome.alarms.create(KEY_SYNC_ALARM, { delayInMinutes: 2, periodInMinutes: KEY_SYNC_PERIOD_MIN });
  }
}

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
  const full = await buildFullBackupPayload(grab, {
    config,
    vault: (await grab("vaultKey")) || [],
    freewalk: (await grab("freewalkKey")) || [],
    scoutLog: (await grab("scoutKey")) || [],
  });
  // The daily file is plain JSON in Downloads, so it never contains API keys.
  // Keys stay in the encrypted shared vault and in the password-protected
  // "Export encrypted" file.
  const payload = redactSecretsForBackup(full);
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
  // Ask the helper to sync the router and the shared vault both ways, so keys
  // added in the router dashboard reach the extension straight away.
  try { await readLocalAiHelperResult(); } catch { /* helper is optional */ }
  try { await syncSharedVaultFromBridge(); } catch { /* bridge is optional */ }
  try { await syncRun247(); } catch { /* helper is optional */ }
  try { await syncRemote(); } catch { /* remote chat is optional */ }
}

// 24/7 mode: while settings.run247 is on, the helper keeps a watchdog alive
// (it restarts the helper, and on Windows opens Chrome when it is closed) and
// this worker re-checks once a minute so alarms and watches keep firing.
const RUN247_ALARM = "trust5:run247";

async function syncRun247(configArg) {
  const config = configArg || (await loadConfig());
  const on = !!(config.settings && config.settings.run247 === true);
  try {
    if (on) {
      const existing = await chrome.alarms.get(RUN247_ALARM).catch(() => null);
      if (!existing) chrome.alarms.create(RUN247_ALARM, { delayInMinutes: 1, periodInMinutes: 1 });
    } else {
      await chrome.alarms.clear(RUN247_ALARM);
    }
  } catch {
    /* alarms unavailable in some test harnesses */
  }
  try {
    const res = await setHelperRun247(on, { runtime: chrome.runtime, timeoutMs: 4000 });
    return !!(res && res.ok);
  } catch {
    return false;
  }
}

async function run247Heartbeat() {
  const config = await loadConfig();
  if (!config.settings || config.settings.run247 !== true) {
    await chrome.alarms.clear(RUN247_ALARM).catch(() => {});
    return;
  }
  reconcileAlarms().catch(() => {});
  reconcileWatchAlarms().catch(() => {});
  try {
    await setHelperRun247(true, { runtime: chrome.runtime, timeoutMs: 4000 });
  } catch {
    /* helper or bridge not there right now: retried next minute */
  }
}

async function scheduleVaultSyncRetry() {
  try {
    const got = await chrome.storage.local.get(VAULT_SYNC_START_KEY);
    const started = Number(got && got[VAULT_SYNC_START_KEY]) || 0;
    if (!started) await chrome.storage.local.set({ [VAULT_SYNC_START_KEY]: Date.now() });
    else if (Date.now() - started > VAULT_SYNC_WINDOW_MS) return;
    chrome.alarms.create(VAULT_SYNC_ALARM, { delayInMinutes: 1 });
  } catch {
    /* alarms are unavailable in some test harnesses */
  }
}

async function clearVaultSyncRetry() {
  try {
    await chrome.alarms.clear(VAULT_SYNC_ALARM);
    await chrome.storage.local.remove(VAULT_SYNC_START_KEY);
  } catch {
    /* ignore */
  }
}

async function runVaultSyncRetry() {
  const state = await syncSharedVaultFromBridge().catch(() => null);
  if (state && state.ok) await clearVaultSyncRetry();
  else await scheduleVaultSyncRetry();
}

// Pull providers from the shared Trust5 vault through the native bridge. This
// is how providers saved by Trust5 Desktop or the PC scanner reach the
// extension with no manual copy. It also brings keys back after an update or
// a reinstall. A missing bridge is a quiet no-op.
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
    await clearVaultSyncRetry();
    // Keys typed into provider cards in the extension go into the shared vault
    // too, so one encrypted vault holds every key.
    let pushed = 0;
    try {
      const push = await pushSharedVaultJob({
        loadConfig,
        pullProviders: () => getSharedVaultProviders({ runtime: chrome.runtime, timeoutMs: 8000 }),
        saveProvider: (provider) => saveSharedVaultProvider(provider, { runtime: chrome.runtime, timeoutMs: 8000 }),
      });
      pushed = Number(push && push.pushed) || 0;
    } catch {
      /* bridge is optional */
    }
    state.pushedKeys = pushed;
    // Keys came back from the shared vault, or a new key was saved to it. Ask
    // the helper to start the router and put the same keys into it too.
    if (state.addedKeys > 0 || state.addedProviders > 0 || pushed > 0) {
      readLocalAiHelperResult().catch(() => {});
    }
  } else if (state && state.locked) {
    // The helper is still unlocking its vault (Windows DPAPI can be slow on
    // the first start). Check again on a short alarm.
    await scheduleVaultSyncRetry();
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
  syncRun247().catch(() => {});
  syncRemote().catch(() => {});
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
  if (alarm.name === RUN247_ALARM) {
    run247Heartbeat().catch(() => {});
  } else if (alarm.name === REMOTE_ALARM) {
    pollRemoteOnce().catch(() => {});
  } else if (alarm.name.startsWith(SCHED_PREFIX)) {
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

// Update checks: startup, every ten minutes, panel open, or the manual button.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM) checkForUpdates().catch(() => {});
});

// Clicking the "update available" notice clears it and opens the side panel
// (Settings when Chrome blocks that) so the Update button is one click away.
chrome.notifications.onClicked.addListener((id) => {
  if (!String(id || "").startsWith("trust5-update-")) return;
  try {
    chrome.notifications.clear(id);
  } catch {
    /* already gone */
  }
  (async () => {
    try {
      if (chrome.sidePanel && chrome.sidePanel.open) {
        const win = await chrome.windows.getLastFocused();
        if (win && win.id != null) {
          await chrome.sidePanel.open({ windowId: win.id });
          return;
        }
      }
    } catch {
      /* fall through to Settings */
    }
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL("src/options/options.html") });
    } catch {
      /* nothing else to open */
    }
  })();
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

// Team tab: save OpenBot's MCP URL and key as Trust5's "openbot" MCP server,
// then list its tools to prove the connection. OpenBot runs as its own app;
// Trust5 only talks to it over MCP. The key is stored in config like any other
// MCP token and never returned to the caller.
async function connectOpenBotToMcp({ url, token } = {}) {
  try {
    const config = await loadConfig();
    const next = upsertOpenBotMcpServer(config.mcpServers || [], { url, token });
    if (!next.ok) return { ok: false, error: next.error };
    config.mcpServers = next.servers;
    await saveConfig(config);
    const test = await listMcpToolsMessage({ serverId: next.serverId });
    if (test && test.ok) {
      const names = (Array.isArray(test.tools) ? test.tools : []).map((t) => (t && t.name) || "").filter(Boolean);
      return { ok: true, saved: true, serverId: next.serverId, count: names.length, tools: names, savedOnly: false };
    }
    return {
      ok: true,
      saved: true,
      serverId: next.serverId,
      savedOnly: true,
      warning: (test && test.error) || "Could not connect to OpenBot yet.",
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || "Could not save the OpenBot connection.") };
  }
}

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
    case MSG.RESUME_RUN: {
      handleResumeRun().then(sendResponse);
      return true;
    }
    case MSG.DISMISS_RESUME: {
      Promise.all([clearRunCheckpoint(), helperDismissResume()]).then(() => sendResponse({ ok: true }));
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
    case MSG.REMOTE_TELEGRAM_FIND: {
      (async () => {
        const cfg = await loadConfig().catch(() => ({}));
        const token = String(msg.token || (cfg && cfg.remote && cfg.remote.telegramToken) || "").trim();
        return await findTelegramChatIds(token, await loadRemoteState());
      })()
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false, error: "Could not reach Telegram. Check your internet connection and try again." }));
      return true;
    }
    case MSG.REMOTE_TELEGRAM_TEST: {
      (async () => {
        const cfg = await loadConfig().catch(() => ({}));
        const token = String(msg.token || (cfg && cfg.remote && cfg.remote.telegramToken) || "").trim();
        return await telegramGetMe(token);
      })()
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false, error: "Could not reach Telegram. Check your internet connection and try again." }));
      return true;
    }
    case MSG.REMOTE_TELEGRAM_SEND: {
      (async () => {
        const cfg = await loadConfig();
        const remote = normalizeRemoteSettings(cfg.remote);
        if (!telegramConfigured(remote)) {
          return { ok: false, error: "Set the bot token and chat ID, then switch on Telegram bot and Enable remote chat first." };
        }
        return await sendTelegramMessage(remote, "Trust5 is connected to this PC. Send a task or a question.");
      })()
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false, error: "Could not reach Telegram. Check your internet connection and try again." }));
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
    case MSG.WEB_DATA_CALL: {
      callCompanionWebData({ url: msg.url, fields: msg.fields, site: msg.site, op: msg.op, args: msg.args }).then(sendResponse).catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e), next: "Try again." }));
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
    case MSG.PC_BACKUP_STATUS: {
      Promise.all([readPcBackupMeta(), getScanServiceSettings().catch(() => ({}))])
        .then(([meta, helper]) => sendResponse({ ok: true, meta, helperConnected: !!(helper && helper.baseUrl && helper.token) }))
        .catch(() => sendResponse({ ok: false, meta: {}, helperConnected: false }));
      return true;
    }
    case MSG.PC_BACKUP_NOW: {
      savePcBackupNow({ reason: "manual", force: true })
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false, error: "The PC backup could not be saved." }));
      return true;
    }
    case MSG.PC_RESTORE_NOW: {
      restorePcState({ force: true, reason: "manual" })
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false, error: "The PC backup could not be restored." }));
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
    case MSG.TEAM_OPENBOT_CONNECT:
    case MSG.TEAM_GET_STATE:
    case MSG.TEAM_START:
    case MSG.TEAM_STOP:
    case MSG.TEAM_CLEAR:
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

// ---------------------------------------------------------------------------
// Team workspace: one shared chat where the Orchestrator, workers and the Judge
// work on a task with the models and keys already set in Trust5. The run lives
// in this worker, not in the tab, so it keeps going when the workspace closes.
// ---------------------------------------------------------------------------
async function loadTeamChat() {
  try {
    const raw = await chrome.storage.local.get(TEAM_CHAT_KEY);
    return normalizeTeamState(raw[TEAM_CHAT_KEY]);
  } catch {
    return null;
  }
}

async function saveTeamChat(state) {
  try {
    await chrome.storage.local.set({ [TEAM_CHAT_KEY]: state });
  } catch {
    /* the live run keeps its own copy */
  }
}

async function teamStateMessage() {
  const config = await loadConfig();
  let state = await loadTeamChat();
  const running = !!currentTeamRun;
  // A saved "running" chat with no run behind it means Chrome closed or the
  // worker restarted mid-task. Say so instead of showing a spinning team.
  if (state && state.status === "running" && !running) {
    state.status = "stopped";
    state.finishedAt = state.finishedAt || Date.now();
    state.messages.push(
      newTeamMessage({
        from: "system",
        kind: "system",
        text: "The team stopped when Chrome closed or the worker restarted. Start a new task to run the team again.",
        round: state.round || 0,
        at: state.finishedAt,
      }),
    );
    await saveTeamChat(state);
  }
  return { ok: true, running, state, roster: teamRosterFor(config), catalog: teamModelCatalog(config) };
}

async function startTeamTask(task) {
  const text = String(task == null ? "" : task).trim().slice(0, 8000);
  if (!text) return { ok: false, error: "Type the task for the team first." };
  if (currentTeamRun) return { ok: false, error: "The team is already working on a task. Stop it first." };
  const config = await loadConfig();
  if (!pickTeamRoute("orchestrator", config)) {
    return { ok: false, error: "Add a model provider in Settings first. The team uses your Trust5 models and keys." };
  }
  const state = createTeamState(text);
  const controller = new AbortController();
  currentTeamRun = { controller };
  startKeepAlive();
  try {
    await chrome.storage.local.set({ [TEAM_CHAT_KEY]: state });
  } catch {
    currentTeamRun = null;
    if (!currentRun) stopKeepAlive();
    return { ok: false, error: "Could not save the team chat. Check the browser storage space." };
  }
  runTeam({
    task: text,
    config,
    callModel,
    signal: controller.signal,
    onUpdate: async (s) => {
      await saveTeamChat(s);
    },
  })
    .catch(async (e) => {
      // runTeam reports its own errors; this is only a last guard.
      const cur = await loadTeamChat();
      if (cur && cur.status === "running") {
        cur.status = "error";
        cur.error = String(e?.message || e).slice(0, 500);
        cur.finishedAt = Date.now();
        cur.messages.push(newTeamMessage({ from: "system", kind: "system", text: `Team error: ${cur.error}`, round: cur.round || 0, at: cur.finishedAt }));
        await saveTeamChat(cur);
      }
    })
    .finally(() => {
      if (currentTeamRun && currentTeamRun.controller === controller) currentTeamRun = null;
      if (!currentRun && !recording) stopKeepAlive();
    });
  return { ok: true, state };
}

function stopTeamTask() {
  if (!currentTeamRun) return { ok: false, error: "The team is not working on a task." };
  try {
    currentTeamRun.controller.abort();
  } catch {
    /* already stopped */
  }
  return { ok: true };
}

async function clearTeamChat() {
  if (currentTeamRun) return { ok: false, error: "Stop the team first, then clear the chat." };
  try {
    await chrome.storage.local.remove(TEAM_CHAT_KEY);
  } catch {
    return { ok: false, error: "Could not clear the team chat." };
  }
  return { ok: true };
}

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
      case MSG.TEAM_OPENBOT_CONNECT:
        return await connectOpenBotToMcp({ url: msg.url, token: msg.token });
      case MSG.TEAM_GET_STATE:
        return await teamStateMessage();
      case MSG.TEAM_START:
        return await startTeamTask(msg.task);
      case MSG.TEAM_STOP:
        return stopTeamTask();
      case MSG.TEAM_CLEAR:
        return await clearTeamChat();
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
    resume: currentRun ? null : await readResumeInfo(),
  };
}

// The resume card in the panel: an interrupted run from an earlier worker or
// browser session, if it is still fresh enough to continue.
async function readResumeInfo() {
  // Local Chrome storage answers at once. The helper copy is the fallback
  // when Chrome's extension storage was cleared (browser reset, reinstall),
  // so GET_STATE never waits on the native bridge in the normal case.
  let raw = await loadRunCheckpoint();
  if (raw && raw.status === "running") {
    raw = markInterrupted(raw);
    await saveRunCheckpoint(raw);
  }
  if (isResumable(raw)) return resumeInfo(raw);
  const fromHelper = await helperResumableRun();
  if (fromHelper) return resumeInfo(fromHelper.checkpoint);
  return resumeInfo(raw);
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

  // Durable checkpoint for this run: saved after every model step so a run
  // that dies with Chrome can be resumed from where it stopped. The PC helper
  // keeps the durable copy; the local Chrome-storage copy is the fallback.
  let runCheckpoint = newCheckpoint({
    sessionId: runSession.id,
    task: taskText,
    source: msg.source || "chat",
    tabId: initialTabId,
    groupId: runSession.groupId ?? null,
    model: config.activeModel,
    provider: provider.name,
  });
  await saveRunCheckpoint(runCheckpoint);
  // Register the run with the helper in the background so a slow or missing
  // bridge never delays the task. The first checkpoint catches up as soon
  // as the helper answers; an old interrupted run is dismissed first.
  helperCheckpointsOff = false;
  let helperRunId = null;
  const helperRunReady = queueHelperRun(async () => {
    await helperDismissRaw();
    return helperStartRun({
      task: taskText,
      source: msg.source || "chat",
      sessionId: runSession.id,
      tabId: initialTabId,
      groupId: runSession.groupId ?? null,
      model: config.activeModel,
      provider: provider.name,
      stepLimit: Number(config.settings.maxSteps) || 25,
      budget: { maxSteps: Number(config.settings.maxSteps) || 25 },
    });
  }).then((id) => {
    helperRunId = id;
    if (id) queueHelperCheckpoint(id, runCheckpoint);
    return id;
  });
  // End state of this run, for the helper's outcome record.
  const end = { kind: "aborted", summary: "" };
  const emitRun = (ev) => {
    if (ev && ev.kind === "finish" && ev.summary) end.summary = String(ev.summary).slice(0, 2000);
    if (ev && ev.kind === "done") end.kind = "done";
    else if (ev && ev.kind === "error") end.kind = "failed";
    else if (ev && ev.kind === "aborted") end.kind = "aborted";
    emit(ev);
  };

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
    onCheckpoint: (snap) => {
      runCheckpoint = updateCheckpoint(runCheckpoint, { step: snap.step, conversation: snap.conversation }) || runCheckpoint;
      if (helperRunId) queueHelperCheckpoint(helperRunId, runCheckpoint);
      return saveRunCheckpoint(runCheckpoint);
    },
    signal: controller.signal,
    emit: emitRun,
    requestPermission,
    requestPlanApproval,
    requestContinue,
    saveSitePermission: (origin, value) => setSitePermission(origin, value),
    scanApiKeys: () => runAutoKeyScan({ reason: "agent", force: true }),
    webDataCall: callCompanionWebData,
    getDesktopServiceSettings: async () => (await chrome.storage.local.get(SCAN_SERVICE_SETTINGS_KEY))[SCAN_SERVICE_SETTINGS_KEY] || {},
    groupTab: groupRunTab,
    getGroupId: () => runSession.groupId,
  })
    .catch((e) => emitRun({ kind: "error", error: String(e.message || e) }))
    .finally(async () => {
      // Detach the debugger (removes the "debugging this browser" banner).
      await detachAll().catch(() => {});
      // Before idle, so whoever waits for idle sees the saved chat.
      await saveRun(runSession, runConversation, saveMeta).catch(() => {});
      await clearRunCheckpoint();
      await helperFinishRun(helperRunReady, end.kind, end.summary);
      currentRun = null;
      if (!recording) stopKeepAlive(); // an active recording still needs it
      emit({ kind: "idle" });
    });

  return { ok: true };
}

// Resume a task that stopped when Chrome closed or the worker died. The
// checkpoint holds the chat so far, the step to continue from and the tab.
async function handleResumeRun() {
  if (currentRun) return { ok: false, error: "busy" };
  // Local copy first (fast, no bridge wait). When Chrome's own storage was
  // cleared, fall back to the helper's copy on the PC.
  let raw = await loadRunCheckpoint();
  let helperRunId = null;
  if (isResumable(raw)) {
    const fromHelper = await helperResumableRun();
    if (fromHelper && fromHelper.checkpoint.sessionId && fromHelper.checkpoint.sessionId === raw.sessionId) {
      helperRunId = fromHelper.id;
    }
  } else {
    const fromHelper = await helperResumableRun();
    if (fromHelper) {
      raw = fromHelper.checkpoint;
      helperRunId = fromHelper.id;
    }
  }
  if (!isResumable(raw)) {
    if (raw) await clearRunCheckpoint();
    return { ok: false, error: "no-resume" };
  }
  let active = await getActiveProvider();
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
    emit({ kind: "error", error: "No model selected. Open Settings to choose one." });
    emit({ kind: "idle" });
    return { ok: false, error: "no-model" };
  }
  const tabId = await resumeTabId(raw.tabId);
  if (tabId == null) {
    emit({ kind: "error", error: "Could not find a tab to resume on. Open the page again, then press Resume." });
    emit({ kind: "idle" });
    return { ok: false, error: "no-tab" };
  }
  await loadLive();
  const resumedConversation = resumeConversation(raw);
  const runSession = {
    id: raw.sessionId || crypto.randomUUID(),
    sensitive: touchesSensitiveSite(resumedConversation),
    ...(raw.groupId != null ? { groupId: raw.groupId } : {}),
  };
  conversation = resumedConversation;
  session = runSession;
  await writeHot().catch(() => {});
  const runConversation = conversation;
  const saveMeta = { model: config.activeModel, provider: provider.name };
  const controller = new AbortController();
  currentRun = { controller, chat: true };
  const groupRunTab = async (id) => {
    const gid = await groupTab(id, runSession.groupId);
    if (gid == null || gid === runSession.groupId) return;
    runSession.groupId = gid;
    if (runSession === session) await writeHot();
  };
  await groupRunTab(tabId).catch(() => {});
  // Claim the helper run so it shows as running (not resumable) while it runs.
  helperCheckpointsOff = false;
  if (helperRunId) {
    const claimedId = helperRunId;
    const claimed = await queueHelperRun(async () => {
      try {
        return await resumeHelperRun(claimedId, HELPER_RUN);
      } catch {
        return null;
      }
    });
    if (!claimed || !claimed.ok) helperRunId = null;
  }
  await saveRunCheckpoint(raw);
  startKeepAlive();
  let cp = raw;
  const end = { kind: "aborted", summary: "" };
  const emitRun = (ev) => {
    if (ev && ev.kind === "finish" && ev.summary) end.summary = String(ev.summary).slice(0, 2000);
    if (ev && ev.kind === "done") end.kind = "done";
    else if (ev && ev.kind === "error") end.kind = "failed";
    else if (ev && ev.kind === "aborted") end.kind = "aborted";
    emit(ev);
  };
  emitRun({ kind: "note", icon: "dot", text: `Resumed after a restart at step ${raw.step + 1}.` });
  runAgent({
    conversation,
    config,
    provider,
    initialTabId: tabId,
    startHere: raw.source !== "workflow",
    resumeStep: raw.step,
    parentTaskId: runSession.id,
    signal: controller.signal,
    emit: emitRun,
    onCheckpoint: (snap) => {
      cp = updateCheckpoint(cp, { step: snap.step, conversation: snap.conversation }) || cp;
      if (helperRunId) queueHelperCheckpoint(helperRunId, cp);
      return saveRunCheckpoint(cp);
    },
    requestPermission,
    requestPlanApproval,
    requestContinue,
    saveSitePermission: (origin, value) => setSitePermission(origin, value),
    scanApiKeys: () => runAutoKeyScan({ reason: "agent", force: true }),
    webDataCall: callCompanionWebData,
    getDesktopServiceSettings: async () => (await chrome.storage.local.get(SCAN_SERVICE_SETTINGS_KEY))[SCAN_SERVICE_SETTINGS_KEY] || {},
    groupTab: groupRunTab,
    getGroupId: () => runSession.groupId,
  })
    .catch((e) => emitRun({ kind: "error", error: String(e.message || e) }))
    .finally(async () => {
      await detachAll().catch(() => {});
      await saveRun(runSession, runConversation, saveMeta).catch(() => {});
      await clearRunCheckpoint();
      await helperFinishRun(helperRunId, end.kind, end.summary);
      currentRun = null;
      if (!recording) stopKeepAlive();
      emit({ kind: "idle" });
    });
  return { ok: true };
}

// The tab a resumed run works on: the saved one if it still shows a web page,
// else the active tab, else the first web tab in any window.
async function resumeTabId(saved) {
  if (Number.isInteger(saved)) {
    const tab = await chrome.tabs.get(saved).catch(() => null);
    if (tab && tab.url && /^https?:/i.test(tab.url)) return saved;
  }
  const active = await getActiveContentTabId();
  if (active != null) return active;
  const tabs = await chrome.tabs.query({}).catch(() => []);
  const web = (tabs || []).find((t) => t && t.url && /^https?:/i.test(t.url));
  return web ? web.id : null;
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
  // Wait for the content script to arm its listeners before the panel shows
  // the recording banner, so the first click or keystroke is never lost.
  await chrome.tabs.sendMessage(tabId, { type: MSG.CS_RECORD, on: true }).catch(() => {});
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

// --- Remote chat: Telegram bot and Twilio texts -----------------------------
// Messages from the one approved Telegram chat or the owner's mobile run a
// task on this PC and the reply goes back the same way. It uses the same
// unattended rules as a scheduled task: nobody is at the PC to answer a
// confirmation, so a risky step stops and says so in the reply.

let remotePolling = false;
let remoteLoopTimer = null;

async function loadRemoteState() {
  try {
    const raw = await chrome.storage.local.get(REMOTE_STATE_KEY);
    const s = raw[REMOTE_STATE_KEY];
    return s && typeof s === "object" ? s : {};
  } catch {
    return {};
  }
}

async function saveRemoteState(state) {
  try {
    await chrome.storage.local.set({ [REMOTE_STATE_KEY]: state });
  } catch {
    /* best effort */
  }
}

async function syncRemote() {
  let config;
  try {
    config = await loadConfig();
  } catch {
    return;
  }
  const on = remoteConfigured(config.remote, config.sms);
  try {
    if (on) {
      const existing = await chrome.alarms.get(REMOTE_ALARM).catch(() => null);
      if (!existing) chrome.alarms.create(REMOTE_ALARM, { delayInMinutes: 1, periodInMinutes: 1 });
    } else {
      await chrome.alarms.clear(REMOTE_ALARM);
    }
  } catch {
    /* alarms unavailable in some test harnesses */
  }
  if (on) {
    ensureRemoteLoop();
  } else if (remoteLoopTimer) {
    clearTimeout(remoteLoopTimer);
    remoteLoopTimer = null;
  }
}

// The Telegram getUpdates call is a 25-second long poll, so while Telegram is
// on the next poll is chained right after the last one finishes (the worker
// stays alive during the fetch). Texts need no fast loop: the one-minute alarm
// is enough.
function ensureRemoteLoop() {
  if (remoteLoopTimer) return;
  remoteLoopTimer = setTimeout(async () => {
    remoteLoopTimer = null;
    try {
      await pollRemoteOnce();
    } catch {
      /* the next alarm retries */
    }
    try {
      const config = await loadConfig();
      if (telegramBridgeConfigured(config.remote)) ensureRemoteLoop();
    } catch {
      /* ignore */
    }
  }, 1200);
}

async function pollRemoteOnce() {
  if (remotePolling) return;
  remotePolling = true;
  try {
    const config = await loadConfig();
    const remote = normalizeRemoteSettings(config.remote);
    const sms = normalizeSmsSettings(config.sms);
    const state = await loadRemoteState();
    let changed = false;
    const jobs = [];
    if (telegramBridgeConfigured(remote)) {
      const out = await pollTelegram(remote, state);
      changed = changed || out.changed;
      for (const m of out.messages) jobs.push({ channel: "telegram", ...m });
    }
    if (remoteSmsConfigured(remote, sms)) {
      // Texts: check at most every 30 seconds, even when the worker is awake.
      if (!state.lastSmsPollAt || Date.now() - state.lastSmsPollAt >= 30_000) {
        const out = await pollSms(remote, sms, state);
        changed = changed || out.changed;
        for (const m of out.messages) jobs.push({ channel: "sms", ...m });
      }
    }
    if (changed) await saveRemoteState(state);
    for (const job of jobs) {
      if (job.channel === "telegram") {
        const cmd = parseTelegramCommand(job.text);
        if (cmd.cmd === "start" || cmd.cmd === "help") {
          await sendTelegramMessage(
            remote,
            "Trust5 is connected to this PC. Send a task or a question. Keep it short. Anything that needs approval on the PC stops and tells you here.",
          );
          continue;
        }
      }
      const res = await runRemoteTask(job.channel, job.text);
      if (job.channel === "telegram") await sendTelegramMessage(remote, res.reply);
      else await sendSmsReply(sms, remote, res.reply);
    }
  } catch {
    /* remote polling is best effort; the next alarm tries again */
  } finally {
    remotePolling = false;
  }
}

async function runRemoteTask(channel, messageText) {
  const text = String(messageText || "").trim().slice(0, 2000);
  if (!text) return { ok: false, reply: "Send some words for Trust5 to work on." };
  if (currentRun) return { ok: false, reply: "Trust5 is busy with another task on the PC. Try again in a minute." };
  const { config, provider } = await getActiveProvider();
  if (!provider || !config.activeModel) {
    return {
      ok: false,
      reply: "No AI model is set up in Trust5 on the PC. Open Settings on the PC, add a provider and a model, then try again.",
    };
  }
  // Work where the user left the browser, or in a spare tab when the front
  // tab is not a web page (for example the Trust5 settings page).
  let tabId = null;
  try {
    tabId = await getActiveContentTabId();
    const open = tabId != null ? await chrome.tabs.get(tabId).catch(() => null) : null;
    if (!open || !/^https?:/i.test(open.url || "")) {
      const spare = await chrome.tabs.create({ url: "https://example.com/", active: false }).catch(() => null);
      if (spare && spare.id != null) {
        tabId = spare.id;
        await waitTabComplete(tabId);
      }
    }
  } catch {
    /* fall through to the no-tab reply */
  }
  if (tabId == null) return { ok: false, reply: "No browser tab is free for Trust5 to use on the PC." };

  const controller = new AbortController();
  currentRun = { controller, chat: false };
  startKeepAlive();
  const conversation = [{ role: "user", content: text }];
  let summary = "";
  let errored = false;
  try {
    await runAgent({
      conversation,
      config: {
        ...config,
        settings: {
          ...config.settings,
          autonomy: "auto",
          maxSteps: Math.min(Number(config.settings.maxSteps) || REMOTE_STEPS_MAX, REMOTE_STEPS_MAX),
        },
      },
      provider,
      initialTabId: tabId,
      parentTaskId: `remote:${channel}:${Date.now()}`,
      signal: controller.signal,
      emit: (ev) => {
        if (ev.kind === "tool_end") appendActivity(activityFromToolEnd(redactEvent(ev), { source: "external" })).catch(() => {});
        if (ev.kind === "finish" && ev.summary) summary = ev.summary;
        else if (ev.kind === "assistant_end" && ev.content) summary = ev.content;
        else if (ev.kind === "error") {
          errored = true;
          if (!summary) summary = "Error: " + ev.error;
        } else if (ev.kind === "tool_end" && ev.ok === false && /Declined by user/.test(ev.summary || "")) {
          if (!summary) summary = "Stopped: that step needed your approval on the PC.";
        }
      },
      requestPermission: async () => "decline",
      requestPlanApproval: async () => false,
      requestContinue: async () => false,
      saveSitePermission: () => {},
      unattended: true,
      getDesktopServiceSettings: async () => (await chrome.storage.local.get(SCAN_SERVICE_SETTINGS_KEY))[SCAN_SERVICE_SETTINGS_KEY] || {},
    });
  } catch (e) {
    errored = true;
    summary = "Error: " + (e.message || e);
  } finally {
    await detachAll().catch(() => {});
    currentRun = null;
    if (!recording) stopKeepAlive();
  }
  return { ok: !errored, reply: summary || "Done." };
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
      // Run 24/7 can open Chrome with only the Trust5 page showing; a task with
      // no address of its own still needs a normal web page to work from.
      const open = tabId != null ? await chrome.tabs.get(tabId).catch(() => null) : null;
      if (!open || !/^https?:/i.test(open.url || "")) {
        const spare = await chrome.tabs.create({ url: "https://example.com/", active: false }).catch(() => null);
        if (spare && spare.id != null) {
          tabId = spare.id;
          await waitTabComplete(tabId);
        }
      }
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
    webDataCall: callCompanionWebData,
      // Unattended: desktop actions still need an approval parked in the inbox.
      unattended: true,
      getDesktopServiceSettings: async () => (await chrome.storage.local.get(SCAN_SERVICE_SETTINGS_KEY))[SCAN_SERVICE_SETTINGS_KEY] || {},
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
