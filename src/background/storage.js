// Thin wrapper over chrome.storage.local for the Trust5 config object.
// All secrets (API keys) live here, in the extension's local storage only —
// they are never sent anywhere except directly to the provider endpoint the
// user configured.

import {
  STORAGE_KEY,
  TASK_RUNS_KEY,
  ROUTINE_LOG_KEY,
  ACTIVITY_LOG_KEY,
  INBOX_KEY,
  DEFAULT_CONFIG,
  DEFAULT_SETTINGS,
  SESSIONS_INDEX_KEY,
  SESSION_BODY_PREFIX,
  PROMPT_HISTORY_KEY,
  SITE_RULE_META_KEY,
} from "../common/constants.js";
import { readRuleMeta, setRule, revokeRule } from "../common/standing-rules.js";
import { readIndex, emptyIndex } from "./sessions.js";
import { readRoutineLog, appendRoutineRun, pruneRoutineLog } from "../common/routines.js";
import { readActivityLog, appendActivityLog } from "../common/activity.js";
import { readInbox, addInboxRequest, removeInboxRequest, removeInboxForTask } from "../common/approvals.js";
import { normalizeAgentProfiles } from "../common/agent-profiles.js";
import { normalizeEmailSettings } from "../common/email.js";
import { normalizeGithubSettings } from "../common/github.js";
import { normalizeNotifySettings } from "../common/notify.js";
import { normalizeSmsSettings } from "../common/sms.js";
import { normalizeRemoteSettings } from "../common/remote.js";
import { normalizeDesktopSettings } from "../common/desktop.js";
import { normalizeDeveloperSettings } from "../common/developer.js";

export async function loadConfig() {
  const raw = await chrome.storage.local.get(STORAGE_KEY);
  const stored = raw[STORAGE_KEY];
  if (!stored) return structuredClone(DEFAULT_CONFIG);
  // Merge to tolerate configs written by older versions.
  return {
    ...structuredClone(DEFAULT_CONFIG),
    ...stored,
    settings: { ...DEFAULT_SETTINGS, ...(stored.settings || {}) },
    sitePermissions: { ...(stored.sitePermissions || {}) },
    providers: Array.isArray(stored.providers) ? stored.providers : [],
    prompts: Array.isArray(stored.prompts) ? stored.prompts : [],
    scheduledTasks: Array.isArray(stored.scheduledTasks) ? stored.scheduledTasks : [],
    workflows: Array.isArray(stored.workflows) ? stored.workflows : [],
    mcpServers: Array.isArray(stored.mcpServers) ? stored.mcpServers : [],
    // Nested, so the top-level spread above isn't enough: a config saved before
    // a feature switch existed must still come back with every switch present
    // (and off), not undefined.
    decisions: {
      ...DEFAULT_CONFIG.decisions,
      ...(stored.decisions || {}),
      features: { ...DEFAULT_CONFIG.decisions.features, ...((stored.decisions || {}).features || {}) },
    },
    webSearch: {
      ...DEFAULT_CONFIG.webSearch,
      ...(stored.webSearch || {}),
    },
    imageGen: {
      ...DEFAULT_CONFIG.imageGen,
      ...(stored.imageGen || {}),
    },
    email: normalizeEmailSettings(stored.email),
    github: normalizeGithubSettings(stored.github),
    notify: normalizeNotifySettings(stored.notify),
    sms: normalizeSmsSettings(stored.sms),
    remote: normalizeRemoteSettings(stored.remote),
    desktop: normalizeDesktopSettings(stored.desktop),
    developer: normalizeDeveloperSettings(stored.developer),
    agentProfiles: normalizeAgentProfiles(stored.agentProfiles),
  };
}

export async function saveConfig(config) {
  await chrome.storage.local.set({ [STORAGE_KEY]: config });
  return config;
}

