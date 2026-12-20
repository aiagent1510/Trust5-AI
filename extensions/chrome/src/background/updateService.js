// Trust5 extension update service (service worker side).
//
// Flow:
//   1. Check the GitHub release feed (or the official release manifest asset)
//      on start, on the alarm and on request. Nothing is shown when there is
//      no newer version.
//   2. A Chrome Web Store install fires chrome.runtime.onUpdateAvailable. The
//      update is then downloaded by Chrome; the banner offers Restart, which
//      calls chrome.runtime.reload(). Chrome keeps the extension ID and its
//      storage, so conversations, memory, keys and settings stay in place.
//   3. Without a Web Store update, Update downloads the Chrome ZIP named by
//      the release manifest and verifies its size, ZIP header and SHA-256. If
//      the Windows Companion is paired, it starts the signed Companion update
//      (which also replaces the unpacked extension folder and rolls back on
//      failure). Otherwise the verified ZIP is saved to Downloads for an
//      unpacked install.
//
// Only application code is ever replaced. User data lives in Chrome storage
// (per extension ID) and in the Companion data folder outside InstallRoot.

import storageManager from "../services/storage/storageManager";
import { StorageCategoryEnum as C } from "../services/storage/enums";
import utils from "../services/updates/extensionUpdateUtils.cjs";

const STATE_KEY = "trust5.extensionUpdate.v1";
const HISTORY_KEY = "trust5.extensionUpdateHistory.v1";
const SETTINGS_KEY = "trust5.extensionUpdateSettings.v1";
const ALARM = "trust5-extension-update-check";
const FETCH_TIMEOUT_MS = 20000;
const DOWNLOAD_TIMEOUT_MS = 90000;
const COMPANION_POLL_MS = 2000;
const COMPANION_POLL_TRIES = 45;
const DEFAULT_COMPANION_URL = "http://127.0.0.1:43127";

let checking = null;
let installing = null;
let started = false;

function storageGet(keys) {
    return new Promise((resolve) => {
        try {
            chrome.storage.local.get(keys, (result) => resolve(result || {}));
        } catch (_) {
            resolve({});
        }
    });
}

function storageSet(values) {
    return new Promise((resolve) => {
        try {
            chrome.storage.local.set(values, () => resolve());
        } catch (_) {
            resolve();
        }
    });
}

async function readKey(key, fallback) {
    const raw = await storageGet([key]);
    return raw[key] === undefined ? fallback : raw[key];
}

async function loadSettings() {
    const raw = await readKey(SETTINGS_KEY, {});
    return {
        channel: utils.normalizeChannel(raw && raw.channel),
        dismissedVersion: raw && typeof raw.dismissedVersion === "string" ? raw.dismissedVersion : "",
    };
}

async function saveSettings(patch) {
    const next = { ...(await loadSettings()), ...patch };
    await storageSet({ [SETTINGS_KEY]: next });
    return next;
}

async function loadState() {
    const raw = await readKey(STATE_KEY, null);
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : { status: "idle" };
}

async function saveState(patch) {
    const next = { ...(await loadState()), ...patch, updatedAt: Date.now() };
    await storageSet({ [STATE_KEY]: next });
    await refreshBadge(next);
    return next;
}

async function loadHistory() {
    const raw = await readKey(HISTORY_KEY, []);
    return Array.isArray(raw) ? raw : [];
}

async function addHistory(entry) {
    const history = utils.appendHistory(await loadHistory(), entry);
    await storageSet({ [HISTORY_KEY]: history });
    return history;
}

function currentVersion() {
    try {
        return chrome.runtime.getManifest().version;
    } catch (_) {
        return "0.0.0";
    }
}

async function refreshBadge(state) {
    try {
        if (!chrome.action || !chrome.action.setBadgeText) return;
        const show = state.status === "available" || state.status === "ready";
        const dismissed = show && state.status === "available" && state.dismissedVersion && state.available && state.available.version === state.dismissedVersion;
        await chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
        await chrome.action.setBadgeText({ text: show && !dismissed ? "1" : "" });
    } catch (_) {
        /* badge is only a hint */
    }
}

