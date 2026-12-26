// Trust5 provider credential discovery — runs inside the local service.
//
// Sources:
//   1. API-key-shaped environment variables of the service process.
//   2. A whole-PC scan (scanPc: true) of local drives and home folders.
//   3. Files or folders the user listed in the request.
//
// Each candidate is checked with one read-only provider request. Only working
// keys (HTTP 2xx) are returned for saving; the inventory carries masked values
// only. Non-working key values never leave this module.
//
// A listed folder that is missing or unreadable is a warning, not a hard
// failure: the rest of the scan still runs and the page shows what happened.

import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { scanRoots, extractCandidates } from "../agent/trust5-scan.mjs";
import { probeKeyCandidate, summarizeTested } from "../agent/trust5-keycheck.mjs";
import { getPcRoots } from "./pc-roots.mjs";

const MAX_PATHS = 20;
const MAX_FILE_BYTES = 524_288;
const ENV_NAME_RE = /(?:API_?KEY|_TOKEN|_SECRET|_KEY)$/i;
const STATUS_ORDER = { working: 0, rate_limited: 1, rejected: 2, error: 3, skipped: 4 };

// Whole-PC limits. A full disk can hold millions of files; the scan stops at
// these limits, keeps what it found, and reports `truncated: true`.
export const PC_LIMITS = {
  maxFiles: 15_000,
  maxDirs: 25_000,
  maxMs: 45_000,
};
const FOLDER_LIMITS = {
  maxFiles: 20_000,
  maxDirs: 30_000,
  maxMs: 60_000,
};

export class ProviderDiscoveryError extends Error {
  constructor(message) {
    super(message);
    this.name = "ProviderDiscoveryError";
    this.status = 400;
  }
}

function expandHome(value, home = homedir()) {
  let p = String(value || "").trim();
  // Accept paths pasted with quotes around them (for example from Explorer).
  if (p.length >= 2 && ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'")))) {
    p = p.slice(1, -1).trim();
  }
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(home, p.slice(2));
  return p;
}

export function maskCredential(value) {
  const s = String(value || "");
  if (s.length < 12) return "••••";
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function addCandidate(acc, candidate, sources = []) {
  const value = String((candidate && candidate.value) || "").trim();
  if (!value) return;
  let e = acc.get(value);
  if (!e) {
    e = { value, providers: [], varNames: [], hits: 0, sources: [] };
    acc.set(value, e);
  }
  for (const p of candidate.providers || []) if (p && !e.providers.includes(p)) e.providers.push(p);
  for (const n of candidate.varNames || []) if (n && !e.varNames.includes(n)) e.varNames.push(n);
  for (const s of sources) if (s && !e.sources.includes(s)) e.sources.push(s);
  e.hits += Number(candidate.hits) || 1;
}

function envCandidates(env) {
  const lines = [];
  for (const [name, raw] of Object.entries(env || {})) {
    if (!ENV_NAME_RE.test(name)) continue;
    if (typeof raw !== "string") continue;
    const value = raw.trim();
    if (value.length < 16) continue;
    lines.push(`${name}=${value}`);
  }
  if (!lines.length) return [];
  const found = extractCandidates(lines.join("\n"));
  return found.map((c) => ({
    ...c,
    sources: (c.varNames.length ? c.varNames : ["env"]).map((v) => `env:${v}`),
  }));
}

function normalizeDelay(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(5000, Math.round(n)));
}

function normalizeTimeout(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1000, Math.min(60000, Math.round(n)));
}

function limit(value, fallback, min = 1, max = 1_000_000) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/**
 * Discover and test provider credentials from the service environment,
 * a whole-PC scan, and user-listed paths. Never throws for network failures,
 * missing folders or unreadable files; only bad input structure throws
 * ProviderDiscoveryError (status 400).
 */
