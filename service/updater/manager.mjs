// Trust5 Update Manager for desktop components and an unpacked Chrome extension.
//
// Each component updates on its own. A desktop component is stopped, its files
// are swapped for the verified new release, it is started again, and its health
// check must pass. If the check fails, the previous files are restored and the
// old component is started. An extension component is staged only: Chrome must
// reload it from chrome://extensions (an extension folder cannot reload itself
// from outside).
//
// User data lives in dataDir, outside every component folder. The constructor
// refuses overlapping folders, and an update only ever replaces the component
// folder. Backups, state and history stay in dataDir/updater.

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  UPDATE_MAX_BYTES,
  UpdateError,
  assertSafeFeedUrl,
  assertSafeArtifactUrl,
  normalizeChannel,
  isNewerVersion,
  parseVersion,
  hashMatches,
  verifyArtifactSignature,
  selectUpdate,
  sha256Hex,
} from "./core.mjs";
import { extractZipFile } from "./zip.mjs";

const HISTORY_MAX = 50;
const BACKUPS_KEEP = 3;

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, path);
}

function isSameOrInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, timeoutMs, everyMs = 100) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(everyMs);
  }
  return false;
}

function readPid(pidFile) {
  try {
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

function clearPid(pidFile) {
  try {
    rmSync(pidFile, { force: true });
  } catch {
    /* best effort */
  }
}

async function stopProcess(comp) {
  const pid = readPid(comp.pidFile);
  if (!pid || !processAlive(pid)) {
    clearPid(comp.pidFile);
    return;
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch (e) {
    if (e && e.code === "ESRCH") {
      clearPid(comp.pidFile);
      return;
    }
    throw new UpdateError("stop_failed", `Could not stop ${comp.name}: ${e.message || e}`);
  }
  if (await waitFor(() => !processAlive(pid), comp.stopTimeoutMs || 5000)) {
    clearPid(comp.pidFile);
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* it may have just exited */
  }
  if (!(await waitFor(() => !processAlive(pid), 2000))) {
    throw new UpdateError("stop_failed", `${comp.name} did not stop, so its files were left alone.`);
  }
  clearPid(comp.pidFile);
}

async function startProcess(comp) {
  const oldPid = readPid(comp.pidFile);
  if (oldPid && processAlive(oldPid)) throw new UpdateError("already_running", `${comp.name} is already running.`);
  clearPid(comp.pidFile);
  if (!comp.command) throw new UpdateError("bad_config", `${comp.name} has no start command.`);
  mkdirSync(dirname(comp.pidFile), { recursive: true });
  mkdirSync(comp.dir, { recursive: true });
  let spawnError = null;
  const child = spawn(comp.command, comp.args || [], {
    cwd: comp.cwd || comp.dir,
    env: { ...process.env, ...(comp.env || {}) },
    detached: process.platform !== "win32",
    stdio: "ignore",
    windowsHide: true,
  });
  child.once("error", (e) => {
    spawnError = e;
  });
  child.unref();
  await sleep(150);
  if (spawnError || !child.pid) {
    throw new UpdateError("start_failed", `Could not start ${comp.name}: ${spawnError ? spawnError.message : "no process"}`);
  }
  writeFileSync(comp.pidFile, String(child.pid));
  return child.pid;
}

async function verifyProcess(comp) {
  const timeoutMs = comp.healthTimeoutMs || 20000;
  if (comp.healthUrl) {
    const end = Date.now() + timeoutMs;
    let last = "";
    while (Date.now() < end) {
      const pid = readPid(comp.pidFile);
      if (pid && !processAlive(pid)) {
        throw new UpdateError("verify_failed", `${comp.name} exited before its health check passed.`);
      }
      try {
        const res = await fetch(comp.healthUrl, { signal: AbortSignal.timeout(1500), cache: "no-store" });
        if (res.ok) return { ok: true };
        last = `HTTP ${res.status}`;
      } catch (e) {
        last = e && e.message ? e.message : String(e);
      }
      await sleep(250);
    }
    throw new UpdateError("verify_failed", `${comp.name} did not pass its health check: ${last}`);
  }
  await sleep(comp.startupGraceMs || 500);
  const pid = readPid(comp.pidFile);
  if (!pid || !processAlive(pid)) throw new UpdateError("verify_failed", `${comp.name} is not running after start.`);
  return { ok: true };
}

function fileExists(path) {
  try {
    return existsSync(path);
  } catch {
    return false;
  }
}

export class UpdateManager {
  constructor({
    dataDir,
    feedUrl = "",
    channel = "",
    publicKey = "",
    components = {},
    controls = {},
    fetchImpl = globalThis.fetch,
    log = () => {},
  } = {}) {
    if (!dataDir) throw new UpdateError("bad_config", "UpdateManager needs a dataDir.");
    this.dataDir = resolve(dataDir);
    this.stateDir = join(this.dataDir, "updater");
    this.settingsPath = join(this.stateDir, "settings.json");
    this.statePath = join(this.stateDir, "state.json");
    this.historyPath = join(this.stateDir, "history.json");
    this.stagingDir = join(this.stateDir, "staging");
    this.backupsDir = join(this.stateDir, "backups");
    this.runDir = join(this.stateDir, "run");
    mkdirSync(this.stagingDir, { recursive: true });
    mkdirSync(this.backupsDir, { recursive: true });
    mkdirSync(this.runDir, { recursive: true });

    this.feedUrl = feedUrl ? assertSafeFeedUrl(feedUrl) : "";
    this.publicKey = publicKey || "";
    this.controls = controls || {};
    this.fetchImpl = fetchImpl || globalThis.fetch;
    this.log = typeof log === "function" ? log : () => {};
    this.busy = null;

    const savedSettings = readJson(this.settingsPath, {});
    this.channel = normalizeChannel(channel || savedSettings.channel || "stable");
    this._saveSettings();

    this.components = {};
    for (const [name, raw] of Object.entries(components || {})) {
      if (!raw || typeof raw !== "object") throw new UpdateError("bad_config", `Component ${name} needs a config object.`);
      if (!raw.dir) throw new UpdateError("bad_config", `Component ${name} needs a folder (dir).`);
      if (!["desktop", "extension"].includes(raw.kind)) {
        throw new UpdateError("bad_config", `Component ${name} must be kind "desktop" or "extension".`);
      }
      const version = String(raw.version || "").trim().replace(/^v/i, "");
      if (!parseVersion(version)) throw new UpdateError("bad_config", `Component ${name} needs a version like 1.0.5.`);
      const dir = resolve(raw.dir);
      if (isSameOrInside(dir, this.dataDir) || isSameOrInside(this.dataDir, dir)) {
        throw new UpdateError(
          "unsafe_config",
          `Component ${name} overlaps Trust5 user data. Choose an app folder outside ${this.dataDir}.`,
        );
      }
      this.components[name] = {
        ...raw,
        name,
        dir,
        kind: raw.kind,
        version,
        pidFile: resolve(raw.pidFile || join(this.runDir, `${name}.pid`)),
      };
    }

    const savedState = readJson(this.statePath, {});
    this.versions = {};
    for (const comp of Object.values(this.components)) {
      const savedVersion = savedState.installed && savedState.installed[comp.name];
      this.versions[comp.name] = parseVersion(savedVersion) ? String(savedVersion) : comp.version;
    }
    this.state = {
      installed: { ...this.versions },
      available: savedState.available && typeof savedState.available === "object" ? savedState.available : {},
      lastCheckedAt: savedState.lastCheckedAt || null,
      error: savedState.error || null,
      lastResult: savedState.lastResult || null,
    };
    // Drop saved availability that no longer fits a configured component.
    for (const name of Object.keys(this.state.available)) {
      if (!this.components[name]) delete this.state.available[name];
    }
    this._saveState();
  }

  _saveSettings() {
    writeJson(this.settingsPath, { channel: this.channel });
  }

  _saveState() {
    writeJson(this.statePath, { ...this.state, installed: { ...this.versions } });
  }

  _history() {
    const list = readJson(this.historyPath, []);
    return Array.isArray(list) ? list.filter((x) => x && typeof x === "object") : [];
  }

  _addHistory(entry) {
    const list = this._history();
    list.unshift(entry);
    const next = list.slice(0, HISTORY_MAX);
    writeJson(this.historyPath, next);
    return entry;
  }

  _busyError() {
    return { ok: false, code: "busy", error: "Another update action is already running." };
  }

  status() {
    return {
      ok: true,
      channel: this.channel,
      feedUrlConfigured: !!this.feedUrl,
      publicKeyConfigured: !!this.publicKey,
      busy: this.busy,
      lastCheckedAt: this.state.lastCheckedAt,
      error: this.state.error,
      components: Object.values(this.components).map((c) => ({
        name: c.name,
        kind: c.kind,
        version: this.versions[c.name],
        dir: c.dir,
        hasUpdate: !!this.state.available[c.name],
      })),
      available: Object.values(this.state.available).filter((r) => r && this.components[r.component]),
      history: this._history().slice(0, 20),
    };
  }

  setChannel(value) {
    this.channel = normalizeChannel(value);
    this._saveSettings();
    this.state.available = {};
    this.state.error = null;
    this._saveState();
    return { ...this.status(), ok: true };
  }

  async _fetchFeed() {
    if (!this.feedUrl) throw new UpdateError("no_feed", "No update feed URL is configured.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await this.fetchImpl(this.feedUrl, {
        cache: "no-store",
        redirect: "follow",
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new UpdateError("feed_http", `The update feed answered HTTP ${res.status}.`);
      return await res.json();
    } catch (e) {
      if (e instanceof UpdateError) throw e;
      if (e && e.name === "AbortError") throw new UpdateError("feed_timeout", "The update feed took too long to answer.");
      throw new UpdateError("feed_failed", `Could not read the update feed: ${e && e.message ? e.message : e}`);
    } finally {
      clearTimeout(timer);
    }
  }

  _choose(feed, component) {
    return selectUpdate({
      releases: feed,
      currentVersion: this.versions[component],
      channel: this.channel,
      component,
      feedUrl: this.feedUrl,
    });
  }

  async check() {
    if (this.busy) return this._busyError();
    this.busy = "check";
    try {
      const feed = await this._fetchFeed();
      const available = {};
      for (const name of Object.keys(this.components)) {
        const rel = this._choose(feed, name);
        if (rel) available[name] = rel;
      }
      this.state.available = available;
      this.state.lastCheckedAt = Date.now();
      this.state.error = null;
      this._saveState();
      return { ...this.status(), ok: true, upToDate: Object.keys(available).length === 0 };
    } catch (e) {
      this.state.lastCheckedAt = Date.now();
      this.state.error = e && e.message ? e.message : String(e);
      this._saveState();
      return { ...this.status(), ok: false, code: (e && e.code) || "check_failed", error: this.state.error };
    } finally {
      this.busy = null;
    }
  }

  async _downloadVerified(rel) {
    const url = assertSafeArtifactUrl(rel.url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const res = await this.fetchImpl(url, {
        cache: "no-store",
        redirect: "follow",
        signal: controller.signal,
        headers: { Accept: "application/zip,application/octet-stream,*/*;q=0.5" },
      });
      if (!res.ok) throw new UpdateError("download_failed", `The update download answered HTTP ${res.status}.`);
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > UPDATE_MAX_BYTES) {
        throw new UpdateError("too_large", "The update package is larger than Trust5 allows.");
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > UPDATE_MAX_BYTES) throw new UpdateError("too_large", "The update package is larger than Trust5 allows.");
      if (rel.size && bytes.length !== rel.size) {
        throw new UpdateError("size_mismatch", `The update size did not match the release (${bytes.length} instead of ${rel.size}).`);
      }
      if (!hashMatches(bytes, rel.sha256)) {
        throw new UpdateError("bad_checksum", "The update package did not match its SHA-256 checksum. Nothing was changed.");
      }
      if (this.publicKey && !verifyArtifactSignature(bytes, rel.signature, this.publicKey)) {
        throw new UpdateError("bad_signature", "The update package failed its authenticity signature check. Nothing was changed.");
      }
      return bytes;
    } catch (e) {
      if (e instanceof UpdateError) throw e;
      if (e && e.name === "AbortError") throw new UpdateError("download_timeout", "The update download took too long.");
      throw new UpdateError("download_failed", `Could not download the update: ${e && e.message ? e.message : e}`);
    } finally {
      clearTimeout(timer);
    }
  }

  _backups(component) {
    const dir = join(this.backupsDir, component);
    if (!existsSync(dir)) return [];
    const out = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const meta = readJson(join(dir, name), null);
      const backupDir = join(dir, name.slice(0, -5));
      if (meta && meta.component === component && existsSync(backupDir)) out.push({ ...meta, dir: backupDir, metaPath: join(dir, name) });
    }
    out.sort((a, b) => (b.at || 0) - (a.at || 0));
    return out;
  }

  _createBackup(component, version) {
    const comp = this.components[component];
    if (!fileExists(comp.dir)) return null;
    const root = join(this.backupsDir, component);
    mkdirSync(root, { recursive: true });
    const stamp = `${Date.now()}-${randomUUID().slice(0, 6)}`;
    const dest = join(root, stamp);
    cpSync(comp.dir, dest, { recursive: true, dereference: false });
    const meta = { component, version, at: Date.now(), dirName: stamp };
    writeJson(join(root, `${stamp}.json`), meta);
    return { ...meta, dir: dest, metaPath: join(root, `${stamp}.json`) };
  }

  _pruneBackups(component) {
    const list = this._backups(component);
    for (const old of list.slice(BACKUPS_KEEP)) {
      try {
        rmSync(old.dir, { recursive: true, force: true });
        rmSync(old.metaPath, { force: true });
      } catch {
        /* a leftover backup is harmless */
      }
    }
  }

  _removeBackup(backup) {
    try {
      rmSync(backup.dir, { recursive: true, force: true });
      rmSync(backup.metaPath, { force: true });
    } catch {
      /* best effort */
    }
  }

  // Materialize source next to the target folder and swap with renames, so the
  // new tree is complete before the old one is moved away. A failed rename puts
  // the old tree back.
  _swapIn(sourceDir, targetDir) {
    const parent = dirname(targetDir);
    mkdirSync(parent, { recursive: true });
    const base = basename(targetDir);
    const token = randomUUID().slice(0, 8);
    const tmpNew = join(parent, `.${base}.trust5-new-${token}`);
    const tmpOld = join(parent, `.${base}.trust5-old-${token}`);
    cpSync(sourceDir, tmpNew, { recursive: true, dereference: false });
    let movedOld = false;
    let movedNew = false;
    try {
      if (existsSync(targetDir)) {
        renameSync(targetDir, tmpOld);
        movedOld = true;
      }
      renameSync(tmpNew, targetDir);
      movedNew = true;
      if (movedOld) rmSync(tmpOld, { recursive: true, force: true });
    } catch (e) {
      if (movedNew && existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
      if (movedOld && existsSync(tmpOld)) renameSync(tmpOld, targetDir);
      rmSync(tmpNew, { recursive: true, force: true });
      throw new UpdateError("install_failed", `Could not replace the files for ${base}: ${e.message || e}`);
    }
  }

  async _stop(comp) {
    const custom = this.controls[comp.name];
    if (custom && typeof custom.stop === "function") return custom.stop(comp);
    if (comp.kind === "extension") return;
    await stopProcess(comp);
  }

  async _start(comp) {
    const custom = this.controls[comp.name];
    if (custom && typeof custom.start === "function") return custom.start(comp);
    if (comp.kind === "extension") return;
    await startProcess(comp);
  }

  async _verify(comp) {
    const custom = this.controls[comp.name];
    if (custom && typeof custom.verify === "function") return custom.verify(comp);
    if (comp.kind === "extension") return { ok: true, reloadRequired: true };
    return verifyProcess(comp);
  }

  async _startAndVerify(comp) {
    await this._start(comp);
    await this._verify(comp);
  }

  _invalidateStaging(paths) {
    for (const p of paths) {
      try {
        rmSync(p, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  }

  async update(component) {
    if (this.busy) return this._busyError();
    const comp = this.components[component];
    if (!comp) return { ...this.status(), ok: false, code: "unknown_component", error: `Unknown component: ${component}` };
    this.busy = `update:${component}`;
    const staging = [];
    let stopped = false;
    let swapped = false;
    let backup = null;
    const fromVersion = this.versions[component];
    try {
      const feed = await this._fetchFeed();
      const rel = this._choose(feed, component);
      if (!rel) {
        return { ...this.status(), ok: false, code: "no_update", error: `No newer ${component} release is available for the ${this.channel} channel.` };
      }
      const bytes = await this._downloadVerified(rel);
      const token = `${component}-${rel.version}-${Date.now()}-${randomUUID().slice(0, 6)}`;
      const zipPath = join(this.stagingDir, `${token}.zip`);
      const extractDir = join(this.stagingDir, `${token}-files`);
      writeFileSync(zipPath, bytes);
      staging.push(zipPath, extractDir);
      extractZipFile(zipPath, extractDir, { maxBytes: UPDATE_MAX_BYTES });

      if (comp.kind === "extension") {
        const manifest = readJson(join(extractDir, "manifest.json"), null);
        if (!manifest || manifest.version !== rel.version) {
          throw new UpdateError(
            "package_mismatch",
            "The extension package's manifest version does not match the release version. Nothing was changed.",
          );
        }
      }

      await this._stop(comp);
      stopped = true;
      backup = this._createBackup(component, fromVersion);
      this._swapIn(extractDir, comp.dir);
      swapped = true;
      this.versions[component] = rel.version;
      delete this.state.available[component];
      this.state.error = null;
      this._saveState();

      if (comp.kind !== "extension") {
        try {
          await this._startAndVerify(comp);
        } catch (healthErr) {
          this.log(`update: ${component} ${rel.version} failed its health check, rolling back`);
          await this._stop(comp).catch(() => {});
          let restored = false;
          let rollbackError = "";
          try {
            if (backup) this._swapIn(backup.dir, comp.dir);
            else rmSync(comp.dir, { recursive: true, force: true });
            restored = true;
            this.versions[component] = fromVersion;
            this._saveState();
            await this._startAndVerify(comp);
          } catch (re) {
            rollbackError = re && re.message ? re.message : String(re);
          }
          const error = rollbackError
            ? `The new version failed: ${healthErr.message} Rollback also failed: ${rollbackError}`
            : `The new version failed: ${healthErr.message} The previous version was restored and restarted.`;
          // Once the previous version is healthy again, its temporary backup is
          // just a copy of the live folder. Remove it so "rollback" later picks
          // the older release, not the version we just restored.
          if (!rollbackError && backup) this._removeBackup(backup);
          const entry = this._addHistory({
            component,
            fromVersion,
            toVersion: rel.version,
            at: Date.now(),
            outcome: rollbackError ? "rollback-failed" : "rolled-back",
            error,
          });
          this.state.lastResult = { ok: false, component, code: "verify_failed", error, at: entry.at };
          this._saveState();
          return {
            ...this.status(),
            ok: false,
            code: "verify_failed",
            error,
            rolledBack: restored && !rollbackError,
            component,
          };
        }
      }

      const outcome = comp.kind === "extension" ? "staged" : "installed";
      const entry = this._addHistory({
        component,
        fromVersion,
        toVersion: rel.version,
        at: Date.now(),
        outcome,
        fileName: rel.fileName,
        sha256: rel.sha256,
        notes: rel.notes,
      });
      this.state.lastResult = {
        ok: true,
        component,
        code: outcome,
        version: rel.version,
        reloadRequired: comp.kind === "extension",
        at: entry.at,
      };
      this._saveState();
      this._pruneBackups(component);
      return {
        ...this.status(),
        ok: true,
        component,
        outcome,
        version: rel.version,
        fromVersion,
        reloadRequired: comp.kind === "extension",
      };
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      if (stopped) {
        // Files may or may not have been swapped. Restore when needed and bring
        // the old component back if it was running.
        if (swapped) {
          try {
            if (backup) this._swapIn(backup.dir, comp.dir);
            else rmSync(comp.dir, { recursive: true, force: true });
          } catch (re) {
            this.log(`update: rollback file restore failed for ${component}: ${re.message || re}`);
          }
          this.versions[component] = fromVersion;
          this._saveState();
        }
        if (comp.kind !== "extension") {
          try {
            const pid = readPid(comp.pidFile);
            if (pid && processAlive(pid)) await this._stop(comp);
            await this._startAndVerify(comp);
          } catch (re) {
            this.log(`update: could not restart ${component} after a failed update: ${re.message || re}`);
          }
        }
      }
      const entry = this._addHistory({
        component,
        fromVersion,
        toVersion: null,
        at: Date.now(),
        outcome: "failed",
        error: message,
      });
      this.state.lastResult = { ok: false, component, code: (e && e.code) || "update_failed", error: message, at: entry.at };
      this._saveState();
      return { ...this.status(), ok: false, code: (e && e.code) || "update_failed", error: message, component };
    } finally {
      this._invalidateStaging(staging);
      this.busy = null;
    }
  }

  // Restore the newest saved backup even after a successful update. This is the
  // recovery option for a release that works at install time but misbehaves later.
  async rollback(component) {
    if (this.busy) return this._busyError();
    const comp = this.components[component];
    if (!comp) return { ...this.status(), ok: false, code: "unknown_component", error: `Unknown component: ${component}` };
    const backups = this._backups(component);
    if (!backups.length) {
      return { ...this.status(), ok: false, code: "no_backup", error: `No backup is saved for ${component}.` };
    }
    this.busy = `rollback:${component}`;
    const target = backups[0];
    const fromVersion = this.versions[component];
    let stopped = false;
    let safety = null;
    try {
      await this._stop(comp);
      stopped = true;
      safety = this._createBackup(component, fromVersion);
      this._swapIn(target.dir, comp.dir);
      this.versions[component] = target.version;
      this._saveState();
      if (comp.kind !== "extension") await this._startAndVerify(comp);
      this._removeBackup(target);
      if (safety) this._removeBackup(safety);
      const outcome = comp.kind === "extension" ? "staged" : "rolled-back";
      this._addHistory({
        component,
        fromVersion,
        toVersion: target.version,
        at: Date.now(),
        outcome: comp.kind === "extension" ? "rollback-staged" : "rolled-back",
        manual: true,
      });
      this.state.lastResult = { ok: true, component, code: "rolled-back", version: target.version, at: Date.now() };
      this._saveState();
      this._pruneBackups(component);
      return {
        ...this.status(),
        ok: true,
        component,
        outcome,
        version: target.version,
        fromVersion,
        reloadRequired: comp.kind === "extension",
      };
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      if (stopped) {
        try {
          if (safety) this._swapIn(safety.dir, comp.dir);
          this.versions[component] = fromVersion;
          this._saveState();
          if (comp.kind !== "extension") await this._startAndVerify(comp);
        } catch (re) {
          this.log(`rollback: could not restore ${component}: ${re.message || re}`);
        }
      }
      this._addHistory({ component, fromVersion, toVersion: target.version, at: Date.now(), outcome: "rollback-failed", error: message, manual: true });
      this._saveState();
      return { ...this.status(), ok: false, code: "rollback_failed", error: `Rollback failed: ${message}` };
    } finally {
      this.busy = null;
    }
  }
}
