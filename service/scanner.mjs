// Scanner job runner for the local Trust5 service.
//
// The extension's Settings → Key scanner card calls this through
// POST /scanner/run. It reuses the same scanner modules as the command-line
// tool (agent/trust5-scan.mjs and agent/trust5-keycheck.mjs), so there is one
// implementation of the scan, SSH transport and key checks.
//
// Input is checked before any disk or network work starts. Password values are
// never returned and are stripped from error text. Untested keys never leave
// this module; only keys that answered HTTP 2xx are returned as `working`, so
// the extension can save them to its vault when the user asks.

import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { homedir, userInfo } from "node:os";
import { scanRoots, parseTargets, runRemoteScan, expandCidr, localSubnets, sweepHosts } from "../agent/trust5-scan.mjs";
import { testCandidates, summarizeTested } from "../agent/trust5-keycheck.mjs";
import { getPcRoots } from "./pc-roots.mjs";

// Whole-PC scan shares the same limits as provider discovery so it always
// finishes and reports how far it got.
const PC_LIMITS = { maxFiles: 15_000, maxDirs: 25_000, maxMs: 45_000 };

const MAX_ROOTS = 20;
const MAX_TARGETS = 20;
export const MAX_NETWORK_HOSTS = 25;
export const MAX_NETWORK_CIDRS = 8;

