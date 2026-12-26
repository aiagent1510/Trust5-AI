// llama.cpp runtime manager: resolves the right upstream release asset,
// verifies downloads, installs llama-server, downloads models with checksum
// checks, starts/stops/restarts llama-server, keeps logs and health, and lets
// the user change the model and port. Zero npm dependencies.

import { createHash } from "node:crypto";
import { spawn as nodeSpawn } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { extractZipFile } from "../../service/updater/zip.mjs";
import { verifyArtifactSignature, cleanSha256, sha256Hex } from "../../service/updater/core.mjs";
import { downloadVerified, assertDownloadUrl } from "./download.mjs";
import { getModel, MODEL_CATALOG, DEFAULT_CONTEXT_SIZE, checkFit, modelDownloadBytes } from "./models.mjs";
import { redactSecret } from "./credentials.mjs";
import { SetupError, checkDiskSpace, classifyFailure, classifyRuntimeFailure, retryFileOp } from "./recovery.mjs";

export const LLAMA_RELEASES_URL = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=20";
export const LLAMA_WINDOWS_DOWNLOAD_PAGE = "https://github.com/ggml-org/llama.cpp/releases";

const isWin = (p) => p === "win32";
const exeName = (p) => (isWin(p) ? "llama-server.exe" : "llama-server");

/** Pick the correct packaged asset for this PC from a GitHub release object. */
export function resolveLlamaAsset(release, { platform = process.platform, arch = process.arch, cuda = false, amd = false } = {}) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const zips = assets.filter((a) => a && /\.zip$/i.test(String(a.name || "")));
  // llama.cpp ships CUDA runtime DLLs in a separate `cudart-...` zip. That zip
  // has no llama-server.exe, so it must never be picked as the main package.
  const mainZips = zips.filter((a) => !/cudart/i.test(String(a.name || "")));
  const assetInfo = (a) => ({
    name: a.name,
    url: assertDownloadUrl(a.browser_download_url || a.url),
    size: Number(a.size) || 0,
    sha256: cleanSha256(String(a.digest || a.sha256 || "").replace(/^sha256:/, "")),
  });
  let match = null;
  let backend = "cpu";
  let companions = [];
  if (isWin(platform)) {
    const win = mainZips.filter((a) => /win/i.test(a.name) && /x64/i.test(a.name));
    if (cuda) {
      match = win.find((a) => /cuda[-_]?12/i.test(a.name)) || win.find((a) => /cuda/i.test(a.name));
      if (match) {
        backend = "cuda";
        // The main CUDA zip needs the matching cudart DLL zip to start.
        const ver = (String(match.name).match(/cuda[-_]?([0-9]+(?:\.[0-9]+)*)/i) || [])[1] || "";
        const dll = zips.find((a) => /cudart/i.test(a.name) && /win/i.test(a.name) && /x64/i.test(a.name) && !/arm64/i.test(a.name) && (!ver || a.name.includes(`cuda-${ver}`) || a.name.includes(`cuda_${ver}`)));
        if (dll) {
          const info = assetInfo(dll);
          if (info.sha256) companions = [info];
        }
      }
    }
    if (!match && amd) {
      match = win.find((a) => /vulkan/i.test(a.name));
      if (match) backend = "vulkan";
    }
    if (!match) {
      match = win.find((a) => /cpu/i.test(a.name)) || win.find((a) => !/cuda|vulkan|sycl|hip|rocm/i.test(a.name));
      backend = "cpu";
    }
  } else if (platform === "darwin") {
    match = zips.find((a) => /macos/i.test(a.name) && (arch === "arm64" ? /arm64/i.test(a.name) : /x64/i.test(a.name)));
    backend = "metal";
  } else {
    match = zips.find((a) => /ubuntu.*x64/i.test(a.name)) || zips.find((a) => /linux.*x64/i.test(a.name));
    backend = "cpu";
  }
  if (!match) return null;
  const info = assetInfo(match);
  return {
    ...info,
    backend,
    version: String(release.tag_name || release.tag || "").replace(/^v/, ""),
    companions,
  };
}

