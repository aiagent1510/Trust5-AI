// API and provider discovery. Scans only approved locations and recognised
// formats, masks every secret before it is returned, validates candidates
// against the provider's own endpoint and keeps invalid keys inactive.
// Never reads browser password stores, password databases or unrelated files.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { maskSecret } from "./credentials.mjs";

export const ENV_PROVIDERS = Object.freeze([
  { id: "openai", name: "OpenAI", env: ["OPENAI_API_KEY"], baseUrl: "https://api.openai.com/v1" },
  { id: "anthropic", name: "Anthropic", env: ["ANTHROPIC_API_KEY"], baseUrl: "https://api.anthropic.com/v1", apiStyle: "anthropic" },
  { id: "google", name: "Google Gemini", env: ["GEMINI_API_KEY", "GOOGLE_API_KEY"], baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { id: "groq", name: "Groq", env: ["GROQ_API_KEY"], baseUrl: "https://api.groq.com/openai/v1" },
  { id: "openrouter", name: "OpenRouter", env: ["OPENROUTER_API_KEY"], baseUrl: "https://openrouter.ai/api/v1" },
  { id: "together", name: "Together AI", env: ["TOGETHER_API_KEY", "TOGETHERAI_API_KEY"], baseUrl: "https://api.together.xyz/v1" },
  { id: "fireworks", name: "Fireworks AI", env: ["FIREWORKS_API_KEY"], baseUrl: "https://api.fireworks.ai/inference/v1" },
  { id: "deepseek", name: "DeepSeek", env: ["DEEPSEEK_API_KEY"], baseUrl: "https://api.deepseek.com/v1" },
  { id: "mistral", name: "Mistral", env: ["MISTRAL_API_KEY"], baseUrl: "https://api.mistral.ai/v1" },
  { id: "cohere", name: "Cohere", env: ["COHERE_API_KEY", "CO_API_KEY"], baseUrl: "https://api.cohere.ai/compatibility/v1" },
  { id: "huggingface", name: "Hugging Face", env: ["HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HUGGINGFACEHUB_API_TOKEN"], baseUrl: "https://router.huggingface.co/v1" },
  { id: "perplexity", name: "Perplexity", env: ["PERPLEXITY_API_KEY", "PPLX_API_KEY"], baseUrl: "https://api.perplexity.ai" },
  { id: "cerebras", name: "Cerebras", env: ["CEREBRAS_API_KEY"], baseUrl: "https://api.cerebras.ai/v1" },
  { id: "sambanova", name: "SambaNova", env: ["SAMBANOVA_API_KEY"], baseUrl: "https://api.sambanova.ai/v1" },
  { id: "xai", name: "xAI", env: ["XAI_API_KEY"], baseUrl: "https://api.x.ai/v1" },
  { id: "azure-openai", name: "Azure OpenAI", env: ["AZURE_OPENAI_API_KEY"], baseUrl: "", apiStyle: "openai", needsEndpoint: true },
]);

export const CUSTOM_ENDPOINT_VARS = Object.freeze(["OPENAI_BASE_URL", "OPENAI_API_BASE", "AZURE_OPENAI_ENDPOINT", "OLLAMA_HOST", "LMSTUDIO_BASE_URL"]);

export const APPROVED_FILENAMES = Object.freeze([
  ".env", ".env.local", ".env.development",
  "openai.json", "config.json", "providers.json", "ai.json", "settings.json",
  "config.yaml", "config.yml", "providers.yaml", "providers.yml",
  "config.toml", "providers.toml",
  "credentials.json", "secrets.json",
]);

export const APPROVED_CLI_CONFIGS = Object.freeze([
  ".openai/config.json", ".config/openai/config.json",
  ".config/anthropic/config.json", ".config/gh/hosts.yml",
  ".continue/config.json", ".continue/config.yaml",
  ".aider.conf.yml", ".aider.conf.yaml", ".aider.model.settings.yml",
  ".config/llm/config.json", ".config/openrouter/config.json",
  ".config/groq/config.json", ".config/mistral/config.json",
]);

const FORBIDDEN_NAME_RE = /(login data|login data for account|web data|cookies|key[34]\.db|logins\.json|signons\.sqlite|places\.sqlite|.*\.kdbx|.*\.keychain|wallet\.dat|id_rsa$|id_ed25519$)/i;
const FORBIDDEN_DIR_RE = /(google[\\/]chrome[\\/]user data|chromium[\\/]user data|mozilla[\\/]firefox|microsoft[\\/]edge[\\/]user data|\.ssh$|bitwarden|1password|keepass)/i;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".cache", "AppData", "Windows", "Program Files", "Program Files (x86)"]);
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 400;