export class ScannerInputError extends Error {
  constructor(message) {
    super(message);
    this.name = "ScannerInputError";
    this.status = 400;
    this.code = "bad_request";
  }
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function expandHome(p) {
  const s = String(p);
  if (s === "~") return homedir();
  if (s.startsWith("~/") || s.startsWith("~\\")) return join(homedir(), s.slice(2));
  return s;
}

/**
 * Find servers on the local network that accept SSH, so they can be scanned
 * without typing each one. Only probes port 22 on the subnets this computer is
 * attached to (or explicit subnets) and builds key-login targets. No password
 * guessing: ssh runs in BatchMode with the account's own keys.
 */
export async function detectNetworkTargets({
  subnets = null,
  extraCidrs = [],
  userName = "",
  sweep = sweepHosts,
  expand = expandCidr,
  localNets = localSubnets,
  maxHosts = MAX_NETWORK_HOSTS,
} = {}) {
  let user = String(userName || "").trim();
  if (!user) {
    try { user = String(userInfo().username || "").trim(); } catch { /* no user info */ }
  }
  if (!user) return [];
  const base = Array.isArray(subnets) && subnets.length ? subnets : localNets();
  const cidrs = [...new Set([...(base || []), ...(Array.isArray(extraCidrs) ? extraCidrs : [])])];
  const targets = [];
  const seen = new Set();
  for (const cidr of cidrs || []) {
    const ips = expand(cidr);
    if (!ips.length) continue;
    let found = [];
    try {
      found = await sweep(ips, { ports: [22], banner: false, concurrency: 128 });
    } catch {
      continue;
    }
    for (const h of found || []) {
      const host = String((h && (h.ip || h.host)) || "").trim();
      if (!host || seen.has(host)) continue;
      if (!(Array.isArray(h.ports) && h.ports.includes(22))) continue;
      seen.add(host);
      targets.push({ name: host, host, user, port: 22, keyPath: "", password: "", paths: ["$HOME"], shell: "posix" });
      if (targets.length >= maxHosts) return targets;
    }
  }
  return targets;
}

/**
 * Validate and normalise the request body. Throws ScannerInputError (status
 * 400) with a plain message that never includes a password.
 */
export async function normalizeScannerInput(input = {}) {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const rawRoots = raw.roots === undefined || raw.roots === null ? [] : raw.roots;
  const rawTargets = raw.targets === undefined || raw.targets === null ? [] : raw.targets;

  if (!Array.isArray(rawRoots)) throw new ScannerInputError("roots must be a list of folder paths.");
  if (!Array.isArray(rawTargets)) throw new ScannerInputError("targets must be a list of machines.");
  if (rawRoots.length > MAX_ROOTS) throw new ScannerInputError(`Too many local folders (max ${MAX_ROOTS}).`);
  if (rawTargets.length > MAX_TARGETS) throw new ScannerInputError(`Too many remote targets (max ${MAX_TARGETS}).`);
  const scanPc = raw.scanPc === true || raw.scanPc === "true";
  const autoNetwork = raw.autoNetwork === true || raw.autoNetwork === "true";
  if (!rawRoots.length && !rawTargets.length && !scanPc && !autoNetwork) {
    throw new ScannerInputError("Add at least one local folder or one remote target to scan, or press Scan all PC.");
  }
  // Optional extra network ranges for the SSH discovery sweep. Each range is
  // checked here so a huge or malformed range never reaches the network code.
  const rawCidrs = raw.networkCidrs === undefined || raw.networkCidrs === null ? [] : raw.networkCidrs;
  if (!Array.isArray(rawCidrs)) throw new ScannerInputError("networkCidrs must be a list of network ranges like 192.168.1.0/24.");
  if (rawCidrs.length > MAX_NETWORK_CIDRS) throw new ScannerInputError(`Too many network ranges (max ${MAX_NETWORK_CIDRS}).`);
  const networkCidrs = [];
  for (const item of rawCidrs) {
    const text = typeof item === "string" ? item.trim() : "";
    if (!text || !/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(text) || !expandCidr(text).length) {
      throw new ScannerInputError(`Network range ${String(item).slice(0, 40) || "(empty)"} is not valid or is larger than 4096 addresses (use a /20 or smaller range, for example 192.168.1.0/24).`);
    }
    if (!networkCidrs.includes(text)) networkCidrs.push(text);
  }

  const roots = [];
  for (let i = 0; i < rawRoots.length; i++) {
    const original = rawRoots[i];
    if (typeof original !== "string" || !original.trim()) {
      throw new ScannerInputError(`Local folder ${i + 1} must be a non-empty path.`);
    }
    if (original.includes("\0")) throw new ScannerInputError(`Local folder ${i + 1} has an invalid character.`);
    const expanded = expandHome(original.trim());
    if (!isAbsolute(expanded)) {
      throw new ScannerInputError(`Local folder ${i + 1} must be a full path (for example /home/you/Documents or C:\\Users\\you).`);
    }
    let info;
    try {
      info = await stat(expanded);
    } catch {
      throw new ScannerInputError(`Local folder ${i + 1} does not exist: ${expanded}`);
    }
    if (!info.isDirectory()) {
      throw new ScannerInputError(`Local folder ${i + 1} is not a folder: ${expanded}`);
    }
    if (!roots.includes(expanded)) roots.push(expanded);
  }

  let targets = [];
  if (rawTargets.length) {
    try {
      targets = parseTargets(rawTargets);
    } catch (e) {
      // parseTargets messages name the target index, host or user. Never echo
      // raw target objects here, because they can contain passwords.
      throw new ScannerInputError(String((e && e.message) || "Targets are invalid."));
    }
  }

  return {
    roots,
    targets,
    scanPc,
    autoNetwork,
    networkCidrs,
    test: raw.test !== false,
    delayMs: clampNumber(raw.delayMs, 0, 5000, 150),
    timeoutMs: clampNumber(raw.timeoutMs, 1000, 60000, 12000),
  };
}

function mergeCandidates(acc, list) {
  for (const c of list || []) {
    if (!c || !c.value) continue;
    let e = acc.get(c.value);
    if (!e) {
      e = { value: c.value, providers: [], varNames: [], hits: 0, sources: [] };
      acc.set(c.value, e);
    }
    for (const p of c.providers || []) if (!e.providers.includes(p)) e.providers.push(p);
    for (const n of c.varNames || []) if (!e.varNames.includes(n)) e.varNames.push(n);
    for (const s of c.sources || []) if (!e.sources.includes(s)) e.sources.push(s);
    e.hits += Number(c.hits) || 0;
  }
}

function cleanErrorText(err, passwords) {
  let text = String((err && err.message) || err || "Remote scan failed");
  for (const pw of passwords) {
    if (pw) text = text.split(pw).join("[password]");
  }
  return text.split(/\r?\n/)[0].slice(0, 200);
}

/**
 * Run one scan job. `deps` lets tests replace the disk walk, SSH transport and
 * key-check calls. In production every dependency uses the real modules.
 */
export async function runScannerJob(input = {}, deps = {}) {
  const { roots, targets, scanPc, autoNetwork, networkCidrs, test, delayMs, timeoutMs } = await normalizeScannerInput(input);

  const scanLocal = deps.scanLocal || ((list, opts) => scanRoots(list, opts || {}));
  const runRemote = deps.runRemote || ((target, opts) => runRemoteScan(target, opts));
  const testKeys = deps.testKeys || ((list, opts) => testCandidates(list, { ...opts, includeDetails: true }));
  const endpoints = deps.endpoints || {};
  const sshBin = deps.sshBin || "ssh";
  const passwords = targets.map((t) => t.password).filter(Boolean);
  const started = Date.now();

  const merged = new Map();
  let filesRead = 0;
  let dirsScanned = 0;
  let truncated = false;
  let stopReason = null;
  let pcRoots = [];
  const remoteErrors = [];
  const warnings = [];
  const networkHosts = [];

  // Auto-discover SSH servers on this network (own network only, SSH port 22)
  // and add them to the scan targets. A failure here is a warning, not a stop.
  if (autoNetwork) {
    try {
      const discover = deps.discoverNetwork || detectNetworkTargets;
      const found = await discover({ userName: deps.userName, extraCidrs: networkCidrs });
      for (const t of Array.isArray(found) ? found : []) {
        if (!t || !t.host || !t.user) continue;
        if (targets.some((x) => x.host === t.host && Number(x.port || 22) === Number(t.port || 22))) continue;
        if (targets.length >= MAX_TARGETS) break;
        targets.push(t);
        networkHosts.push(`${t.user}@${t.host}`);
      }
      if (!networkHosts.length) warnings.push("No SSH servers answered on your local network.");
    } catch (e) {
      warnings.push(`Network discovery failed: ${String((e && e.message) || e).slice(0, 120)}`);
    }
  }

  let localRoots = [...roots];
  if (scanPc) {
    const found = Array.isArray(deps.pcRoots) && deps.pcRoots.length
      ? deps.pcRoots.map((r) => (typeof r === "string" ? { path: r, label: r, kind: "folder" } : r)).filter((r) => r && r.path)
      : getPcRoots({ platform: deps.platform, homeDir: deps.homeDir, env: deps.env, listDrives: deps.listDrives, isDir: deps.isDir });
    pcRoots = found.map((r) => ({ path: r.path, label: r.label || r.path, kind: r.kind || "folder" }));
    // Scan the home folder first so user files get the shared whole-PC budget
    // before large drive roots do.
    const ordered = [...pcRoots].sort((a, b) => (a.kind === "home" ? 0 : 1) - (b.kind === "home" ? 0 : 1));
    for (const r of ordered) if (!localRoots.includes(r.path)) localRoots.push(r.path);
    if (!pcRoots.length) warnings.push("No local drives or home folder could be found to scan.");
  }

  if (localRoots.length) {
    let local = null;
    try {
      if (scanPc && deps.scanLocal) {
        // A test can replace the walk, but still gets the whole-PC limits.
        local = await scanLocal(localRoots, { ...PC_LIMITS, skipSystem: true });
      } else if (scanPc) {
        local = await scanRoots(localRoots, { ...PC_LIMITS, skipSystem: true, ...(deps.pcLimits || {}) });
      } else {
        local = await scanLocal(localRoots);
      }
    } catch (e) {
      // Explicit folders keep the honest hard failure (clean 500 from the
      // service). A whole-PC scan reports a warning so one bad drive does not
      // lose the rest of the results.
      if (!scanPc) throw e;
      warnings.push(`Could not scan local folders: ${String((e && e.message) || e).slice(0, 120)}`);
    }
    if (local) {
      filesRead += Number(local.filesRead) || 0;
      dirsScanned += Number(local.dirsScanned) || 0;
      if (local.truncated) { truncated = true; stopReason = local.stopReason || "limit"; }
      mergeCandidates(merged, local.candidates || []);
    }
  }
  if (truncated) {
    warnings.push(`Stopped early after ${filesRead} files (${stopReason} limit). The scan is partial; list a smaller folder to go deeper.`);
  }

  for (const target of targets) {
    const label = `${target.user}@${target.host}`;
    try {
      const res = await runRemote(target, { sshBin });
      if (res && res.ok === false) throw new Error((res && res.error) || "Remote scan failed");
      filesRead += Number(res && res.filesRead) || 0;
      mergeCandidates(merged, (res && res.candidates) || []);
    } catch (e) {
      remoteErrors.push({ target: label, error: cleanErrorText(e, passwords) });
    }
  }

  const candidates = [...merged.values()];
  const base = {
    ok: true,
    filesRead,
    dirsScanned,
    scanned: candidates.length,
    scanPc,
    autoNetwork,
    networkCidrs,
    networkHosts,
    pcRoots,
    truncated,
    stopReason,
    warnings,
    remoteErrors,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };

  if (!test) {
    return {
      ...base,
      tested: false,
      summary: null,
      working: [],
      candidates: [],
      note: "Keys were not tested. Run again with test on to keep working keys.",
    };
  }

  const testOpts = { delayMs, timeoutMs, endpoints };
  if (typeof deps.sleep === "function") testOpts.sleep = deps.sleep;
  const tested = await testKeys(candidates, testOpts);
  const working = tested
    .filter((c) => c && c.status === "working")
    .map((c) => ({
      value: c.value,
      providerTested: c.providerTested || null,
      providers: c.providers || [],
      sources: c.sources || [],
      varNames: c.varNames || [],
      httpStatus: c.httpStatus || 200,
      models: Array.isArray(c.models) ? c.models : [],
      latencyMs: Number(c.latencyMs) || 0,
      detail: c.detail || "",
      checkedAt: c.checkedAt || new Date().toISOString(),
    }));

  return {
    ...base,
    tested: true,
    summary: summarizeTested(tested),
    working,
  };
}

export { MAX_ROOTS, MAX_TARGETS };
