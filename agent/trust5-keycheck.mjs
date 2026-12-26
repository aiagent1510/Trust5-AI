#!/usr/bin/env node
// Trust5 key checker — tests discovered API keys against their provider and
// builds files the Trust5 extension can import.
//
// Dependency-free (Node 18+). Run by trust5-scan.mjs or on its own:
//   node trust5-keycheck.mjs trust5-keys.json --out trust5-live-keys.json
//   node trust5-keycheck.mjs trust5-keys.json --vault trust5-vault-backup.json
//
// Only keys whose provider answers 2xx are written as live. A 429 is reported
// as rate_limited but is not saved, because the key is not proven live.
// Nothing here prints a full key.

import { readFile as fsReadFile, writeFile as fsWriteFile } from "node:fs/promises";
import { basename } from "node:path";
import { randomUUID as nodeRandomUUID } from "node:crypto";
import process from "node:process";
import { isChatModel } from "../src/common/chat-model.js";

// Provider id -> read-only probe endpoint. All use GET.
// `header` says where the key goes: Authorization Bearer, x-api-key (Anthropic),
// x-goog-api-key, or a ?key= query parameter.
export const KEY_ENDPOINTS = {
  openai: { label: "OpenAI", url: "https://api.openai.com/v1/models", header: "bearer", method: "GET" },
  anthropic: {
    label: "Anthropic",
    url: "https://api.anthropic.com/v1/models",
    header: "x-api-key",
    method: "GET",
    extraHeaders: { "anthropic-version": "2023-06-01" },
  },
  openrouter: { label: "OpenRouter", url: "https://openrouter.ai/api/v1/key", header: "bearer", method: "GET" },
  groq: { label: "Groq", url: "https://api.groq.com/openai/v1/models", header: "bearer", method: "GET" },
  google: {
    label: "Google Gemini",
    url: "https://generativelanguage.googleapis.com/v1beta/models",
    header: "query",
    method: "GET",
  },
  huggingface: { label: "Hugging Face", url: "https://huggingface.co/api/whoami-v2", header: "bearer", method: "GET" },
  xai: { label: "xAI", url: "https://api.x.ai/v1/models", header: "bearer", method: "GET" },
  nvidia: { label: "NVIDIA NIM", url: "https://integrate.api.nvidia.com/v1/models", header: "bearer", method: "GET" },
  together: { label: "Together AI", url: "https://api.together.xyz/v1/models", header: "bearer", method: "GET" },
  cerebras: { label: "Cerebras", url: "https://api.cerebras.ai/v1/models", header: "bearer", method: "GET" },
  replicate: { label: "Replicate", url: "https://api.replicate.com/v1/account", header: "bearer", method: "GET" },
  "github-models": { label: "GitHub Models", url: "https://api.github.com/user", header: "bearer", method: "GET" },
  deepseek: { label: "DeepSeek", url: "https://api.deepseek.com/models", header: "bearer", method: "GET" },
  mistral: { label: "Mistral", url: "https://api.mistral.ai/v1/models", header: "bearer", method: "GET" },
  cohere: { label: "Cohere", url: "https://api.cohere.com/v1/models", header: "bearer", method: "GET" },
  fireworks: {
    label: "Fireworks AI",
    url: "https://api.fireworks.ai/inference/v1/models",
    header: "bearer",
    method: "GET",
  },
  deepinfra: { label: "DeepInfra", url: "https://api.deepinfra.com/v1/openai/models", header: "bearer", method: "GET" },
  sambanova: { label: "SambaNova", url: "https://api.sambanova.ai/v1/models", header: "bearer", method: "GET" },
  nebius: { label: "Nebius", url: "https://api.studio.nebius.ai/v1/models", header: "bearer", method: "GET" },
  venice: { label: "Venice AI", url: "https://api.venice.ai/api/v1/models", header: "bearer", method: "GET" },
  "qwen-cn": {
    label: "Qwen (DashScope)",
    url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models",
    header: "bearer",
    method: "GET",
  },
  "moonshot-intl": { label: "Moonshot", url: "https://api.moonshot.ai/v1/models", header: "bearer", method: "GET" },
};

/** Map an HTTP status to a test verdict. */
export function classifyKeyStatus(httpStatus) {
  const s = Number(httpStatus);
  if (s >= 200 && s < 300) return "working";
  if (s === 429) return "rate_limited";
  if (s === 401 || s === 403) return "rejected";
  return "error";
}

