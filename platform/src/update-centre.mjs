// Trust5 Update Centre. Uses the signed release manifest for every component.
// Chrome extension updates are owned by the Chrome Web Store: Trust5 reports
// the state and opens the store page, and never replaces Chrome files.

import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { allAvailableUpdates, verifyManifest, verifyReleaseArtifact, COMPONENTS } from "./release-manifest.mjs";
import { extractZipFile } from "../../service/updater/zip.mjs";
import { normalizeChannel } from "../../service/updater/core.mjs";

export const CHROME_WEB_STORE_URL = "https://chromewebstore.google.com/";
export const MAX_UPDATE_BYTES = 250 * 1024 * 1024;
const UPDATABLE = new Set(["desktop", "companion", "cli", "llama", "backend", "models"]);

function isLoopback(url) {
  try {
    const h = new URL(url).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
  } catch { return false; }
}

function safeUrl(url) {
  let u;
  try { u = new URL(String(url || "")); } catch { throw new Error("The update download URL is not valid."); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopback(u))) {
    throw new Error("Update downloads must use https (http is allowed only for localhost).");
  }
  return u.toString();
}

function readJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, path);
}

function inside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Default file-swap adapter with backup and rollback. User data is never touched. */
export function createFileAdapter({ component, targetDir, dataDir, appDir, stop = async () => {}, start = async () => {}, healthCheck = async () => true } = {}) {
  if (!targetDir) throw new Error(`The ${component} update needs a target folder.`);
  if (dataDir && (inside(targetDir, dataDir) || inside(dataDir, targetDir))) {
    throw new Error(`The ${component} target folder must not overlap Trust5 user data.`);
  }
  const backups = join(dataDir || targetDir, "update-backups");
  let lastBackup = "";
  let lastTarget = "";
  return {
    targetDir,
    async install(zipPath, { version = "" } = {}) {
      const stage = join(backups, `.stage-${component}-${Date.now()}`);
      rmSync(stage, { recursive: true, force: true });
      mkdirSync(stage, { recursive: true });
      extractZipFile(zipPath, stage, { maxEntries: 4000, maxBytes: MAX_UPDATE_BYTES * 4 });
      const backup = join(backups, `${component}-${version || Date.now()}`);
      rmSync(backup, { recursive: true, force: true });
      mkdirSync(backup, { recursive: true });
      const existed = existsSync(targetDir);
      if (existed) {
        cpSync(targetDir, backup, { recursive: true });
        lastBackup = backup;
      } else {
        lastBackup = "";
      }
      lastTarget = targetDir;
      // Replace the old app files completely, so removed files do not linger.
      rmSync(targetDir, { recursive: true, force: true });
      mkdirSync(targetDir, { recursive: true });
      cpSync(stage, targetDir, { recursive: true });
      rmSync(stage, { recursive: true, force: true });
      return { ok: true, targetDir };
    },
    async rollback() {
      if (!lastTarget) return { ok: false, reason: "No update to roll back." };
      if (lastBackup && existsSync(lastBackup)) {
        rmSync(lastTarget, { recursive: true, force: true });
        mkdirSync(lastTarget, { recursive: true });
        cpSync(lastBackup, lastTarget, { recursive: true });
        return { ok: true, restored: lastBackup };
      }
      return { ok: false, reason: "No backup was made for this update." };
    },
    async stop() { return stop(); },
    async start() { return start(); },
    async healthCheck() { return healthCheck(); },
  };
}

/**
 * createUpdateCentre({ dataDir, installed: {component: version}, manifestUrl,
 *   publicKey, fetchImpl, channel, adapters })
 */
