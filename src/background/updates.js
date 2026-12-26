// Trust5 Update Manager in the service worker.
//
// Checks the official release feed (or a local test feed saved in settings) on
// startup, every ten minutes and when the side panel opens. The panel shows an
// in-app notice and an Update button. A newer release also raises one desktop
// notification and the toolbar badge. Update downloads the release ZIP, checks its size, ZIP header and
// SHA-256, then hands the verified bytes to the panel to save in Downloads.
//
// Chrome does not let an extension replace its own installed files. The last
// step is therefore Chrome's: unpack the verified ZIP over the unpacked Trust5
// folder and press Reload on chrome://extensions. Chrome Web Store installs
// update themselves and need none of this.

import {
  MSG,
  UPDATE_SETTINGS_KEY,
  UPDATE_STATE_KEY,
  UPDATE_HISTORY_KEY,
} from "../common/constants.js";
import {
  UPDATE_ALARM,
  UPDATE_CHECK_MINUTES,
  UPDATE_HISTORY_MAX,
  UPDATE_MAX_BYTES,
  DEFAULT_UPDATE_CHANNEL,
  normalizeChannel,
  updateFeedUrl,
  normalizeReleases,
  selectUpdate,
  sha256Hex,
  isZip,
  bytesToBase64,
  isNewerVersion,
  updateNotification,
} from "../common/updates.js";

export { UPDATE_ALARM } from "../common/updates.js";

let checking = null;
let installing = null;
let writeQueue = Promise.resolve();

function withWriteLock(fn) {
  const run = writeQueue.then(fn);
  writeQueue = run.catch(() => {});
  return run;
}

async function readKey(key, fallback) {
  try {
    const raw = await chrome.storage.local.get(key);
    return raw[key] === undefined ? fallback : raw[key];
  } catch {
    return fallback;
  }
}

async function loadSettings() {
  const raw = await readKey(UPDATE_SETTINGS_KEY, {});
  return {
    channel: normalizeChannel(raw && raw.channel),
    feedUrl: raw && typeof raw.feedUrl === "string" ? raw.feedUrl : "",
    dismissedVersion: raw && typeof raw.dismissedVersion === "string" ? raw.dismissedVersion : "",
    notifiedVersion: raw && typeof raw.notifiedVersion === "string" ? raw.notifiedVersion : "",
  };
}

async function saveSettings(patch) {
  return withWriteLock(async () => {
    const next = { ...(await loadSettings()), ...patch };
    await chrome.storage.local.set({ [UPDATE_SETTINGS_KEY]: next });
    return next;
  });
}

async function loadState() {
  const raw = await readKey(UPDATE_STATE_KEY, null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw;
}

async function saveState(patch) {
  return withWriteLock(async () => {
    const next = { ...(await loadState()), ...patch };
    await chrome.storage.local.set({ [UPDATE_STATE_KEY]: next });
    return next;
  });
}

async function loadHistory() {
  const raw = await readKey(UPDATE_HISTORY_KEY, []);
  return Array.isArray(raw) ? raw.filter((e) => e && typeof e === "object") : [];
}

async function addHistory(entry) {
  return withWriteLock(async () => {
    const list = await loadHistory();
    list.unshift(entry);
    const next = list.slice(0, UPDATE_HISTORY_MAX);
    await chrome.storage.local.set({ [UPDATE_HISTORY_KEY]: next });
    return next;
  });
}

function currentVersion() {
  try {
    return chrome.runtime.getManifest().version;
  } catch {
    return "0.0.0";
  }
}

function friendlyFetchError(e) {
  const msg = String((e && e.message) || e || "");
  if (/abort/i.test(msg)) return "The update feed took too long to answer.";
  if (/Failed to fetch|NetworkError|ENOTFOUND|ECONNREFUSED/i.test(msg)) return "Could not reach the update feed. Check your connection and try again.";
  return msg || "Could not check for updates.";
}

// One desktop notification per new version. The popup fires even when the side
// panel is closed; the toolbar badge stays as well until the user acts.
async function notifyUpdateAvailable(release, current) {
  try {
    if (!chrome.notifications || !chrome.notifications.create) return;
    const n = updateNotification(release.version, current);
    await chrome.notifications.create(n.id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title: n.title,
      message: n.message,
      priority: 2,
    });
  } catch {
    /* a missing notification never blocks an update check */
  }
}