/** Build the GET request for one provider endpoint and one key. */
export function buildProbeRequest(candidate, providerId, endpoint) {
  const key = String((candidate && candidate.value) || "");
  const ep = endpoint || KEY_ENDPOINTS[providerId];
  if (!ep || !ep.url) throw new Error(`No endpoint for provider: ${providerId}`);
  const headers = { Accept: "application/json", ...(ep.extraHeaders || {}) };
  let url = String(ep.url);
  const header = ep.header || "bearer";
  if (header === "bearer") headers.Authorization = `Bearer ${key}`;
  else if (header === "x-api-key") headers["x-api-key"] = key;
  else if (header === "x-goog-api-key") headers["x-goog-api-key"] = key;
  else if (header === "query") {
    const parts = url.split("?");
    const query = parts[1] ? `${parts[1]}&` : "";
    url = `${parts[0]}?${query}key=${encodeURIComponent(key)}`;
  } else if (header === "raw") {
    headers.Authorization = key;
  } else {
    throw new Error(`Unknown header style: ${header}`);
  }
  return { url, headers };
}

function safeDetail(text, key) {
  let s = String(text || "");
  const k = String(key || "");
  if (k.length >= 4) s = s.split(k).join("[key]");
  s = s.replace(/\s+/g, " ").trim();
  return s.slice(0, 160);
}

function isoFrom(now) {
  try {
    const v = typeof now === "function" ? now() : now;
    return new Date(v).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function authLabel(header) {
  if (header === "bearer") return "Bearer";
  if (header === "x-api-key") return "x-api-key";
  if (header === "query") return "API key query";
  if (header === "raw") return "Authorization";
  return null;
}

function modelIdsFromBody(body) {
  const raw = Array.isArray(body && body.data) ? body.data : Array.isArray(body && body.models) ? body.models : [];
  const out = [];
  for (const item of raw) {
    // Google lists the methods each model supports. Skip models that cannot
    // generate content at all (embeddings and similar).
    const methods = item && Array.isArray(item.supportedGenerationMethods) ? item.supportedGenerationMethods : null;
    if (methods && !methods.includes("generateContent")) continue;
    const id = typeof item === "string" ? item : item && (item.id || item.name);
    if (!id) continue;
    const clean = String(id).replace(/^models\//, "");
    // TTS, image, audio and embedding models answer /models but reject normal
    // text chat. Do not save them as chat model choices.
    if (clean && isChatModel(clean) && !out.includes(clean)) out.push(clean);
    if (out.length >= 50) break;
  }
  return out;
}

/**
 * Probe one candidate key and return everything the inventory needs: status,
 * latency, auth style and discovered model ids. Never throws and never puts
 * the key in detail. Only 2xx is working; 429 is reported but not live.
 */
export async function probeKeyCandidate(
  candidate,
  { fetchImpl = globalThis.fetch, endpoints = {}, timeoutMs = 12000, fallbackProvider = "openai", now = () => new Date() } = {},
) {
  const merged = { ...KEY_ENDPOINTS, ...(endpoints || {}) };
  const value = String((candidate && candidate.value) || "");
  const base = { ...(candidate || {}) };
  const checkedAt = isoFrom(now);
  const skipped = (detail) => ({
    ...base, status: "skipped", live: false, httpStatus: 0, providerTested: null,
    checkedAt, detail, latencyMs: 0, models: [], auth: null,
  });

  const declared = Array.isArray(candidate && candidate.providers) ? candidate.providers : [];
  let providers = declared.filter((p) => p && merged[p] && merged[p].url);
  if (!providers.length && fallbackProvider && merged[fallbackProvider] && merged[fallbackProvider].url) {
    providers = [fallbackProvider];
  }
  if (!providers.length) return skipped("no known test endpoint");
  if (!value) return skipped("empty key");

  let last = null;
  for (const providerId of providers) {
    const endpoint = merged[providerId];
    const auth = authLabel(endpoint.header || "bearer");
    let req;
    try {
      req = buildProbeRequest(candidate, providerId, endpoint);
    } catch (e) {
      last = { ...base, status: "error", live: false, httpStatus: 0, providerTested: providerId, checkedAt, detail: safeDetail(e.message, value), latencyMs: 0, models: [], auth };
      break;
    }
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try { controller.abort(); } catch { /* ignore */ }
    }, Math.max(1, Number(timeoutMs) || 12000));
    try {
      const res = await fetchImpl(req.url, { method: endpoint.method || "GET", headers: req.headers, signal: controller.signal });
      clearTimeout(timer);
      const latencyMs = Math.max(0, Date.now() - started);
      const httpStatus = Number(res && res.status) || 0;
      const statusText = (res && res.statusText) || "";
      const verdict = classifyKeyStatus(httpStatus);
      if (verdict === "working") {
        let detail = `${httpStatus} ${statusText}`.trim();
        let models = [];
        try {
          const body = await res.json();
          models = modelIdsFromBody(body);
          if (models.length) detail += ` · ${models.length} model${models.length === 1 ? "" : "s"}`;
        } catch { /* body may be empty or not JSON */ }
        return { ...base, status: "working", live: true, httpStatus, providerTested: providerId, checkedAt, detail: safeDetail(detail, value), latencyMs, models, auth };
      }
      const detail = safeDetail(`${httpStatus} ${statusText}`.trim() || `HTTP ${httpStatus}`, value);
      last = { ...base, status: verdict, live: false, httpStatus, providerTested: providerId, checkedAt, detail, latencyMs, models: [], auth };
      // A rejected key on one provider may belong to another declared provider.
      if (verdict === "rejected") continue;
      // 429, 5xx or other HTTP errors stop here.
      break;
    } catch (e) {
      clearTimeout(timer);
      const latencyMs = Math.max(0, Date.now() - started);
      const msg = e && e.name === "AbortError" ? `timed out after ${timeoutMs}ms` : (e && e.message) || String(e);
      last = { ...base, status: "error", live: false, httpStatus: 0, providerTested: providerId, checkedAt, detail: safeDetail(msg, value), latencyMs, models: [], auth };
      break;
    }
  }
  return last || skipped("no endpoint tried");
}

/**
 * Test one candidate key. Never throws. Returns the candidate plus:
 * status (working | rate_limited | rejected | error | skipped), live (boolean),
 * httpStatus, providerTested, checkedAt, detail (safe text, never the key).
 */
export async function testKeyCandidate(candidate, opts = {}) {
  const full = await probeKeyCandidate(candidate, opts);
  const { latencyMs, models, auth, ...basic } = full;
  return basic;
}

/** Test a list one at a time, with a small gap between probes. */
export async function testCandidates(
  candidates,
  { delayMs = 150, onProgress = null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), includeDetails = false, ...opts } = {},
) {
  const list = Array.isArray(candidates) ? candidates : [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    // includeDetails keeps models, latency and auth style (used by the local
    // service so auto-added provider cards get usable model ids).
    const result = includeDetails ? await probeKeyCandidate(list[i], opts) : await testKeyCandidate(list[i], opts);
    out.push(result);
    if (typeof onProgress === "function") {
      try { onProgress(result, i + 1, list.length); } catch { /* progress hooks never break a test run */ }
    }
    if (i < list.length - 1 && Number(delayMs) > 0) await sleep(Number(delayMs));
  }
  return out;
}