/** Fetch and normalize the current llama.cpp release asset for this PC. */
export async function fetchLlamaRelease({ fetchImpl = globalThis.fetch, platform, arch, cuda, amd } = {}) {
  const res = await fetchImpl(LLAMA_RELEASES_URL, {
    headers: { accept: "application/vnd.github+json", "user-agent": "Trust5-Desktop" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`The llama.cpp release check failed with HTTP ${res.status}.`);
  const data = await res.json();
  // GitHub's "latest" release can be a tag-only release with no build assets,
  // so walk the recent releases and use the first one that fits this PC.
  const list = Array.isArray(data) ? data : [data];
  let release = null;
  let asset = null;
  let sawAssetWithoutSha = false;
  for (const candidate of list) {
    if (!candidate || candidate.draft) continue;
    const found = resolveLlamaAsset(candidate, { platform, arch, cuda, amd });
    if (!found) continue;
    if (!found.sha256) { sawAssetWithoutSha = true; continue; }
    release = candidate;
    asset = found;
    break;
  }
  if (!asset) throw new Error(sawAssetWithoutSha ? "The llama.cpp release asset has no SHA-256 digest. Trust5 will not install it without a checksum." : "No llama.cpp runtime package matches this PC.");
  return { ...asset, notes: String(release.body || "").slice(0, 4000), publishedAt: release.published_at || null };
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

function alive(pid) {
  if (!Number.isInteger(pid) || pid < 2) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === "EPERM"; }
}

function sleep(ms, signal) {
  return new Promise((res) => {
    const t = setTimeout(res, ms);
    if (signal) signal.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true });
  });
}

function findServerBinary(dir, platform) {
  const wanted = exeName(platform).toLowerCase();
  const stack = [dir];
  let guard = 0;
  while (stack.length && guard++ < 400) {
    const cur = stack.pop();
    let entries = [];
    try { entries = readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = join(cur, entry.name);
      if (entry.isDirectory()) { stack.push(full); continue; }
      if (entry.name.toLowerCase() === wanted) return full;
    }
  }
  return "";
}