function publicRelease(r) {
  if (!r) return null;
  return {
    component: r.component,
    version: r.version,
    channel: r.channel,
    url: r.url,
    sha256: r.sha256,
    size: r.size,
    fileName: r.fileName,
    notes: r.notes,
    publishedAt: r.publishedAt,
  };
}

async function setBadge(state, settings) {
  try {
    const show =
      state.status === "ready" ||
      (state.status === "available" && state.available && settings.dismissedVersion !== state.available.version);
    await chrome.action.setBadgeBackgroundColor({ color: "#087c46" });
    await chrome.action.setBadgeText({ text: show ? (state.status === "ready" ? "✓" : "1") : "" });
  } catch {
    /* badge is a hint, never a reason to fail an update check */
  }
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url, {
      cache: "no-store",
      credentials: "omit",
      redirect: "follow",
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`The update feed answered HTTP ${res.status}.`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchArtifact(release) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    let u;
    try {
      u = new URL(release.url);
    } catch {
      throw new Error("The update link is not a valid address.");
    }
    if (!/^https?:$/.test(u.protocol)) throw new Error("The update link must use http or https.");
    const res = await fetch(u.toString(), {
      cache: "no-store",
      credentials: "omit",
      redirect: "follow",
      signal: controller.signal,
      headers: { Accept: "application/zip,application/octet-stream,*/*;q=0.5" },
    });
    if (!res.ok) throw new Error(`The update download answered HTTP ${res.status}.`);
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > UPDATE_MAX_BYTES) throw new Error("The update file is larger than Trust5 allows.");
    const buf = await res.arrayBuffer();
    if (buf.byteLength > UPDATE_MAX_BYTES) throw new Error("The update file is larger than Trust5 allows.");
    return new Uint8Array(buf);
  } catch (e) {
    if (e && e.name === "AbortError") throw new Error("The update download took too long.");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function listUpdateStatus() {
  const [settings, state, history] = await Promise.all([loadSettings(), loadState(), loadHistory()]);
  return {
    ok: true,
    currentVersion: currentVersion(),
    settings,
    state,
    history,
  };
}

export async function ensureUpdateAlarm() {
  try {
    const existing = await chrome.alarms.get(UPDATE_ALARM);
    if (!existing) chrome.alarms.create(UPDATE_ALARM, { delayInMinutes: 1, periodInMinutes: UPDATE_CHECK_MINUTES });
  } catch {
    /* alarms are a convenience; manual checks still work */
  }
}

async function emitUpdate() {
  try {
    await chrome.runtime.sendMessage({ type: MSG.AGENT_EVENT, kind: "update" });
  } catch {
    /* no panel open */
  }
}

export async function setUpdateChannel(channel) {
  const next = normalizeChannel(channel);
  const settings = await saveSettings({ channel: next });
  const state = await loadState();
  await setBadge(state, settings);
  return { ok: true, settings, state, currentVersion: currentVersion(), history: await loadHistory() };
}

export async function dismissUpdate(version) {
  const settings = await saveSettings({ dismissedVersion: String(version || "") });
  const state = await loadState();
  await setBadge(state, settings);
  return { ok: true, settings, state, currentVersion: currentVersion(), history: await loadHistory() };
}

export async function checkForUpdates({ manual = false } = {}) {
  if (checking) return checking;
  checking = (async () => {
    const [settings0] = await Promise.all([loadSettings()]);
    const version = currentVersion();
    const prev = await loadState();
    const feedUrl = updateFeedUrl(settings0);
    if (manual) {
      const state = await saveState({ ...prev, status: "checking", error: null, checkingSince: Date.now() });
      await emitUpdate();
    }
    try {
      const feed = await fetchJson(feedUrl);
      const releases = normalizeReleases(feed, { component: "extension", feedUrl });
      const update = selectUpdate({
        releases,
        currentVersion: version,
        channel: settings0.channel,
        component: "extension",
        feedUrl,
      });
      const found = publicRelease(update);
      // Tell the user once about each new version, even if they clicked Later
      // for an older release.
      if (found && found.version !== settings0.notifiedVersion) {
        await notifyUpdateAvailable(found, version);
        try {
          await saveSettings({ notifiedVersion: found.version });
        } catch {
          /* the notice already went out */
        }
      }
      const state = await saveState({
        currentVersion: version,
        channel: settings0.channel,
        checkedAt: Date.now(),
        status: found ? "available" : "up-to-date",
        available: found,
        ready: null,
        error: null,
        installError: null,
        checkingSince: null,
      });
      await setBadge(state, settings0);
      await emitUpdate();
      return { ok: true, currentVersion: version, settings: await loadSettings(), state, history: await loadHistory() };
    } catch (e) {
      const error = friendlyFetchError(e);
      const keep = prev && prev.available && prev.available.version ? prev.available : null;
      const state = await saveState({
        ...prev,
        currentVersion: version,
        channel: settings0.channel,
        checkedAt: Date.now(),
        status: keep ? "available" : "error",
        available: keep,
        error,
        checkingSince: null,
      });
      await emitUpdate();
      return { ok: false, error, currentVersion: version, settings: settings0, state, history: await loadHistory() };
    }
  })();
  try {
    return await checking;
  } finally {
    checking = null;
  }
}

// Download, check and return the verified bytes. Storage holds only metadata;
// the bytes travel straight back to the panel in this reply.
export async function installUpdate() {
  if (installing) return installing;
  installing = (async () => {
    const [settings, state] = await Promise.all([loadSettings(), loadState()]);
    const version = currentVersion();
    const rel = state && state.available;
    if (!rel || !rel.version || !rel.url || !rel.sha256) {
      return { ok: false, error: "No update is ready to download. Check for updates first.", state };
    }
    if (!isNewerVersion(rel.version, version)) {
      return { ok: false, error: "This update is not newer than the installed version.", state };
    }
    const downloading = await saveState({ ...state, status: "downloading", installError: null });
    await emitUpdate();
    try {
      const bytes = await fetchArtifact(rel);
      if (rel.size && bytes.length !== rel.size) {
        throw new Error(`The update file size did not match the release (${bytes.length} bytes instead of ${rel.size}). Nothing was saved.`);
      }
      if (!isZip(bytes)) throw new Error("The downloaded file is not a ZIP package. Nothing was saved.");
      const digest = await sha256Hex(bytes);
      if (digest !== rel.sha256) {
        throw new Error("The update file did not match its SHA-256 checksum. Nothing was saved.");
      }
      const history = await addHistory({
        version: rel.version,
        channel: rel.channel,
        at: Date.now(),
        outcome: "downloaded",
        fileName: rel.fileName,
        bytes: bytes.length,
        sha256: digest,
      });
      const ready = {
        ...publicRelease(rel),
        downloadedAt: Date.now(),
        sha256: digest,
      };
      const next = await saveState({
        ...downloading,
        status: "ready",
        ready,
        installError: null,
      });
      await setBadge(next, settings);
      await emitUpdate();
      return {
        ok: true,
        currentVersion: version,
        settings: await loadSettings(),
        state: next,
        history,
        bytesBase64: bytesToBase64(bytes),
        fileName: rel.fileName,
        release: publicRelease(rel),
      };
    } catch (e) {
      const error = friendlyFetchError(e);
      const next = await saveState({
        ...downloading,
        status: downloading.available ? "available" : "error",
        ready: null,
        error: null,
        installError: error,
      });
      await emitUpdate();
      return { ok: false, error, currentVersion: version, settings, state: next, history: await loadHistory() };
    }
  })();
  try {
    return await installing;
  } finally {
    installing = null;
  }
}