// Scheduled-run bookkeeping, keyed by task id: { lastResult, lastRunAt,
// suppressedCount }. Kept out of the config object on purpose — see
// TASK_RUNS_KEY — so finishing a run never rewrites the config that drives the
// alarms, and the options page can't clobber it with a stale snapshot.
export async function loadTaskRuns() {
  try {
    const raw = await chrome.storage.local.get(TASK_RUNS_KEY);
    const stored = raw[TASK_RUNS_KEY];
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
}

export async function recordTaskRun(id, run, knownIds) {
  const all = await loadTaskRuns();
  all[id] = run;
  // Deleting a task in Settings shouldn't leave its last result behind forever;
  // prune while we're writing anyway.
  if (Array.isArray(knownIds)) {
    for (const k of Object.keys(all)) if (!knownIds.includes(k)) delete all[k];
  }
  await chrome.storage.local.set({ [TASK_RUNS_KEY]: all });
  return all;
}

// Routine run log (ROUTINE_LOG_KEY): one bounded array, newest first. The
// worker appends; the options page reads. Never throws on bad stored data.
export async function loadRoutineLog() {
  try {
    const raw = await chrome.storage.local.get(ROUTINE_LOG_KEY);
    return readRoutineLog(raw[ROUTINE_LOG_KEY]);
  } catch {
    return [];
  }
}

export async function appendRoutineLog(entry, { knownTaskIds } = {}) {
  const current = await loadRoutineLog();
  const next = appendRoutineRun(current, entry, { knownTaskIds });
  await chrome.storage.local.set({ [ROUTINE_LOG_KEY]: next });
  return next;
}

// Drop entries whose task was deleted from Settings. Writes only on change.
export async function pruneRoutineLogStore(knownTaskIds) {
  const current = await loadRoutineLog();
  const next = pruneRoutineLog(current, knownTaskIds);
  if (next.length !== current.length) await chrome.storage.local.set({ [ROUTINE_LOG_KEY]: next });
  return next;
}

// Activity log (ACTIVITY_LOG_KEY). Writes are serialized through one promise
// chain: a permission proposal and its decision can land in the same tick, and
// two read-modify-write storage calls would race and drop one.
let activityWrite = Promise.resolve();

export async function loadActivityLog() {
  try {
    const raw = await chrome.storage.local.get(ACTIVITY_LOG_KEY);
    return readActivityLog(raw[ACTIVITY_LOG_KEY]);
  } catch {
    return [];
  }
}

export function appendActivity(entry) {
  const job = activityWrite.then(async () => {
    const current = await loadActivityLog();
    // The pure builders in common/activity.js describe the event only. Stamp
    // time and id here, or normalizeActivityEntry drops the entry as junk.
    const now = Date.now();
    const stamped =
      entry && typeof entry === "object"
        ? {
            ...entry,
            ts: Number(entry.ts) > 0 ? entry.ts : now,
            id:
              typeof entry.id === "string" && entry.id
                ? entry.id
                : typeof crypto !== "undefined" && crypto.randomUUID
                  ? crypto.randomUUID()
                  : `${now}:${Math.random().toString(36).slice(2)}`,
          }
        : entry;
    const next = appendActivityLog(current, stamped);
    await chrome.storage.local.set({ [ACTIVITY_LOG_KEY]: next });
    return next;
  });
  activityWrite = job.catch(() => {});
  return job;
}

export async function clearActivityLog() {
  const job = activityWrite.then(async () => {
    await chrome.storage.local.set({ [ACTIVITY_LOG_KEY]: [] });
    return [];
  });
  activityWrite = job.catch(() => {});
  return job;
}

// "Needs you" approval inbox (INBOX_KEY). One serialized writer, like the
// activity log, so a park and a decision cannot overwrite each other.
let inboxWrite = Promise.resolve();

function queueInbox(fn) {
  const job = inboxWrite.then(fn);
  inboxWrite = job.catch(() => {});
  return job;
}

export async function loadInbox() {
  try {
    const raw = await chrome.storage.local.get(INBOX_KEY);
    return readInbox(raw[INBOX_KEY]);
  } catch {
    return [];
  }
}

export function addInboxItem(item) {
  return queueInbox(async () => {
    const current = await loadInbox();
    const next = addInboxRequest(current, item);
    await chrome.storage.local.set({ [INBOX_KEY]: next });
    return next;
  });
}

export function removeInboxItem(id) {
  return queueInbox(async () => {
    const current = await loadInbox();
    const next = removeInboxRequest(current, id);
    await chrome.storage.local.set({ [INBOX_KEY]: next });
    return next;
  });
}

export function removeInboxForTaskStore(taskId) {
  return queueInbox(async () => {
    const current = await loadInbox();
    const next = removeInboxForTask(current, taskId);
    if (next.length !== current.length) await chrome.storage.local.set({ [INBOX_KEY]: next });
    return next;
  });
}

// Drop parked questions for tasks that were deleted or paused in Settings.
export function pruneInboxStore(tasks) {
  const keep = new Set((tasks || []).filter((t) => t && t.enabled).map((t) => t.id));
  return queueInbox(async () => {
    const current = await loadInbox();
    const next = current.filter((item) => keep.has(item.taskId));
    if (next.length !== current.length) await chrome.storage.local.set({ [INBOX_KEY]: next });
    return next;
  });
}

export async function getActiveProvider() {
  const config = await loadConfig();
  const provider = config.providers.find((p) => p.id === config.activeProviderId) || null;
  return { config, provider };
}

export async function setSitePermission(origin, value) {
  const config = await loadConfig();
  // Keep the date of each standing rule in its own key (see standing-rules.js).
  let meta = {};
  try {
    const raw = await chrome.storage.local.get(SITE_RULE_META_KEY);
    meta = readRuleMeta(raw[SITE_RULE_META_KEY]);
  } catch {
    meta = {};
  }
  if (value === null) {
    delete config.sitePermissions[origin];
    meta = revokeRule({}, meta, origin).ruleMeta;
  } else {
    config.sitePermissions[origin] = value;
    meta = setRule({}, meta, origin, value).ruleMeta;
  }
  await saveConfig(config);
  try {
    await chrome.storage.local.set({ [SITE_RULE_META_KEY]: meta });
  } catch {
    /* the rule itself is saved; the date is best-effort */
  }
  return config;
}

// Chat history: an index key plus one key per chat body (see SESSIONS_INDEX_KEY).
// The service worker is the only writer; it serializes these calls itself.
export async function loadSessionIndex() {
  try {
    const raw = await chrome.storage.local.get(SESSIONS_INDEX_KEY);
    return readIndex(raw[SESSIONS_INDEX_KEY]);
  } catch {
    return emptyIndex();
  }
}

export async function loadSessionBody(id) {
  try {
    const raw = await chrome.storage.local.get(SESSION_BODY_PREFIX + id);
    const body = raw[SESSION_BODY_PREFIX + id];
    if (!body || !Array.isArray(body.messages)) return null;
    return body.trimmed ? { id, messages: body.messages, trimmed: true } : { id, messages: body.messages };
  } catch {
    return null;
  }
}

// One set() for the index and the body, so a worker killed mid-save can't
// leave one updated without the other. Rejects on quota errors, which the
// caller handles.
export async function writeSession(index, body) {
  const items = { [SESSIONS_INDEX_KEY]: index };
  if (body) items[SESSION_BODY_PREFIX + body.id] = body;
  await chrome.storage.local.set(items);
}

export async function writeSessionIndex(index) {
  await chrome.storage.local.set({ [SESSIONS_INDEX_KEY]: index });
}

export async function removeSessionBodies(ids) {
  if (!ids || !ids.length) return;
  await chrome.storage.local.remove(ids.map((id) => SESSION_BODY_PREFIX + id));
}

// getKeys() only exists in newer Chrome; reading everything once is the fallback.
export async function listLocalKeys() {
  if (typeof chrome.storage.local.getKeys === "function") return await chrome.storage.local.getKeys();
  return Object.keys(await chrome.storage.local.get(null));
}

// Every saved chat and the prompt history, as the "keep history" switch promises.
export async function clearAllHistory() {
  const bodies = (await listLocalKeys()).filter((k) => k.startsWith(SESSION_BODY_PREFIX));
  await chrome.storage.local.remove([SESSIONS_INDEX_KEY, PROMPT_HISTORY_KEY, ...bodies]);
}