export async function runProviderDiscovery(input = {}, deps = {}) {
  const body = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const includeEnv = body.includeEnv !== false;
  const scanPc = body.scanPc === true;
  const pathsInput = body.paths === undefined || body.paths === null ? [] : body.paths;
  if (!Array.isArray(pathsInput)) throw new ProviderDiscoveryError("paths must be an array of folder or file paths.");
  if (pathsInput.length > MAX_PATHS) throw new ProviderDiscoveryError(`Too many paths (max ${MAX_PATHS}).`);
  for (const rawPath of pathsInput) {
    if (typeof rawPath !== "string") throw new ProviderDiscoveryError("Each path must be text.");
  }
  const delayMs = normalizeDelay(body.delayMs, 150);
  const timeoutMs = normalizeTimeout(body.timeoutMs, 12000);

  const env = deps.env || process.env;
  const home = deps.homeDir || homedir();
  const testProbe = deps.testProbe || probeKeyCandidate;
  const endpoints = deps.endpoints || {};
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const onProgress = typeof deps.onProgress === "function" ? deps.onProgress : null;
  const scanFn = deps.scanRoots || scanRoots;

  const acc = new Map();
  let envCount = 0;
  let filesRead = 0;
  let dirsScanned = 0;
  let pcTruncated = false;
  let pcStopReason = null;
  const pcRoots = [];
  const pathResults = [];
  const warnings = [];

  if (includeEnv) {
    const fromEnv = envCandidates(env);
    envCount = fromEnv.length;
    for (const c of fromEnv) addCandidate(acc, c, c.sources);
  }

  if (scanPc) {
    let roots = [];
    if (Array.isArray(deps.pcRoots) && deps.pcRoots.length) {
      roots = deps.pcRoots
        .map((r) => (typeof r === "string" ? { path: r, label: r, kind: "folder" } : r))
        .filter((r) => r && r.path)
        .map((r) => ({ path: resolve(expandHome(r.path, home)), label: r.label || r.path, kind: r.kind || "folder" }));
    } else {
      roots = getPcRoots({
        platform: deps.platform,
        homeDir: home,
        env,
        listDrives: deps.listDrives,
        isDir: deps.isDir,
      });
    }
    const pcOpts = {
      skipSystem: true,
      maxFiles: limit(deps.maxPcFiles, PC_LIMITS.maxFiles),
      maxDirs: limit(deps.maxPcDirs, PC_LIMITS.maxDirs),
      maxMs: limit(deps.maxPcMs, PC_LIMITS.maxMs, 0, 10 * 60_000),
    };
    for (const root of roots) {
      let scan = { filesRead: 0, dirsScanned: 0, candidates: [], truncated: false, stopReason: null };
      try {
        scan = await scanFn([root.path], pcOpts);
      } catch (e) {
        warnings.push(`Could not scan ${root.label || root.path}: ${String((e && e.message) || e).slice(0, 120)}`);
      }
      const before = acc.size;
      for (const c of scan.candidates || []) addCandidate(acc, c, c.sources || []);
      const files = Number(scan.filesRead) || 0;
      filesRead += files;
      dirsScanned += Number(scan.dirsScanned) || 0;
      if (scan.truncated && !pcTruncated) {
        pcTruncated = true;
        pcStopReason = scan.stopReason || "limit";
      }
      pcRoots.push({ path: root.path, label: root.label || root.path, kind: root.kind || "folder", filesRead: files, candidates: (scan.candidates || []).length, newCandidates: acc.size - before });
      pathResults.push({ path: root.label || root.path, resolved: root.path, kind: "pc", filesRead: files, candidates: (scan.candidates || []).length });
    }
    if (!roots.length) warnings.push("No local drives or home folder could be found to scan.");
  }

  for (const rawPath of pathsInput) {
    const original = rawPath.trim();
    if (!original) continue;
    const expanded = expandHome(original, home);
    if (original.includes("\0")) {
      warnings.push(`Skipped path with an invalid character: ${original.slice(0, 80)}`);
      pathResults.push({ path: original, kind: "error", filesRead: 0, candidates: 0, error: "Invalid character" });
      continue;
    }
    // Full paths are best. A short path like "Documents" is read relative to
    // the home folder so typed folder names work instead of failing the run.
    const full = isAbsolute(expanded) ? resolve(expanded) : resolve(home, expanded);
    let info;
    try {
      info = await stat(full);
    } catch {
      warnings.push(`Folder or file not found: ${original}`);
      pathResults.push({ path: original, resolved: full, kind: "missing", filesRead: 0, candidates: 0, error: "Not found" });
      continue;
    }
    if (info.isDirectory()) {
      let result = { filesRead: 0, dirsScanned: 0, candidates: [], truncated: false, stopReason: null };
      try {
        result = await scanRootsWith(scanFn, [full], {
          skipSystem: false,
          maxFiles: limit(deps.maxFolderFiles, FOLDER_LIMITS.maxFiles),
          maxDirs: limit(deps.maxFolderDirs, FOLDER_LIMITS.maxDirs),
          maxMs: limit(deps.maxFolderMs, FOLDER_LIMITS.maxMs, 0, 10 * 60_000),
        });
      } catch (e) {
        warnings.push(`Could not read folder ${original}: ${String((e && e.message) || e).slice(0, 120)}`);
        pathResults.push({ path: original, resolved: full, kind: "folder", filesRead: 0, candidates: 0, error: "Unreadable" });
        continue;
      }
      const files = Number(result.filesRead) || 0;
      filesRead += files;
      dirsScanned += Number(result.dirsScanned) || 0;
      for (const c of result.candidates || []) addCandidate(acc, c, c.sources || []);
      const entry = { path: original, resolved: full, kind: "folder", filesRead: files, candidates: (result.candidates || []).length };
      if (result.truncated) {
        entry.truncated = true;
        warnings.push(`Stopped early in ${original} after ${files} files (${result.stopReason || "limit"} limit). List a smaller folder for a full scan.`);
      }
      if (!files) warnings.push(`Folder has no readable key-like files: ${original}`);
      pathResults.push(entry);
    } else if (info.isFile()) {
      if (info.size > MAX_FILE_BYTES) {
        warnings.push(`File is larger than 512 KiB and was skipped: ${original}`);
        pathResults.push({ path: original, resolved: full, kind: "file", filesRead: 0, candidates: 0, error: "Too large" });
        continue;
      }
      let text = "";
      try {
        text = await readFile(full, "utf8");
      } catch {
        warnings.push(`Could not read file: ${original}`);
        pathResults.push({ path: original, resolved: full, kind: "file", filesRead: 0, candidates: 0, error: "Unreadable" });
        continue;
      }
      filesRead += 1;
      const found = extractCandidates(text);
      for (const c of found) addCandidate(acc, c, [full]);
      pathResults.push({ path: original, resolved: full, kind: "file", filesRead: 1, candidates: found.length });
    } else {
      warnings.push(`Not a file or folder: ${original}`);
      pathResults.push({ path: original, resolved: full, kind: "error", filesRead: 0, candidates: 0, error: "Not a file or folder" });
    }
  }

  const candidates = [...acc.values()];
  const tested = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    let result;
    try {
      result = await testProbe(
        { value: c.value, providers: c.providers, varNames: c.varNames, sources: c.sources },
        { endpoints, timeoutMs, fetchImpl },
      );
    } catch (e) {
      result = { ...c, status: "error", live: false, httpStatus: 0, providerTested: null, detail: "probe failed", latencyMs: 0, models: [], auth: null };
    }
    // Keep the discovery sources: the probe copies the candidate, but guard
    // against a custom probe that does not.
    tested.push({
      ...result,
      providers: result.providers && result.providers.length ? result.providers : c.providers,
      sources: result.sources && result.sources.length ? result.sources : c.sources,
    });
    if (onProgress) {
      try { onProgress(tested[tested.length - 1], i + 1, candidates.length); } catch { /* progress never breaks a run */ }
    }
    if (i < candidates.length - 1 && delayMs > 0) await sleep(delayMs);
  }

  const inventory = tested
    .map((c, index) => ({ c, index }))
    .sort((a, b) => (STATUS_ORDER[a.c.status] ?? 9) - (STATUS_ORDER[b.c.status] ?? 9) || a.index - b.index)
    .map(({ c }) => {
      const provider = c.providerTested || (c.providers && c.providers[0]) || "unknown";
      const models = Array.isArray(c.models) ? c.models : [];
      return {
        provider,
        credential: maskCredential(c.value),
        auth: c.auth || "—",
        status: c.status,
        httpStatus: c.httpStatus || 0,
        detail: c.detail || "",
        latencyMs: Number(c.latencyMs) || 0,
        models,
        modelCount: models.length,
        sources: c.sources || [],
      };
    });

  const working = tested
    .filter((c) => c.status === "working")
    .map((c) => ({
      value: c.value,
      providerTested: c.providerTested || (c.providers && c.providers[0]) || null,
      providers: c.providers || [],
      sources: c.sources || [],
      models: Array.isArray(c.models) ? c.models : [],
      httpStatus: c.httpStatus || 0,
      latencyMs: Number(c.latencyMs) || 0,
      detail: c.detail || "",
      checkedAt: c.checkedAt || new Date().toISOString(),
    }));

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    envCount,
    filesRead,
    dirsScanned,
    scanned: candidates.length,
    scanPc,
    pcRoots,
    pathResults,
    warnings,
    truncated: pcTruncated,
    stopReason: pcStopReason,
    summary: summarizeTested(tested),
    inventory,
    working,
  };
}

// Call scanRoots with options, but stay compatible with test doubles that
// accept only the roots list.
async function scanRootsWith(scanFn, roots, options) {
  if (scanFn === scanRoots) return scanRoots(roots, options);
  return scanFn(roots);
}