function friendlyError(error) {
    const text = String((error && error.message) || error || "");
    if (/abort/i.test(text)) return "The request took too long.";
    if (/Failed to fetch|NetworkError|ENOTFOUND|ECONNREFUSED/i.test(text)) return "Could not reach the update feed. Check your connection.";
    if (/rate limit|HTTP 403/i.test(text)) return "GitHub rate limit reached. Trust5 will try again later.";
    return text || "Update check failed.";
}

async function fetchWithTimeout(url, { timeoutMs = FETCH_TIMEOUT_MS, maxBytes = utils.MAX_DOWNLOAD_BYTES, asJson = false } = {}) {
    if (!utils.isHttpsUrl(url)) throw new Error("The update address must be HTTPS.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, { cache: "no-store", credentials: "omit", redirect: "follow", signal: controller.signal, headers: { Accept: asJson ? "application/json" : "application/zip,application/octet-stream,*/*;q=0.5" } });
        if (!response.ok) throw new Error("The update feed answered HTTP " + response.status + ".");
        if (asJson) return await response.json();
        const declared = Number(response.headers.get("content-length"));
        if (Number.isFinite(declared) && declared > maxBytes) throw new Error("The update package is larger than Trust5 allows.");
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > maxBytes) throw new Error("The update package is larger than Trust5 allows.");
        return new Uint8Array(buffer);
    } finally {
        clearTimeout(timer);
    }
}

async function companionContext() {
    try {
        const [baseUrl, primary, legacy] = await Promise.all([
            storageManager.getValue(C.Preferences, "companionBaseUrl"),
            storageManager.getValue(C.ApiKeys, "companion_token"),
            storageManager.getValue(C.ApiKeys, "companion"),
        ]);
        const token = String(primary || legacy || "").trim();
        if (token.length < 32) return null;
        return { baseUrl: String(baseUrl || DEFAULT_COMPANION_URL).replace(/\/$/, ""), token };
    } catch (_) {
        return null;
    }
}

async function companionRequest(context, route, method = "GET") {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
        const response = await fetch(context.baseUrl + route, {
            method,
            cache: "no-store",
            headers: { Authorization: "Bearer " + context.token, Accept: "application/json" },
            signal: controller.signal,
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || "Companion returned HTTP " + response.status + ".");
        return body;
    } finally {
        clearTimeout(timer);
    }
}

// Download the manifest named by the chosen release, or null when the release
// has none (the release-asset fallback is used then).
async function fetchManifestFor(release) {
    const asset = utils.findManifestAsset(release);
    if (!asset) return null;
    const raw = await fetchWithTimeout(asset.browser_download_url, { asJson: true });
    return utils.validateReleaseManifest(raw);
}

export async function getExtensionUpdateStatus() {
    const [state, settings, history] = await Promise.all([loadState(), loadSettings(), loadHistory()]);
    return { ok: true, currentVersion: currentVersion(), state, settings, history, companionPaired: !!(await companionContext()) };
}

export async function checkExtensionUpdate({ manual = false } = {}) {
    if (checking) return checking;
    checking = (async () => {
        const settings = await loadSettings();
        const version = currentVersion();
        const previous = await loadState();
        if (previous.status === "ready" && previous.readyVersion && !utils.isNewerVersion(previous.readyVersion, version) && previous.readyVersion === version) {
            // Already restarted into the new version.
            const complete = await saveState({ status: "complete", available: null, error: null, failures: 0 });
            return { ok: true, currentVersion: version, state: complete, settings, history: await loadHistory() };
        }
        if (manual) await saveState({ status: "checking", error: null });
        try {
            const releases = await fetchWithTimeout(utils.RELEASES_URL, { asJson: true });
            const chosen = utils.chooseRelease(releases, { channel: settings.channel });
            if (!chosen) {
                const state = await saveState({ status: "up-to-date", available: null, error: null, failures: 0, lastCheckedAt: Date.now(), currentVersion: version, channel: settings.channel, dismissedVersion: settings.dismissedVersion });
                return { ok: true, currentVersion: version, state, settings, history: await loadHistory() };
            }
            let manifest = null;
            try {
                manifest = await fetchManifestFor(chosen);
            } catch (_) {
                manifest = null;
            }
            const update = utils.selectExtensionUpdate({ releases: [chosen], manifest, currentVersion: version, channel: settings.channel });
            if (!update) {
                const state = await saveState({ status: "up-to-date", available: null, error: null, failures: 0, lastCheckedAt: Date.now(), currentVersion: version, channel: settings.channel, dismissedVersion: settings.dismissedVersion });
                return { ok: true, currentVersion: version, state, settings, history: await loadHistory() };
            }
            const history0 = await loadHistory();
            const last = history0[0];
            let history = history0;
            if (!last || last.version !== update.version || last.outcome !== "available") {
                history = await addHistory({ version: update.version, channel: update.channel, component: "extension", outcome: "available", message: update.notes.slice(0, 200) });
            }
            const keepReady = previous.status === "ready" ? previous : {};
            const state = await saveState({
                ...keepReady,
                status: previous.status === "ready" ? "ready" : "available",
                available: update,
                error: null,
                failures: 0,
                lastCheckedAt: Date.now(),
                currentVersion: version,
                channel: settings.channel,
                dismissedVersion: settings.dismissedVersion,
            });
            return { ok: true, currentVersion: version, state, settings, history };
        } catch (error) {
            const failures = (Number(previous.failures) || 0) + 1;
            const message = friendlyError(error);
            const keepAvailable = previous.available || null;
            const status = keepAvailable ? previous.status === "ready" ? "ready" : "available" : manual ? "failed" : previous.status || "idle";
            const state = await saveState({ ...previous, status, error: message, failures, lastCheckedAt: Date.now() });
            if (manual) await addHistory({ version: keepAvailable ? keepAvailable.version : "", channel: settings.channel, component: "extension", outcome: "check-failed", message });
            return { ok: false, error: message, currentVersion: version, state, settings, history: await loadHistory() };
        }
    })();
    try {
        return await checking;
    } finally {
        checking = null;
    }
}

async function pollCompanionStatus(context, state) {
    for (let attempt = 0; attempt < COMPANION_POLL_TRIES; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, COMPANION_POLL_MS));
        try {
            const result = await companionRequest(context, "/v1/updates/status");
            const status = result.status || {};
            const label = String(status.state || "");
            if (["downloading", "verifying", "installing", "rolling-back", "complete", "failed"].includes(label)) {
                const mapped = label === "complete" ? "complete" : label === "failed" || label === "rolling-back" ? "failed" : "installing";
                await saveState({ ...state, status: mapped, message: String(status.message || ""), error: mapped === "failed" ? String(status.message || "The Companion update failed and was rolled back.") : null });
                if (mapped === "complete" || mapped === "failed") return { mapped, status };
            }
        } catch (_) {
            // The Companion is restarting; its health endpoint is briefly down.
            await saveState({ ...state, status: "restarting", message: "Trust5 Companion is restarting. Waiting for it to reconnect." });
        }
    }
    return { mapped: "installing", status: { message: "The update is still running. Check again in a moment." } };
}

export async function installExtensionUpdate() {
    if (installing) return installing;
    installing = (async () => {
        const [state, settings] = await Promise.all([loadState(), loadSettings()]);
        if (state.status === "ready") {
            return { ok: true, restartRequired: true, state, currentVersion: currentVersion() };
        }
        const update = state.available;
        if (!update || !update.chrome || !update.chrome.url || !update.chrome.sha256) {
            return { ok: false, error: "No update is ready. Check for updates first.", state };
        }
        if (update.requiresManual) {
            return { ok: false, error: "This release needs a one-time manual install from the GitHub release page.", state };
        }
        await saveState({ ...state, status: "downloading", error: null, message: "" });
        try {
            const bytes = await fetchWithTimeout(update.chrome.url, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
            await saveState({ ...state, status: "verifying", error: null });
            const verified = await utils.verifyDownloadedPackage(bytes, { sha256: update.chrome.sha256, size: update.chrome.size || 0 });
            const context = await companionContext();
            let next;
            if (context) {
                await saveState({ ...state, status: "installing", error: null, message: "Starting the signed Trust5 update through Windows Companion." });
                await companionRequest(context, "/v1/updates/install?channel=" + encodeURIComponent(update.channel || settings.channel), "POST");
                const result = await pollCompanionStatus(context, state);
                if (result.mapped === "complete") {
                    await addHistory({ version: update.version, channel: update.channel, component: "companion", outcome: "installed", message: "Signed update installed; Companion health check passed." });
                    next = await saveState({ ...state, status: "complete", available: null, error: null, message: "Trust5 updated to " + update.version + ". Companion restarted and reconnected. Reload the unpacked extension if Chrome has not reloaded it." });
                    return { ok: true, state: next, currentVersion: currentVersion() };
                }
                const failure = String(result.status.message || "The Companion update failed and was rolled back.");
                await addHistory({ version: update.version, channel: update.channel, component: "companion", outcome: "failed", message: failure });
                next = await saveState({ ...state, status: "failed", error: failure });
                return { ok: false, error: failure, state: next };
            }
            if (chrome.downloads && chrome.downloads.download) {
                const fileName = "Trust5-Update/" + utils.updateFileName(update);
                await new Promise((resolve, reject) => {
                    chrome.downloads.download({ url: update.chrome.url, filename: fileName, saveAs: false }, (id) => {
                        if (chrome.runtime.lastError || id === undefined) reject(new Error((chrome.runtime.lastError && chrome.runtime.lastError.message) || "Could not save the update package."));
                        else resolve(id);
                    });
                });
            }
            await addHistory({ version: update.version, channel: update.channel, component: "extension", outcome: "downloaded", message: "Verified SHA-256 " + verified.sha256.slice(0, 12) + "… saved to Downloads." });
            next = await saveState({
                ...state,
                status: "downloaded",
                error: null,
                message: "Update " + update.version + " verified and saved. Unpack it over the Trust5 extension folder and press Reload in chrome://extensions. Your keys, chats and settings stay in place.",
                ready: { version: update.version, sha256: verified.sha256, bytes: verified.bytes },
            });
            return { ok: true, state: next, currentVersion: currentVersion() };
        } catch (error) {
            const message = friendlyError(error);
            await addHistory({ version: update.version, channel: update.channel, component: "extension", outcome: "failed", message });
            const next = await saveState({ ...state, status: "failed", error: message });
            return { ok: false, error: message, state: next };
        }
    })();
    try {
        return await installing;
    } finally {
        installing = null;
    }
}

export async function restartExtension() {
    await saveState({ status: "restarting", message: "Restarting Trust5." });
    await addHistory({ version: (await loadState()).readyVersion || currentVersion(), channel: (await loadSettings()).channel, component: "extension", outcome: "restart", message: "chrome.runtime.reload() requested." });
    setTimeout(() => {
        try {
            chrome.runtime.reload();
        } catch (_) {
            /* reload is best effort */
        }
    }, 250);
    return { ok: true };
}