/** Count the verdicts. */
export function summarizeTested(tested) {
  const list = Array.isArray(tested) ? tested : [];
  const summary = { total: list.length, working: 0, rateLimited: 0, rejected: 0, error: 0, skipped: 0 };
  for (const c of list) {
    if (c?.status === "working") summary.working++;
    else if (c?.status === "rate_limited") summary.rateLimited++;
    else if (c?.status === "rejected") summary.rejected++;
    else if (c?.status === "skipped") summary.skipped++;
    else summary.error++;
  }
  return summary;
}

/** A scan-shaped result that keeps only keys that answered 2xx. */
export function buildLiveScan(scanResult, tested, { now = new Date() } = {}) {
  const list = Array.isArray(tested) ? tested : [];
  return {
    ...(scanResult || {}),
    testedAt: isoFrom(now),
    summary: summarizeTested(list),
    candidates: list.filter((c) => c && c.status === "working"),
  };
}

/** Turn working tested candidates into Trust5 vault rows. */
export function vaultKeyRows(tested, { now = () => Date.now(), randomUUID = () => nodeRandomUUID() } = {}) {
  const list = Array.isArray(tested) ? tested : [];
  return list
    .filter((c) => c && c.status === "working" && c.value)
    .map((c) => {
      const providerId = c.providerTested || (Array.isArray(c.providers) && c.providers[0]) || null;
      return {
        id: randomUUID(),
        value: c.value,
        providerId,
        sources: Array.isArray(c.sources) ? c.sources : [],
        addedAt: now(),
        lastTest: { catId: providerId, result: { ok: true, status: Number(c.httpStatus) || 200, models: [] } },
      };
    });
}

/**
 * Create or merge a Trust5 vault backup file with the working keys.
 * Returns { path, added, total }.
 */
