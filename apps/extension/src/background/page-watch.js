// Page watch in the service worker: the watch list and the last snapshots live
// in chrome.storage.local, each enabled watch gets a chrome.alarms timer, and a
// changed page leaves a note in a small queue that the side panel drains into
// the chat. The text extraction, diff and note text are pure and live in
// common/page-watch.js (unit-tested).

import {
  PAGE_WATCH_KEY,
  PAGE_WATCH_STATE_KEY,
  PAGE_WATCH_NOTES_KEY,
  PAGE_WATCH_NOTES_MAX,
  MSG,
} from "../common/constants.js";
import {
  WATCH_MAX_WATCHES,
  normalizeWatchUrl,
  normalizeInterval,
  watchLabel,
  runWatchCheck,
} from "../common/page-watch.js";

export const WATCH_ALARM_PREFIX = "osk:watch:";

const checking = new Map(); // id -> promise, so a timer tick and "Check now" don't race
let stateQueue = Promise.resolve(); // serializes state and note-queue writes

// Every read-modify-write of the snapshot map or the note queue runs here, so
// two watches that fire on the same minute can't overwrite each other's state.
function withStateLock(fn) {
  const run = stateQueue.then(fn);
  stateQueue = run.catch(() => {});
  return run;
}

async function readList(key) {
  try {
    const raw = await chrome.storage.local.get(key);
    const value = raw[key];
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

async function readStates() {
  try {
    const raw = await chrome.storage.local.get(PAGE_WATCH_STATE_KEY);
    const value = raw[PAGE_WATCH_STATE_KEY];
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

async function loadWatches() {
  const list = await readList(PAGE_WATCH_KEY);
  return list.filter(
    (w) => w && typeof w === "object" && typeof w.id === "string" && w.id && typeof w.url === "string" && w.url,
  );
}

async function saveWatches(list) {
  await chrome.storage.local.set({ [PAGE_WATCH_KEY]: list });
}

// Same idempotent pattern as the scheduled-task alarms: an alarm that already
// has the right period keeps its next fire time; only new, changed or removed
// watches are touched.
export async function reconcileWatchAlarms() {
  const watches = await loadWatches();
  const wanted = new Map();
  for (const w of watches) {
    const minutes = normalizeInterval(w.intervalMinutes);
    if (w.enabled && minutes != null) wanted.set(WATCH_ALARM_PREFIX + w.id, minutes);
  }
  for (const a of await chrome.alarms.getAll()) {
    if (!a.name.startsWith(WATCH_ALARM_PREFIX)) continue;
    if (wanted.has(a.name) && wanted.get(a.name) === a.periodInMinutes) wanted.delete(a.name);
    else await chrome.alarms.clear(a.name);
  }
  for (const [name, minutes] of wanted) {
    chrome.alarms.create(name, { periodInMinutes: minutes, delayInMinutes: minutes });
  }
}

// Read the page as the signed-in user would see it: cookies go with the request
// (the extension has host permissions), cached copies are skipped, and the
// whole read is cut off after 20 seconds. Only text pages are accepted.
async function fetchWatchPage(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      credentials: "include",
      cache: "no-store",
      redirect: "follow",
      signal: controller.signal,
      headers: { Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (type && !/(text\/|html|xml|json)/.test(type)) throw new Error("Not a text page.");
    return await res.text();
  } catch (e) {
    if (e && e.name === "AbortError") throw new Error("The page took too long to answer.");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// One check for one watch. `force` lets "Check now" run a paused watch; a timer
// tick respects the pause. A note is queued only when the text changed.
export async function runWatchById(id, { force = false } = {}) {
  if (checking.has(id)) return checking.get(id);
  const job = (async () => {
    const watches = await loadWatches();
    const watch = watches.find((w) => w.id === id);
    if (!watch) return { ok: false, error: "not-found" };
    if (!watch.enabled && !force) return { ok: false, error: "paused" };
    const states = await readStates();
    const result = await runWatchCheck(watch, states[id], { fetchText: fetchWatchPage, now: Date.now() });
    await withStateLock(async () => {
      const fresh = await readStates();
      fresh[id] = result.state;
      await chrome.storage.local.set({ [PAGE_WATCH_STATE_KEY]: fresh });
      if (result.note) {
        const notes = await readList(PAGE_WATCH_NOTES_KEY);
        notes.push({
          id: crypto.randomUUID(),
          watchId: id,
          url: watch.url,
          at: Date.now(),
          text: result.note,
        });
        await chrome.storage.local.set({ [PAGE_WATCH_NOTES_KEY]: notes.slice(-PAGE_WATCH_NOTES_MAX) });
      }
    });
    // Wake an open side panel: it drains new notes into the chat and redraws
    // its watch list. With no panel open this rejects and is ignored.
    chrome.runtime.sendMessage({ type: MSG.AGENT_EVENT, kind: "watch" }).catch(() => {});
    return {
      ok: true,
      changed: !!result.changed,
      first: !!result.first,
      error: result.state.lastError || null,
      note: result.note || null,
    };
  })();
  checking.set(id, job);
  try {
    return await job;
  } finally {
    checking.delete(id);
  }
}

// The watch list for the side panel, with the latest check state merged in.
export async function listWatches() {
  const [watches, states] = await Promise.all([loadWatches(), readStates()]);
  return watches.map((w) => {
    const s = states[w.id] && typeof states[w.id] === "object" ? states[w.id] : {};
    return {
      ...w,
      lastRunAt: Number.isFinite(s.lastRunAt) ? s.lastRunAt : null,
      lastChangedAt: Number.isFinite(s.lastChangedAt) ? s.lastChangedAt : null,
      lastError: typeof s.lastError === "string" && s.lastError ? s.lastError : null,
    };
  });
}

export async function addWatch({ url, intervalMinutes, label } = {}) {
  const clean = normalizeWatchUrl(url);
  if (!clean) return { ok: false, error: "That isn't an http(s) web address." };
  const minutes = normalizeInterval(intervalMinutes);
  if (minutes == null) return { ok: false, error: "Pick a check interval between 1 minute and 1 week." };
  const watches = await loadWatches();
  if (watches.length >= WATCH_MAX_WATCHES) {
    return { ok: false, error: `You can watch up to ${WATCH_MAX_WATCHES} pages. Remove one first.` };
  }
  if (watches.some((w) => w.url === clean)) return { ok: false, error: "That page is already watched." };
  const custom = typeof label === "string" ? label.trim().slice(0, 80) : "";
  const watch = {
    id: crypto.randomUUID(),
    url: clean,
    label: custom || watchLabel(clean),
    intervalMinutes: minutes,
    enabled: true,
    createdAt: Date.now(),
  };
  watches.push(watch);
  await saveWatches(watches);
  await reconcileWatchAlarms();
  // Take the baseline now, not on the first timer tick, so changes right after
  // adding are caught. This never posts a note: there is nothing to compare yet.
  runWatchById(watch.id, { force: true }).catch(() => {});
  return { ok: true, watch };
}

export async function removeWatch(id) {
  const watches = await loadWatches();
  const next = watches.filter((w) => w.id !== id);
  if (next.length === watches.length) return { ok: false, error: "not-found" };
  await saveWatches(next);
  await withStateLock(async () => {
    const states = await readStates();
    if (states[id]) {
      delete states[id];
      await chrome.storage.local.set({ [PAGE_WATCH_STATE_KEY]: states });
    }
    const notes = await readList(PAGE_WATCH_NOTES_KEY);
    const kept = notes.filter((n) => n && n.watchId !== id);
    if (kept.length !== notes.length) await chrome.storage.local.set({ [PAGE_WATCH_NOTES_KEY]: kept });
  });
  await reconcileWatchAlarms();
  return { ok: true };
}

export async function toggleWatch(id, enabled) {
  const watches = await loadWatches();
  const watch = watches.find((w) => w.id === id);
  if (!watch) return { ok: false, error: "not-found" };
  watch.enabled = !!enabled;
  await saveWatches(watches);
  await reconcileWatchAlarms();
  return { ok: true, watch };
}

// Hand every queued note to the panel once, so a note missed while the panel
// was closed shows the next time it opens and never shows twice.
export async function drainWatchNotes() {
  return withStateLock(async () => {
    const notes = await readList(PAGE_WATCH_NOTES_KEY);
    if (notes.length) await chrome.storage.local.set({ [PAGE_WATCH_NOTES_KEY]: [] });
    return notes.filter((n) => n && typeof n.text === "string" && n.text);
  });
}