export async function setExtensionUpdateChannel(channel) {
    const settings = await saveSettings({ channel: utils.normalizeChannel(channel) });
    await saveState({ status: "idle", available: null, error: null });
    const result = await checkExtensionUpdate({ manual: true });
    return { ...result, settings };
}

export async function dismissExtensionUpdate(version) {
    const settings = await saveSettings({ dismissedVersion: String(version || "") });
    const state = await saveState({ dismissedVersion: settings.dismissedVersion });
    return { ok: true, settings, state, currentVersion: currentVersion(), history: await loadHistory() };
}

async function markChromeUpdateReady(details) {
    const version = String((details && details.version) || "").trim();
    if (!version) return;
    const settings = await loadSettings();
    await addHistory({ version, channel: settings.channel, component: "extension", outcome: "ready", message: "Chrome downloaded the Web Store update. Restart to finish." });
    await saveState({
        status: "ready",
        readyVersion: version,
        source: "chrome-web-store",
        available: (await loadState()).available || null,
        error: null,
        message: "Chrome downloaded Trust5 " + version + ". Restart Trust5 to finish. Your data stays in place.",
        failures: 0,
        lastCheckedAt: Date.now(),
        channel: settings.channel,
    });
}

async function runScheduledCheck() {
    const [state, settings] = await Promise.all([loadState(), loadSettings()]);
    // After chrome.runtime.reload() the worker starts on the new version while
    // the previous state still says "ready": mark the update complete once.
    if (state.status === "ready" && state.readyVersion && state.readyVersion === currentVersion()) {
        await addHistory({ version: state.readyVersion, channel: settings.channel, component: "extension", outcome: "installed", message: "Trust5 restarted on the new version." });
        await saveState({ status: "complete", available: null, readyVersion: null, error: null, message: "Trust5 is now running version " + state.readyVersion + ". Your data was preserved." });
        return;
    }
    if (state.status === "ready") return;
    if (["downloading", "verifying", "installing", "restarting"].includes(state.status)) return;
    if (!utils.shouldCheck({ lastCheckedAt: state.lastCheckedAt || 0, failures: state.failures || 0, now: Date.now() })) return;
    await checkExtensionUpdate({ manual: false });
}