export async function writeVaultBackup(
  vaultPath,
  tested,
  { readFile = fsReadFile, writeFile = fsWriteFile, now = () => Date.now(), randomUUID = () => nodeRandomUUID() } = {},
) {
  let keys = [];
  let raw = null;
  try {
    raw = await readFile(vaultPath, "utf8");
  } catch (e) {
    if (!e || e.code !== "ENOENT") throw e;
  }
  if (raw !== null && raw !== undefined) {
    let parsed;
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      throw new Error("Existing vault file is not a Trust5 vault backup.");
    }
    if (Array.isArray(parsed)) keys = parsed;
    else if (parsed && typeof parsed === "object" && Array.isArray(parsed.keys) && (parsed.tool === "trust5-vault" || parsed.tool === undefined)) {
      keys = parsed.keys;
    } else {
      throw new Error("Existing vault file is not a Trust5 vault backup.");
    }
  }
  const have = new Set(keys.map((k) => k && k.value).filter(Boolean));
  const rows = vaultKeyRows(tested, { now, randomUUID });
  let added = 0;
  for (const row of rows) {
    if (have.has(row.value)) continue;
    keys.push(row);
    have.add(row.value);
    added++;
  }
  const payload = {
    tool: "trust5-vault",
    version: 1,
    exportedAt: isoFrom(now),
    keys,
  };
  await writeFile(vaultPath, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
  return { path: vaultPath, added, total: keys.length };
}

// ---------------------------------------------------------------------------
// Command line: test a trust5-keys.json file on its own.
// ---------------------------------------------------------------------------

function mask(value) {
  const s = String(value || "");
  if (s.length <= 10) return "••••";
  return `${s.slice(0, 5)}…${s.slice(-4)}`;
}

async function main(argv = process.argv.slice(2)) {
  let scanPath = null;
  let outPath = "trust5-live-keys.json";
  let vaultPath = null;
  let endpointsPath = null;
  let delayMs = 150;
  let timeoutMs = 12000;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") outPath = argv[++i];
    else if (a === "--vault") vaultPath = argv[++i];
    else if (a === "--endpoints") endpointsPath = argv[++i];
    else if (a === "--delay") delayMs = Number(argv[++i]);
    else if (a === "--timeout") timeoutMs = Number(argv[++i]);
    else if (a === "--help" || a === "-h") {
      console.log("Usage: node trust5-keycheck.mjs scan.json [--out live.json] [--vault vault.json] [--endpoints overrides.json] [--delay ms] [--timeout ms]");
      return 0;
    } else if (a.startsWith("--")) throw new Error(`Unknown option: ${a}`);
    else scanPath = a;
  }
  if (!scanPath) throw new Error("Missing scan file. Usage: node trust5-keycheck.mjs scan.json --out live.json");
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error("--delay must be a number of milliseconds, 0 or more.");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("--timeout must be a positive number of milliseconds.");

  let scan;
  try {
    scan = JSON.parse(await fsReadFile(scanPath, "utf8"));
  } catch (e) {
    throw new Error(`Could not read scan file ${scanPath}: ${e.message}`);
  }
  if (!scan || !Array.isArray(scan.candidates)) throw new Error("Scan file has no candidates array.");
  let endpoints = {};
  if (endpointsPath) {
    try {
      endpoints = JSON.parse(await fsReadFile(endpointsPath, "utf8"));
    } catch (e) {
      throw new Error(`Could not read endpoints file ${endpointsPath}: ${e.message}`);
    }
    if (!endpoints || typeof endpoints !== "object" || Array.isArray(endpoints)) {
      throw new Error("Endpoints file must be a JSON object keyed by provider id.");
    }
  }

  console.log(`Testing ${scan.candidates.length} candidate${scan.candidates.length === 1 ? "" : "s"}…`);
  const tested = await testCandidates(scan.candidates, {
    delayMs,
    timeoutMs,
    endpoints,
    onProgress: (r, n, total) => {
      process.stdout.write(`  ${n}/${total} ${r.providerTested || "?"} ${r.status}${r.httpStatus ? ` (${r.httpStatus})` : ""}\n`);
    },
  });
  const live = buildLiveScan(scan, tested);
  await fsWriteFile(outPath, JSON.stringify(live, null, 2), { encoding: "utf8", mode: 0o600 });
  const s = live.summary;
  console.log(`\nDone: ${s.working} working, ${s.rateLimited} rate limited, ${s.rejected} rejected, ${s.error} errors, ${s.skipped} skipped.`);
  for (const c of live.candidates) console.log(`  live: ${mask(c.value)} (${c.providerTested})`);
  console.log(`Wrote ${outPath} with only the working keys.`);
  if (vaultPath) {
    const v = await writeVaultBackup(vaultPath, tested);
    console.log(`Vault ${vaultPath}: added ${v.added} key${v.added === 1 ? "" : "s"}, now holds ${v.total}.`);
  }
  return 0;
}

const invoked = process.argv[1] ? basename(process.argv[1]) : "";
if (invoked === "trust5-keycheck.mjs") {
  main().then((code) => process.exit(code || 0)).catch((e) => {
    console.error(`Key check failed: ${e && e.message ? e.message : e}`);
    process.exit(1);
  });
}