export function isForbiddenPath(path) {
  const p = String(path || "").replace(/\\/g, "/");
  const base = p.split("/").pop() || "";
  if (FORBIDDEN_NAME_RE.test(base)) return true;
  if (FORBIDDEN_DIR_RE.test(p)) return true;
  return false;
}

/** Parse dotenv text into key/value pairs. Quotes are removed. */
export function parseEnvText(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value && !value.startsWith("#")) out[m[1]] = value;
  }
  return out;
}

function flattenJson(obj, out = {}, keyHint = "") {
  if (!obj || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = k;
    if (typeof v === "string" || typeof v === "number") {
      out[key] = String(v);
      if (keyHint) out[`${keyHint}.${key}`] = String(v);
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      flattenJson(v, out, key);
    }
  }
  return out;
}

/** Minimal key/value scanner for YAML, YML and TOML. Not a full parser. */
export function parseLooseKeyValues(text) {
  const out = {};
  let parent = "";
  for (const line of String(text || "").split(/\r?\n/)) {
    const section = /^([A-Za-z_][A-Za-z0-9_.-]*)\s*:\s*(?:#.*)?$/.exec(line);
    if (section) { parent = section[1]; continue; }
    const m = /^\s*["']?([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*[:=]\s*["']?([^"'#\r\n]+?)["']?\s*(?:#.*)?$/.exec(line);
    if (!m) continue;
    out[m[1]] = m[2].trim();
    if (parent) out[`${parent}.${m[1]}`] = m[2].trim();
  }
  return out;
}

export function parseConfigFile(path) {
  if (isForbiddenPath(path)) return {};
  let text;
  try {
    if (statSync(path).size > MAX_FILE_BYTES) return {};
    text = readFileSync(path, "utf8");
  } catch { return {}; }
  const name = basename(path).toLowerCase();
  const ext = name.split(".").pop();
  if (name === ".env" || name.startsWith(".env.") || ext === "env") return parseEnvText(text);
  if (ext === "json") {
    try { return flattenJson(JSON.parse(text)); } catch { return {}; }
  }
  if (ext === "yaml" || ext === "yml" || ext === "toml") return parseLooseKeyValues(text);
  return parseEnvText(text);
}

const PROVIDER_ALIASES = Object.freeze({
  openai: "openai", anthropic: "anthropic", claude: "anthropic", google: "google", gemini: "google",
  groq: "groq", openrouter: "openrouter", together: "together", togetherai: "together", fireworks: "fireworks",
  deepseek: "deepseek", mistral: "mistral", cohere: "cohere", huggingface: "huggingface", hf: "huggingface",
  perplexity: "perplexity", pplx: "perplexity", cerebras: "cerebras", sambanova: "sambanova", xai: "xai",
  azure: "azure-openai", "azure-openai": "azure-openai", azure_openai: "azure-openai",
});

function providerById(id) {
  return ENV_PROVIDERS.find((p) => p.id === id) || null;
}

function classifyKey(key, value) {
  const k = String(key).toUpperCase();
  // Exact environment-variable names first, so AZURE_OPENAI_API_KEY is not
  // mistaken for OPENAI_API_KEY.
  for (const p of ENV_PROVIDERS) {
    for (const envName of p.env) {
      if (k === envName) {
        return { providerId: p.id, name: p.name, baseUrl: p.baseUrl, apiStyle: p.apiStyle || "openai", needsEndpoint: !!p.needsEndpoint, keyName: envName };
      }
    }
  }
  if (/^OPENAI_API_KEY$|^OPENAI_KEY$/.test(k)) return { providerId: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", keyName: k };
  if (/^ANTHROPIC_API_KEY$|^CLAUDE_API_KEY$/.test(k)) return { providerId: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com/v1", apiStyle: "anthropic", keyName: k };
  // Config-file entries such as openrouter.api_key or openai.apiKey.
  const m = /^([A-Za-z0-9_-]+)\.(?:api[_-]?key|apikey|key|token)$/i.exec(String(key));
  if (m) {
    const id = PROVIDER_ALIASES[m[1].toLowerCase()];
    const p = id && providerById(id);
    if (p) return { providerId: p.id, name: p.name, baseUrl: p.baseUrl, apiStyle: p.apiStyle || "openai", needsEndpoint: !!p.needsEndpoint, keyName: key };
  }
  // Custom OpenAI-compatible key names with a matching base URL.
  if (/(API_KEY|TOKEN)$/.test(k) && /^(sk-|gsk_|key-|hf_|xai-)/.test(value)) {
    return { providerId: "", name: "Custom OpenAI-compatible endpoint", baseUrl: "", custom: true, keyName: k };
  }
  return null;
}

/** Collect candidate credential records from env and approved files. */
export function collectCandidates({ env = process.env, approvedFolders = [], homeDir = "" } = {}) {
  const found = [];
  const seen = new Set();
  const add = (key, value, source, extra = {}) => {
    const v = String(value || "").trim();
    if (!v || v.length < 8 || v.length > 4096) return;
    if (/^(your|example|placeholder|changeme|test|dummy|xxx)/i.test(v) && v.length < 20) return;
    const cls = classifyKey(key, v);
    if (!cls) return;
    const fingerprint = createHash("sha256").update(v).digest("hex").slice(0, 16);
    const dedupe = `${cls.providerId || "custom"}:${fingerprint}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    let baseUrl = extra.baseUrl || cls.baseUrl || "";
    if (cls.custom && !baseUrl) baseUrl = env.OPENAI_BASE_URL || env.OPENAI_API_BASE || "";
    if (cls.needsEndpoint) baseUrl = extra.baseUrl || extra.azureEndpoint || env.AZURE_OPENAI_ENDPOINT || "";
    found.push({
      providerId: cls.providerId || "custom-openai",
      providerName: cls.name,
      baseUrl: String(baseUrl || "").replace(/\/+$/, ""),
      apiStyle: cls.apiStyle || "openai",
      keyName: key,
      source,
      masked: maskSecret(v),
      fingerprint,
      secret: v, // internal only; removed before returning to the UI
    });
  };

  // 1. Process environment variables.
  const envBlob = env || {};
  const endpointHints = {};
  for (const name of CUSTOM_ENDPOINT_VARS) if (envBlob[name]) endpointHints[name] = envBlob[name];
  for (const [key, value] of Object.entries(envBlob)) {
    if (CUSTOM_ENDPOINT_VARS.includes(key)) continue;
    add(key, value, `environment variable ${key}`, endpointHints);
  }

  // 2. Approved files in approved folders (or the user's home config files).
  const files = [];
  const addFile = (path) => {
    if (files.length >= MAX_FILES) return;
    if (isForbiddenPath(path) || files.includes(path)) return;
    try { if (statSync(path).isFile()) files.push(path); } catch { /* missing */ }
  };
  if (homeDir) for (const rel of APPROVED_CLI_CONFIGS) addFile(join(homeDir, rel));
  for (const folder of approvedFolders || []) {
    if (!folder || !existsSync(folder) || isForbiddenPath(folder)) continue;
    const stack = [{ dir: folder, depth: 0 }];
    let guard = 0;
    while (stack.length && guard++ < 1000 && files.length < MAX_FILES) {
      const { dir, depth } = stack.pop();
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const ent of entries) {
        const full = join(dir, ent.name);
        if (isForbiddenPath(full)) continue;
        if (ent.isDirectory()) {
          if (depth < 2 && !SKIP_DIRS.has(ent.name) && !ent.name.startsWith(".")) stack.push({ dir: full, depth: depth + 1 });
          continue;
        }
        if (APPROVED_FILENAMES.includes(ent.name) || /^\.env\.(local|development|production)$/i.test(ent.name)) addFile(full);
      }
    }
  }
  for (const path of files) {
    const values = parseConfigFile(path);
    const baseHint = values.OPENAI_BASE_URL || values.OPENAI_API_BASE || values.AZURE_OPENAI_ENDPOINT || "";
    for (const [key, value] of Object.entries(values)) {
      if (CUSTOM_ENDPOINT_VARS.includes(key)) continue;
      add(key, value, `file ${path}`, { baseUrl: baseHint, azureEndpoint: values.AZURE_OPENAI_ENDPOINT || "" });
    }
  }
  return found;
}

/** Validate one candidate key against its provider's models endpoint. */
export async function validateCandidate(candidate, { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const baseUrl = String(candidate.baseUrl || "").replace(/\/+$/, "");
  const testedAt = new Date().toISOString();
  if (!/^https?:\/\//i.test(baseUrl)) {
    return { valid: false, status: "invalid", error: "The provider endpoint is missing or not valid.", models: [], testedAt };
  }
  const isLoopback = /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(baseUrl);
  if (!/^https:/i.test(baseUrl) && !isLoopback) {
    return { valid: false, status: "invalid", error: "Only https endpoints are allowed.", models: [], testedAt };
  }
  const headers = { accept: "application/json" };
  let url;
  if (candidate.apiStyle === "anthropic") {
    headers["x-api-key"] = candidate.secret;
    headers["anthropic-version"] = "2023-06-01";
    url = `${baseUrl}/models`;
  } else if (candidate.providerId === "google") {
    url = `${baseUrl}/models`;
    headers.authorization = `Bearer ${candidate.secret}`;
  } else {
    headers.authorization = `Bearer ${candidate.secret}`;
    url = `${baseUrl}/models`;
  }
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 401 || res.status === 403) {
      return { valid: false, status: "invalid", error: `The provider rejected the key (HTTP ${res.status}).`, models: [], testedAt };
    }
    if (!res.ok) {
      return { valid: false, status: "invalid", error: `The provider returned HTTP ${res.status}.`, models: [], testedAt };
    }
    let body = null;
    try { body = await res.json(); } catch { /* some providers return no JSON */ }
    const models = Array.isArray(body?.data) ? body.data.map((m) => String(m.id || "")).filter(Boolean).slice(0, 200)
      : Array.isArray(body?.models) ? body.models.map((m) => String(m.name || m.id || m.displayName || "")).filter(Boolean).slice(0, 200) : [];
    return { valid: true, status: "valid", error: "", models, testedAt };
  } catch (e) {
    return { valid: false, status: "invalid", error: `The provider could not be reached: ${String(e.message || e).slice(0, 120)}`, models: [], testedAt };
  }
}

/**
 * Run discovery end to end. Returns masked records only. `onValid` receives
 * the record (without the raw secret) so the caller can store it safely.
 */
export async function discoverApiKeys({
  env = process.env,
  approvedFolders = [],
  homeDir = "",
  fetchImpl = globalThis.fetch,
  validate = true,
  existingFingerprints = [],
  timeoutMs = 8000,
} = {}) {
  const candidates = collectCandidates({ env, approvedFolders, homeDir });
  const known = new Set(existingFingerprints);
  const results = [];
  for (const c of candidates) {
    const duplicate = known.has(c.fingerprint);
    const check = validate ? await validateCandidate(c, { fetchImpl, timeoutMs }) : { valid: false, status: "unchecked", error: "", models: [], testedAt: null };
    const record = {
      providerId: c.providerId,
      providerName: c.providerName,
      baseUrl: c.baseUrl,
      apiStyle: c.apiStyle,
      keyName: c.keyName,
      source: c.source,
      masked: c.masked,
      fingerprint: c.fingerprint,
      status: check.valid ? "valid" : "invalid",
      active: check.valid && !duplicate,
      duplicate,
      error: check.error || "",
      models: check.models,
      testedAt: check.testedAt,
    };
    results.push(record);
  }
  return {
    scannedAt: new Date().toISOString(),
    scannedEnv: true,
    folders: approvedFolders.length,
    found: results.length,
    valid: results.filter((r) => r.status === "valid").length,
    duplicates: results.filter((r) => r.duplicate).length,
    results,
    secretsNotShown: true,
  };
}