function handleMessage(message, sendResponse) {
    const type = message && message.type;
    const run = async () => {
        switch (type) {
            case "EXT_UPDATE_GET":
                return getExtensionUpdateStatus();
            case "EXT_UPDATE_CHECK":
                return { ...(await checkExtensionUpdate({ manual: true })), ...(await getExtensionUpdateStatus()) };
            case "EXT_UPDATE_INSTALL":
                return { ...(await installExtensionUpdate()), ...(await getExtensionUpdateStatus()) };
            case "EXT_UPDATE_RESTART":
                return restartExtension();
            case "EXT_UPDATE_CHANNEL":
                return { ...(await setExtensionUpdateChannel(message.channel)), ...(await getExtensionUpdateStatus()) };
            case "EXT_UPDATE_DISMISS":
                return dismissExtensionUpdate(message.version);
            default:
                return null;
        }
    };
    run()
        .then((result) => {
            if (result !== null) sendResponse(result);
        })
        .catch((error) => sendResponse({ ok: false, error: String((error && error.message) || error) }));
    return true;
}

export function setupExtensionUpdater() {
    if (started) return;
    started = true;

    // Chrome Web Store installs: Chrome has downloaded the new version and is
    // waiting for Trust5 to reload. Never reload by itself: the user taps the
    // Update & Restart button in the banner.
    if (chrome.runtime.onUpdateAvailable) {
        chrome.runtime.onUpdateAvailable.addListener((details) => {
            markChromeUpdateReady(details).catch(() => {});
        });
    }

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        const type = message && message.type;
        if (typeof type === "string" && type.startsWith("EXT_UPDATE_")) return handleMessage(message, sendResponse);
        return false;
    });

    try {
        chrome.alarms.create(ALARM, { periodInMinutes: utils.CHECK_MINUTES });
        chrome.alarms.onAlarm.addListener((alarm) => {
            if (alarm && alarm.name === ALARM) runScheduledCheck().catch(() => {});
        });
    } catch (_) {
        /* alarms keep the background check regular; manual checks still work */
    }
    if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(() => runScheduledCheck().catch(() => {}));
    runScheduledCheck().catch(() => {});
}

// Exported for tests and for the Options page compatibility path.
export const updateServiceInternals = { addHistory, loadState, saveState, markChromeUpdateReady };