export function createUpdateCentre({
  dataDir,
  installed = {},
  manifestUrl = "",
  publicKey = "",
  fetchImpl = globalThis.fetch,
  channel = "",
  adapters = {},
  extensionInfo = null,
  now = () => new Date().toISOString(),
} = {}) {
  if (!dataDir) throw new Error("Update centre needs a data directory.");
  const statePath = join(dataDir, "update-centre.json");
  const saved = readJson(statePath, {});
  const state = {
    channel: normalizeChannel(channel || saved.channel || "stable"),
    lastCheckedAt: saved.lastCheckedAt || null,
    manifest: saved.manifest || null,
    error: saved.error || null,
    history: Array.isArray(saved.history) ? saved.history : [],
    installed: { ...installed, ...(saved.installed || {}) },
    progress: null,
  };
  const save = () => writeJson(statePath, state);
  const versions = () => ({ ...state.installed });

  function chromeStatus() {
    const info = typeof extensionInfo === "function" ? extensionInfo() : extensionInfo || {};
    return {
      component: "chrome-extension",
      manageable: false,
      installedVersion: info.version || "",
      state: info.pendingUpdate ? "chrome-waiting-to-update" : info.installed ? "web-store-installed" : "not-detected",
      message: info.pendingUpdate
        ? "Chrome is waiting to update Trust5. Close and reopen Chrome, then check chrome://extensions."
        : info.installed
          ? "Chrome Web Store owns Trust5 extension updates."
          : "Trust5 extension is not detected. Open the Chrome Web Store page to install it.",
      webStoreUrl: info.webStoreUrl || CHROME_WEB_STORE_URL,
    };
  }

  const api = {
    statePath,
    channel() { return state.channel; },
    setChannel(value) {
      state.channel = normalizeChannel(value === "dev" ? "beta" : value);
      save();
      return state.channel;
    },
    manifest() { return state.manifest; },
    async check({ manifest: provided = null } = {}) {
      try {
        let manifest = provided;
        if (!manifest) {
          if (!manifestUrl) throw new Error("No release manifest URL is configured.");
          const url = safeUrl(manifestUrl);
          const res = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": "Trust5-Desktop" }, signal: AbortSignal.timeout(15000) });
          if (!res.ok) throw new Error(`The update check failed with HTTP ${res.status}.`);
          manifest = await res.json();
        }
        const verified = verifyManifest(manifest, publicKey);
        if (!verified.ok) throw new Error(`The update manifest was refused: ${verified.error}`);
        state.manifest = manifest;
        state.lastCheckedAt = now();
        state.error = null;
        save();
        return { ok: true, status: api.status() };
      } catch (e) {
        state.error = String(e.message || e);
        save();
        return { ok: false, error: state.error, status: api.status() };
      }
    },
    status() {
      const installedNow = versions();
      const manifest = state.manifest;
      const updates = manifest ? allAvailableUpdates({ manifest, installed: installedNow, channel: state.channel }) : [];
      const byComponent = new Map(updates.map((u) => [u.component, u]));
      const components = COMPONENTS.map((component) => {
        if (component === "chrome-extension") return chromeStatus();
        const u = byComponent.get(component);
        return {
          component,
          installedVersion: installedNow[component] || "",
          availableVersion: u ? u.version : null,
          hasUpdate: !!u,
          manageable: UPDATABLE.has(component),
          releaseNotes: u ? u.releaseNotes : "",
          size: u ? u.size : 0,
          sha256: u ? u.sha256 : "",
          publishedAt: u ? u.publishedAt : null,
          channel: u ? u.channel : null,
          status: !installedNow[component] ? "not-installed" : u ? "update-available" : "up-to-date",
        };
      });
      return {
        ok: true,
        channel: state.channel,
        lastCheckedAt: state.lastCheckedAt,
        error: state.error,
        manifestLoaded: !!manifest,
        manifestChannel: manifest?.channel || null,
        components,
        updates: updates.filter((u) => UPDATABLE.has(u.component)),
        chrome: chromeStatus(),
        progress: state.progress,
        history: state.history.slice(0, 20),
      };
    },
    async applyComponent(update, adapter, { publicKey: key = publicKey, onProgress = () => {} } = {}) {
      if (!update || !update.component) throw new Error("No update to apply.");
      if (!UPDATABLE.has(update.component)) throw new Error("Trust5 does not update this component. Chrome Web Store manages the Chrome extension.");
      const entry = (state.manifest?.releases || []).find((r) => r.component === update.component && r.version === update.version);
      if (!entry) throw new Error("The update is not part of the verified manifest.");
      const url = safeUrl(entry.url);
      state.progress = { component: update.component, version: update.version, phase: "downloading", percent: 0, startedAt: now() };
      save();
      let stageDir = join(dataDir, "update-staging");
      mkdirSync(stageDir, { recursive: true });
      const zipPath = join(stageDir, `${update.component}-${update.version}.zip`);
      let bytes;
      if (!/^https:/i.test(url) || isLoopback(url)) {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(60000) });
        if (!res.ok) throw new Error(`The update download failed with HTTP ${res.status}.`);
        bytes = Buffer.from(await res.arrayBuffer());
      } else {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(120000) });
        if (!res.ok) throw new Error(`The update download failed with HTTP ${res.status}.`);
        const len = Number(res.headers?.get?.("content-length") || 0);
        if (len > MAX_UPDATE_BYTES) throw new Error("The update package is larger than the allowed size.");
        bytes = Buffer.from(await res.arrayBuffer());
      }
      if (bytes.length > MAX_UPDATE_BYTES) throw new Error("The update package is larger than the allowed size.");
      if (entry.size && bytes.length !== Number(entry.size)) throw new Error("The update package size does not match the manifest.");
      onProgress({ phase: "verifying", percent: 40 });
      state.progress = { ...state.progress, phase: "verifying", percent: 40 };
      save();
      const check = verifyReleaseArtifact(entry, bytes, key);
      if (!check.ok) {
        state.progress = { ...state.progress, phase: "failed", error: check.error };
        state.error = check.error;
        save();
        throw new Error(check.error);
      }
      writeFileSync(zipPath, bytes);
      onProgress({ phase: "staging", percent: 65 });
      state.progress = { ...state.progress, phase: "staging", percent: 65 };
      save();
      if (!adapter) {
        const message = `No update adapter is configured for ${update.component}.`;
        state.progress = { ...state.progress, phase: "failed", error: message };
        state.error = message;
        save();
        throw new Error(message);
      }
      let stopped = false;
      let applied = false;
      try {
        await adapter.stop();
        stopped = true;
        await adapter.install(zipPath, { version: update.version });
        applied = true;
        onProgress({ phase: "starting", percent: 85 });
        state.progress = { ...state.progress, phase: "starting", percent: 85 };
        save();
        await adapter.start();
        const healthy = await adapter.healthCheck();
        if (!healthy) throw new Error(`${update.component} did not pass its health check after the update.`);
        state.installed = { ...state.installed, [update.component]: update.version };
        const entryHistory = { at: now(), component: update.component, from: update.installedVersion || "", to: update.version, result: "updated" };
        state.history.unshift(entryHistory);
        state.history = state.history.slice(0, 50);
        state.progress = { component: update.component, version: update.version, phase: "done", percent: 100, finishedAt: now() };
        state.error = null;
        save();
        return { ok: true, component: update.component, version: update.version, rolledBack: false };
      } catch (e) {
        const reason = String(e.message || e);
        let rolledBack = false;
        let rollbackError = "";
        try {
          if (stopped) await adapter.stop();
          if (applied) await adapter.rollback();
          await adapter.start();
          const healthy = await adapter.healthCheck();
          if (!healthy) throw new Error("health check failed after rollback");
          rolledBack = applied;
        } catch (re) {
          rollbackError = String(re.message || re);
        }
        const entryHistory = { at: now(), component: update.component, from: update.installedVersion || "", to: update.version, result: rolledBack ? "rolled-back" : "failed", error: reason, rollbackError };
        state.history.unshift(entryHistory);
        state.history = state.history.slice(0, 50);
        state.progress = { component: update.component, version: update.version, phase: "failed", error: reason, rolledBack, finishedAt: now() };
        state.error = reason;
        save();
        return { ok: false, component: update.component, version: update.version, error: reason, rolledBack, rollbackError };
      }
    },
    async updateAll({ onProgress = () => {} } = {}) {
      if (state.progress && !["done", "failed"].includes(state.progress.phase)) {
        return { ok: false, error: "Another update is already running." };
      }
      state.progress = { phase: "checking", percent: 0, startedAt: now() };
      save();
      const checked = await api.check();
      if (!checked.ok) return { ok: false, error: state.error, status: checked.status };
      const list = checked.status.updates;
      const results = [];
      for (const update of list) {
        try {
          const r = await api.applyComponent(update, adapters[update.component], { onProgress });
          results.push(r);
        } catch (e) {
          results.push({ ok: false, component: update.component, version: update.version, error: String(e.message || e) });
        }
      }
      const chrome = chromeStatus();
      state.progress = null;
      save();
      return {
        ok: results.every((r) => r.ok),
        updated: results.filter((r) => r.ok).map((r) => r.component),
        failed: results.filter((r) => !r.ok),
        results,
        chrome: { ...chrome, action: "open-store", message: chrome.message },
        status: api.status(),
      };
    },
    // Verify a downloaded artifact against the current manifest without installing it.
    verifyArtifact(component, version, bytes) {
      const entry = (state.manifest?.releases || []).find((r) => r.component === component && r.version === version);
      if (!entry) return { ok: false, error: "That release is not in the verified manifest." };
      return verifyReleaseArtifact(entry, bytes, publicKey);
    },
    sha256(bytes) { return createHash("sha256").update(bytes).digest("hex"); },
  };
  return api;
}