export function createLlamaRuntime({
  installDir,
  modelsDir,
  dataDir,
  statePath,
  port = 47801,
  platform = process.platform,
  arch = process.arch,
  gpuLayers = "auto",
  fetchImpl = globalThis.fetch,
  spawnImpl = nodeSpawn,
  publicKey = "",
  log = () => {},
  now = () => Date.now(),
  resolveModel = null,
  lookupModel = (id) => getModel(id, MODEL_CATALOG),
  statfsImpl = statfsSync,
} = {}) {
  if (!installDir || !modelsDir || !dataDir) throw new Error("llama runtime needs installDir, modelsDir and dataDir.");
  mkdirSync(installDir, { recursive: true });
  mkdirSync(modelsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const stateFile = statePath || join(dataDir, "runtime.json");
  const pidFile = join(dataDir, "llama-server.pid");
  const logFile = join(dataDir, "llama-server.log");
  const busy = { current: null };
  let customModels = [];
  const findModel = (id) => {
    const builtin = lookupModel ? lookupModel(id) : null;
    if (builtin) return builtin;
    return customModels.find((m) => m.id === id) || null;
  };

  let state = {
    version: "",
    backend: "cpu",
    installedAt: null,
    port,
    modelId: "",
    vision: false,
    contextSize: DEFAULT_CONTEXT_SIZE,
    gpuLayers,
    autoRestart: true,
    restarts: [],
    ...readJson(stateFile, {}),
  };
  const persist = () => writeJson(stateFile, state);

  function serverBinary() {
    if (state.serverBinary && existsSync(state.serverBinary)) return state.serverBinary;
    let found = findServerBinary(installDir, platform);
    // The Windows installer bundles llama.cpp in <Trust5>\runtime\llama while
    // desktop data lives in <Trust5>\desktop. Use that binary without a download.
    if (!found) {
      const bundledDir = resolve(dataDir, "..", "runtime", "llama");
      if (existsSync(bundledDir)) found = findServerBinary(bundledDir, platform);
    }
    if (found) {
      state = { ...state, serverBinary: found, version: state.version || "bundled", backend: state.backend || "cpu", installedAt: state.installedAt || new Date().toISOString() };
      try { persist(); } catch { /* keep going with the found binary */ }
    }
    return found;
  }

  function pid() {
    try { const n = Number(readFileSync(pidFile, "utf8").trim()); return alive(n) ? n : 0; } catch { return 0; }
  }

  async function health(timeoutMs = 1200) {
    try {
      const res = await fetchImpl(`http://127.0.0.1:${state.port}/health`, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
      let body = null;
      try { body = await res.json(); } catch { /* not JSON */ }
      return { ok: res.ok && (body?.status === "ok" || body?.status === "no slot available" || res.status === 200), status: res.status, body };
    } catch (e) {
      return { ok: false, status: 0, error: String(e.message || e) };
    }
  }

  function runtimeKey(asset) {
    return [asset.version, asset.name, asset.sha256].join("|");
  }

  async function installRuntime(asset, { zipBuffer = null, signal, onProgress = () => {} } = {}) {
    if (!asset || !asset.url || !asset.sha256 || !asset.version) throw new Error("The runtime package needs version, URL and SHA-256.");
    assertDownloadUrl(asset.url);
    if (state.runtimeKey === runtimeKey(asset) && serverBinary()) {
      return { ok: true, alreadyInstalled: true, version: state.version };
    }
    const zipPath = join(dataDir, "downloads", `llama-${asset.version}-${asset.name}`);
    let result;
    if (zipBuffer) {
      if (sha256Hex(zipBuffer) !== asset.sha256) throw new Error("The llama.cpp package checksum check failed.");
      if (asset.signature && !verifyArtifactSignature(zipBuffer, asset.signature, publicKey)) {
        throw new Error("The llama.cpp package signature check failed.");
      }
      mkdirSync(dirname(zipPath), { recursive: true });
      writeFileSync(zipPath, zipBuffer);
      result = { ok: true, path: zipPath, bytes: zipBuffer.length };
    } else {
      result = await downloadVerified({ url: asset.url, dest: zipPath, sha256: asset.sha256, expectedSize: asset.size || 0, fetchImpl, signal, onProgress });
      if (!result.ok) return result; // paused
    }
    const bytes = readFileSync(result.path);
    if (publicKey && asset.signature && !verifyArtifactSignature(bytes, asset.signature, publicKey)) {
      throw new Error("The llama.cpp package signature check failed.");
    }
    const stage = join(installDir, `.stage-${now()}`);
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(stage, { recursive: true });
    extractZipFile(result.path, stage, { maxEntries: 4000, maxBytes: 2 * 1024 ** 3 });
    // CUDA builds need the matching cudart DLL package next to llama-server.
    for (const extra of Array.isArray(asset.companions) ? asset.companions : []) {
      if (!extra || !extra.url || !extra.sha256) continue;
      assertDownloadUrl(extra.url);
      const extraPath = join(dataDir, "downloads", `llama-${asset.version}-${extra.name}`);
      const got = await downloadVerified({ url: extra.url, dest: extraPath, sha256: extra.sha256, expectedSize: extra.size || 0, fetchImpl, signal });
      if (!got.ok) { rmSync(stage, { recursive: true, force: true }); return { ...got, paused: true }; }
      extractZipFile(got.path, stage, { maxEntries: 4000, maxBytes: 2 * 1024 ** 3 });
    }
    const found = findServerBinary(stage, platform);
    if (!found) {
      rmSync(stage, { recursive: true, force: true });
      throw new SetupError("download_failed", "The llama.cpp package did not contain llama-server.", {
        hint: "Click Retry. If it fails again, Trust5 can use the bundled llama.cpp runtime or you can choose Cloud mode.",
        retryable: true,
        details: { keptPartial: false },
      });
    }
    // Swap the staged folder into place. Old files are kept as a backup.
    const backup = join(installDir, ".previous");
    rmSync(backup, { recursive: true, force: true });
    const current = join(installDir, "current");
    await retryFileOp(() => {
      if (existsSync(current)) renameSync(current, backup);
      renameSync(stage, current);
    }, { what: "the llama.cpp runtime files", attempts: 4, baseDelayMs: 200 });
    const binary = join(current, found.slice(stage.length).replace(/^[\\/]/, ""));
    state = { ...state, version: asset.version, backend: asset.backend || "cpu", serverBinary: binary, runtimeKey: runtimeKey(asset), installedAt: new Date().toISOString() };
    persist();
    rmSync(backup, { recursive: true, force: true });
    log(`llama.cpp ${asset.version} installed (${state.backend}).`);
    return { ok: true, version: asset.version, binary, backend: state.backend };
  }

  function modelPaths(modelId) {
    const m = findModel(modelId || state.modelId);
    if (!m) return null;
    if (typeof resolveModel === "function") {
      const custom = resolveModel(m.id, m);
      if (custom) return { model: m, modelPath: custom.modelPath, mmprojPath: custom.mmprojPath || "" };
    }
    const modelPath = join(modelsDir, m.file);
    const mmprojPath = m.mmproj ? join(modelsDir, m.mmproj.file) : "";
    return { model: m, modelPath, mmprojPath };
  }

  function modelStatus(modelId = state.modelId, { vision = false } = {}) {
    const p = modelPaths(modelId);
    if (!p) return { downloaded: false, sizeBytes: 0 };
    const hasModel = existsSync(p.modelPath) && statSync(p.modelPath).size === p.model.sizeBytes;
    const needVision = !!vision && !!p.model.mmproj;
    const hasVision = !needVision || (existsSync(p.mmprojPath) && statSync(p.mmprojPath).size === p.model.mmproj.sizeBytes);
    return {
      downloaded: hasModel && hasVision,
      modelPresent: hasModel,
      visionPresent: hasVision,
      modelPath: p.modelPath,
      mmprojPath: needVision ? p.mmprojPath : "",
      bytes: modelDownloadBytes(p.model, { vision: needVision }),
    };
  }

  async function downloadModel({ modelId, vision = false, signal, onProgress = () => {}, fetchImpl: f = fetchImpl, token = "" } = {}) {
    const p = modelPaths(modelId || state.modelId);
    if (!p) throw new Error("Choose a model from the catalogue first.");
    const total = modelDownloadBytes(p.model, { vision });
    // Low disk space: stop before downloading anything. A kept partial file lowers the need.
    const free = (() => { try { const st = statfsImpl(modelsDir); return Number(st?.bavail ?? st?.bfree ?? 0) * Number(st?.bsize ?? 0); } catch { return 0; } })();
    if (free > 0) {
      let have = 0;
      for (const f of [p.modelPath, ...(vision && p.mmprojPath ? [p.mmprojPath] : [])]) {
        for (const cand of [f, `${f}.part`]) { try { if (existsSync(cand)) have += statSync(cand).size; } catch { /* ignore */ } }
      }
      checkDiskSpace({ neededBytes: Math.max(0, total - have), freeBytes: free, marginBytes: 256 * 1024 ** 2, keptPartial: have > 0, where: "model download" });
    }
    let receivedModel = 0;
    const report = (phase) => onProgress({ phase, receivedBytes: receivedModel, totalBytes: total, modelId: p.model.id });
    const get = async (url, dest, sha, size, base) => {
      const r = await downloadVerified({
        url, dest, sha256: sha, expectedSize: size, fetchImpl: f, signal, token,
        onProgress: (ev) => { receivedModel = base + (ev.receivedBytes || 0); report(ev.phase); },
      });
      return r;
    };
    const first = await get(p.model.url, p.modelPath, p.model.sha256, p.model.sizeBytes, 0);
    if (!first.ok) return { ...first, modelId: p.model.id };
    const base = p.model.sizeBytes;
    if (vision && p.model.mmproj) {
      const second = await get(p.model.mmproj.url, p.mmprojPath, p.model.mmproj.sha256, p.model.mmproj.sizeBytes, base);
      if (!second.ok) return { ...second, modelId: p.model.id };
    }
    receivedModel = total;
    onProgress({ phase: "done", receivedBytes: total, totalBytes: total, modelId: p.model.id });
    return { ok: true, modelId: p.model.id, bytes: total, path: p.modelPath, mmprojPath: vision ? p.mmprojPath : "" };
  }

  function buildArgs() {
    const p = modelPaths(state.modelId);
    if (!p) throw new Error("No model is selected for the local runtime.");
    if (!existsSync(p.modelPath)) throw new Error("The selected model is not downloaded yet.");
    const args = [
      "--model", p.modelPath,
      "--host", "127.0.0.1",
      "--port", String(state.port),
      "--ctx-size", String(state.contextSize || DEFAULT_CONTEXT_SIZE),
      "--alias", "trust5-local",
      "--jinja",
    ];
    const gpu = effectiveGpuLayers();
    if (gpu !== 0) args.push("--n-gpu-layers", String(gpu));
    if (state.vision && p.mmprojPath && existsSync(p.mmprojPath)) args.push("--mmproj", p.mmprojPath);
    return args;
  }

  function effectiveGpuLayers() {
    if (state.gpuLayers === "auto" || state.gpuLayers === undefined) {
      const backend = String(state.backend || "cpu");
      return backend === "cuda" || backend === "vulkan" || backend === "metal" ? 999 : 0;
    }
    const n = Number(state.gpuLayers);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }

  function readLogTail(lines = 200) {
    if (!existsSync(logFile)) return [];
    const text = readFileSync(logFile, "utf8");
    return text.split(/\r?\n/).slice(-lines);
  }
  function tailLog(lines = 200) {
    return readLogTail(lines).map((line) => redactSecret(line));
  }

  async function waitHealthy(pidValue, timeoutMs = 90000) {
    const end = now() + timeoutMs;
    while (now() < end) {
      if (pidValue && !alive(pidValue)) return false;
      const h = await health();
      if (h.ok) return true;
      if (busy.current?.cancelled) return false;
      await sleep(400);
    }
    return false;
  }

  async function start({ waitMs = 90000 } = {}) {
    if (busy.current?.starting) throw new Error("The local AI runtime is already starting.");
    const running = pid();
    if (running) {
      const h = await health();
      if (h.ok) return { ok: true, alreadyRunning: true, pid: running, port: state.port };
    }
    const binary = serverBinary();
    if (!binary) throw new Error("llama-server is not installed yet.");
    if (platform !== "win32") {
      try { if ((statSync(binary).mode & 0o111) === 0) chmodSync(binary, 0o755); } catch { /* ignore */ }
    }
    const args = buildArgs();
    mkdirSync(dataDir, { recursive: true });
    const fd = openSync(logFile, "a");
    let child;
    try {
      child = spawnImpl(binary, args, { cwd: dirname(binary), detached: true, stdio: ["ignore", fd, fd], windowsHide: true });
    } catch (e) {
      const known = classifyFailure(e, { what: "the llama-server program file" });
      throw known || e;
    } finally {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    if (!child || !child.pid) throw new Error("llama-server could not start.");
    writeFileSync(pidFile, String(child.pid));
    state.startedAt = new Date().toISOString();
    state.lastError = "";
    persist();
    const token = { starting: true, child, cancelled: false, stopped: false, spawnError: null };
    busy.current = token;
    if (typeof child.once === "function") child.once("error", (e) => { token.spawnError = e; });
    const exitWatcher = () => {
      token.exited = true;
      if (token.stopped) return;
      onUnexpectedExit(child.pid);
    };
    if (typeof child.once === "function") child.once("exit", exitWatcher);
    if (typeof child.unref === "function") child.unref();
    const ok = await waitHealthy(child.pid, waitMs);
    token.starting = false;
    if (!ok) {
      const h = await health();
      state.lastError = token.cancelled ? "cancelled" : `llama-server did not become healthy${h.error ? ": " + h.error : ""}`;
      persist();
      if (!alive(child.pid)) rmSync(pidFile, { force: true });
      if (token.cancelled) return { ok: false, cancelled: true };
      // Turn known crash patterns into clear recovery steps for the wizard.
      // Classify the raw log: display redaction would hide the error words.
      const fromLog = classifyRuntimeFailure(readLogTail(80).join("\n"));
      if (fromLog) {
        state.lastError = fromLog.message;
        persist();
        log(`llama-server start failed: ${fromLog.message}`);
        throw fromLog;
      }
      const spawnKnown = token.spawnError ? classifyFailure(token.spawnError, { what: "the llama-server program file" }) : null;
      if (spawnKnown) {
        state.lastError = spawnKnown.message;
        persist();
        throw spawnKnown;
      }
      throw new Error("llama-server did not become healthy. Read the runtime log, then click Retry. If another program such as antivirus is holding files, wait a few seconds or add Trust5 to its allow list.");
    }
    log(`llama-server started on 127.0.0.1:${state.port} with ${state.modelId}.`);
    return { ok: true, pid: child.pid, port: state.port, model: state.modelId, logFile };
  }

  async function onUnexpectedExit(deadPid) {
    if (Number(readFileSync(pidFile, "utf8").trim()) === deadPid) rmSync(pidFile, { force: true });
    if (busy.current?.stopped || !state.autoRestart) return;
    const cutoff = now() - 10 * 60 * 1000;
    state.restarts = (state.restarts || []).filter((t) => t >= cutoff);
    if (state.restarts.length >= 5) {
      state.lastError = "llama-server crashed 5 times in 10 minutes. Automatic restart stopped.";
      persist();
      log(state.lastError);
      return;
    }
    state.restarts.push(now());
    state.lastError = "llama-server stopped unexpectedly. Restarting.";
    persist();
    await sleep(1500);
    if (busy.current?.stopped) return;
    try { await start(); } catch (e) { state.lastError = String(e.message || e); persist(); }
  }

  async function stop() {
    const token = busy.current;
    if (token) { token.stopped = true; token.cancelled = true; }
    const p = pid();
    if (!p) { rmSync(pidFile, { force: true }); return { ok: true, stopped: false }; }
    try { process.kill(p, "SIGTERM"); } catch { /* may have exited */ }
    const end = now() + 5000;
    while (alive(p) && now() < end) await sleep(100);
    if (alive(p)) {
      try { process.kill(p, "SIGKILL"); } catch { /* ignore */ }
    }
    rmSync(pidFile, { force: true });
    busy.current = null;
    return { ok: true, stopped: true };
  }

  async function restart() {
    await stop();
    return start();
  }

  function configure({ port: newPort, modelId, vision, contextSize, gpuLayers: layers, autoRestart } = {}) {
    if (newPort !== undefined) {
      const n = Number(newPort);
      if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new Error("Choose a port between 1024 and 65535.");
      if (n === 43127 || n === 47800 || n === 22) throw new Error("That port is used by Trust5 Companion or the helper.");
      state.port = n;
    }
    if (modelId !== undefined) {
      if (!findModel(modelId)) throw new Error("That model is not in the verified catalogue. Add it from Hugging Face first.");
      const changed = state.modelId !== modelId;
      state.modelId = modelId;
      if (changed) state.vision = false;
    }
    if (vision !== undefined) {
      const m = findModel(state.modelId);
      if (vision && !m?.mmproj) throw new Error("This model has no vision projector.");
      state.vision = !!vision;
    }
    if (contextSize !== undefined) {
      const c = Number(contextSize);
      if (!Number.isInteger(c) || c < 2048 || c > 131072) throw new Error("Context size must be between 2048 and 131072.");
      state.contextSize = c;
    }
    if (layers !== undefined) state.gpuLayers = layers === "auto" ? "auto" : Math.max(0, Math.floor(Number(layers) || 0));
    if (autoRestart !== undefined) state.autoRestart = !!autoRestart;
    persist();
    return { ...state };
  }

  async function status() {
    const h = await health();
    const model = state.modelId ? modelStatus(state.modelId, { vision: state.vision }) : { downloaded: false };
    let models = [];
    if (h.ok) {
      try {
        const r = await fetchImpl(`http://127.0.0.1:${state.port}/v1/models`, { signal: AbortSignal.timeout(1500) });
        if (r.ok) models = (await r.json())?.data || [];
      } catch { /* ignore */ }
    }
    return {
      installed: !!serverBinary(),
      version: state.version || "",
      backend: state.backend || "cpu",
      port: state.port,
      modelId: state.modelId || "",
      vision: !!state.vision,
      contextSize: state.contextSize,
      gpuLayers: effectiveGpuLayers(),
      running: !!pid() && h.ok,
      healthy: h.ok,
      pid: pid(),
      modelDownloaded: !!model.downloaded,
      models,
      baseUrl: `http://127.0.0.1:${state.port}/v1`,
      logFile,
      lastError: state.lastError || "",
      autoRestart: state.autoRestart !== false,
      restarts: state.restarts || [],
    };
  }

  return {
    stateFile,
    logFile,
    pidFile,
    health,
    installRuntime,
    downloadModel,
    start,
    stop,
    restart,
    status,
    configure,
    modelPaths,
    modelStatus,
    logs: tailLog,
    setCustomModels(models) { customModels = Array.isArray(models) ? models.slice() : []; },
    port: () => state.port,
    pid,
    _wait: sleep,
  };
}
