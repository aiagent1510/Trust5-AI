// Key scanner — pure functions only, so they're directly testable.
// The options page drives these over text it reads from folders you pick
// (Chrome only lets an extension read folders you explicitly hand it, which
// is exactly the right privacy posture: you aim the scan, Trust5 sweeps it).
//
// Two signals per key:
//   1. the value's own shape  (sk-ant-…, gsk_…, AIza…, tgp_v1_…)
//   2. the variable/file name it was found in (OPENAI_API_KEY=…)

import { catalogEntry } from "./provider-catalog.js";

// Token shapes we can recognise on sight. Order matters: longest prefix
// first so "sk-ant-…" never counts as generic "sk-".
const KEY_PATTERNS = [
  { re: /sk-ant-[A-Za-z0-9_-]{16,}/g, provider: "anthropic" },
  { re: /sk-or-(?:v1-)?[A-Za-z0-9]{24,}/g, provider: "openrouter" },
  { re: /sk-teamo-[A-Za-z0-9_-]{16,}/g, provider: "teamorouter" },
  { re: /gsk_[A-Za-z0-9]{20,}/g, provider: "groq" },
  { re: /AIza[A-Za-z0-9_-]{30,}/g, provider: "google" },
  { re: /hf_[A-Za-z0-9]{30,}/g, provider: "huggingface" },
  { re: /xai-[A-Za-z0-9_-]{20,}/g, provider: "xai" },
  { re: /nvli-[A-Za-z0-9]{20,}/g, provider: "nvidia" },
  { re: /tgp_v1_[A-Za-z0-9_-]{20,}/g, provider: "together" },
  { re: /csk[0-9a-z]{24,}/g, provider: "cerebras" },
  { re: /r8_[A-Za-z0-9]{20,}/g, provider: "replicate" },
  { re: /ghp_[A-Za-z0-9]{30,}/g, provider: "github-models" },
  { re: /github_pat_[A-Za-z0-9_]{30,}/g, provider: "github-models" },
  // Generic OpenAI-style last: a bare "sk-…" could be OpenAI, DeepSeek,
  // 302.AI, AimLAPI… we don't pretend to know, so no single guess.
  { re: /sk-[A-Za-z0-9_-]{24,}/g, provider: null },
];

// <NAME> = "value" / <name>: value / export NAME=value — env files, JSON,
// YAML, TOML all fit this shape. Long enough to skip booleans/flags.
const ENV_NAME_RE = /([A-Z0-9_]{3,}(?:API_?KEY|_TOKEN|_SECRET|_KEY))\s*[:=]\s*["']?([A-Za-z0-9_\-\.]{16,})["']?/g;
// "api_key": "…" / token: … — labeled but unnamed; keep the value, no guess.
const LABELLED_VALUE_RE = /(?:api[_-]?key|token|bearer)["']?\s*[:=]\s*["']([A-Za-z0-9_\-\.]{20,})["']/gi;

// Map from env-var name (uppercased, non-alphanumerics stripped) to a
// catalog provider id. Deliberately conservative.
const ENV_VAR_PROVIDERS = {
  OPENAI_API_KEY: "openai",
  OPENAI_KEY: "openai",
  OPENAI_API_TOKEN: "openai",
  ANTHROPIC_API_KEY: "anthropic",
  ANTHROPIC_KEY: "anthropic",
  GEMINI_API_KEY: "google",
  GEMINI_KEY: "google",
  GOOGLE_API_KEY: "google",
  GOOGLE_AI_API_KEY: "google",
  GOOGLE_AI_STUDIO_API_KEY: "google",
  GROQ_API_KEY: "groq",
  GROQ_KEY: "groq",
  OPENROUTER_API_KEY: "openrouter",
  OPENROUTER_KEY: "openrouter",
  DEEPSEEK_API_KEY: "deepseek",
  DEEPSEEK_KEY: "deepseek",
  MISTRAL_API_KEY: "mistral",
  MISTRAL_KEY: "mistral",
  COHERE_API_KEY: "cohere",
  CO_API_KEY: "cohere",
  HF_TOKEN: "huggingface",
  HUGGINGFACE_API_KEY: "huggingface",
  XAI_API_KEY: "xai",
  XAI_KEY: "xai",
  GROK_API_KEY: "xai",
  TOGETHER_API_KEY: "together",
  TOGETHER_KEY: "together",
  FIREWORKS_API_KEY: "fireworks",
  DEEPINFRA_API_KEY: "deepinfra",
  DEEPINFRA_TOKEN: "deepinfra",
  CEREBRAS_API_KEY: "cerebras",
  NVIDIA_API_KEY: "nvidia",
  NVIDIA_NIM_API_KEY: "nvidia",
  GITHUB_TOKEN: "github-models",
  GH_TOKEN: "github-models",
  GITHUB_PAT: "github-models",
  TEAMOROUTER_API_KEY: "teamorouter",
  REQUESTY_API_KEY: "requesty",
  VENICE_API_KEY: "venice",
  PERPLEXITY_API_KEY: "perplexity",
  AI21_API_KEY: "ai21",
  ZAI_API_KEY: "zai",
  Z_AI_API_KEY: "zai",
  GLM_API_KEY: "zai",
  ZHIPU_API_KEY: "bigmodel",
  QWEN_API_KEY: "qwen-cn",
  DASHSCOPE_API_KEY: "qwen-cn",
  MOONSHOT_API_KEY: "moonshot-intl",
  KIMI_API_KEY: "moonshot-intl",
  CLOUDFLARE_API_TOKEN: "cloudflare",
  NEBIUS_API_KEY: "nebius",
  SAMBANOVA_API_KEY: "sambanova",
  TOGETHERAI_API_KEY: "together",
  MORPH_API_KEY: "morph",
  A4F_API_KEY: "a4f",
  ZUKI_API_KEY: "zukijourney",
};

// Junk values that look key-shaped but never are.
const PLACEHOLDER_VALUES = new Set([
  "your_api_key_here",
  "your-api-key",
  "xxx",
  "xxxxxxxxxxxxxxxxxxxx",
  "changeme",
  "insert-your-api-key",
  "sk-your-key",
  "test",
  "replace_me",
]);

// Values that look like examples or placeholders, never real keys. Kept
// tight so real keys are not lost: the whole value must look like a dummy.
const PLACEHOLDER_RE = /^(?:your[_-]?(?:api[_-]?)?(?:key|token|secret)(?:[_-]?(?:here|goes[_-]?here))?|my[_-]?(?:api[_-]?)?(?:key|token)|insert[_-]?(?:your[_-]?)?(?:api[_-]?)?key(?:[_-]?here)?|(?:replace|change)[_-]?me(?:[_-][a-z0-9]+)*|example[_-]?(?:key|token)|placeholder|dummy|sample|fake|test(?:ing)?|x{6,}|sk-[x\*]{4,}|<[^>]+>)$/i;

function isPlausibleKey(value) {
  const v = String(value || "");
  if (v.length < 16) return false;
  if (PLACEHOLDER_VALUES.has(v.toLowerCase())) return false;
  if (PLACEHOLDER_RE.test(v)) return false;
  if (/^(?:true|false|null|none|undefined|password|secret)$/i.test(v)) return false;
  return true;
}

function envVarToProvider(varName) {
  const norm = String(varName || "")
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_")
    .replace(/_+/g, "_");
  return ENV_VAR_PROVIDERS[norm] || null;
}

// Scan one blob of text. Returns a map keyed by the key value:
//   { value, providers: [catalog ids], varNames: [names], hits: n }
export function extractKeyCandidates(text) {
  const src = String(text || "");
  const out = new Map();

  const add = (value, provider, varName) => {
    const v = String(value || "").trim();
    if (!isPlausibleKey(v)) return;
    let entry = out.get(v);
    if (!entry) {
      entry = { value: v, providers: [], varNames: [], hits: 0 };
      out.set(v, entry);
    }
    entry.hits += 1;
    if (provider && !entry.providers.includes(provider)) entry.providers.push(provider);
    if (varName && !entry.varNames.includes(varName)) entry.varNames.push(varName);
  };

  for (const { re, provider } of KEY_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) add(m[0], provider, null);
  }
  ENV_NAME_RE.lastIndex = 0;
  let m;
  while ((m = ENV_NAME_RE.exec(src))) {
    add(m[2], envVarToProvider(m[1]), m[1]);
  }
  LABELLED_VALUE_RE.lastIndex = 0;
  while ((m = LABELLED_VALUE_RE.exec(src))) {
    add(m[1], null, null);
  }
  return [...out.values()];
}

// Merge one file's candidates into an accumulated scan result.
export function mergeCandidates(acc, candidates, sourceFile) {
  const map = new Map(acc.map((c) => [c.value, c]));
  for (const c of candidates) {
    let entry = map.get(c.value);
    if (!entry) {
      entry = { value: c.value, providers: [], varNames: [], sources: [], hits: 0 };
      map.set(c.value, entry);
    }
    for (const p of c.providers) if (!entry.providers.includes(p)) entry.providers.push(p);
    for (const n of c.varNames) if (!entry.varNames.includes(n)) entry.varNames.push(n);
    if (sourceFile && !entry.sources.includes(sourceFile)) entry.sources.push(sourceFile);
    entry.hits += c.hits;
  }
  return [...map.values()];
}

// Best catalog id to test a found key against: prefix beats var-name beats null.
export function bestProviderFor(candidate) {
  if (!candidate) return null;
  const known = (candidate.providers || []).filter((id) => catalogEntry(id));
  return known[0] || envVarToProvider(candidate.varNames?.[0]) || null;
}

// Display form that never leaks the middle: "sk-a…9f2c".
export function maskKey(value) {
  const v = String(value || "");
  if (v.length <= 10) return v.slice(0, 2) + "…" + v.slice(-2);
  return v.slice(0, 4) + "…" + v.slice(-4);
}

// File types the folder scan will read as text. Anything else is skipped.
export const SCAN_EXTENSIONS = [
  "env", "json", "yaml", "yml", "toml", "ini", "cfg", "conf", "txt", "md",
  "js", "ts", "cjs", "mjs", "py", "sh", "ps1", "bat", "cmd", "bashrc", "zshrc", "profile", "example", "keys",
  "secret", "secrets", "auth", "config", "properties", "npmrc", "netrc",
];

export function isScannableName(name) {
  const n = String(name || "").toLowerCase();
  if (!n) return false;
  // Dotfiles like .env are prime real estate. .env.local, .env.production,
  // .env.development and .env.example hold keys just as often as plain .env.
  if (/\.env(?:\.[^/\\]+)?$/.test(n) || /(^|[\\/])\.env(?:\.[^/\\]+)?$/.test(n)) return true;
  if (/^\.(bashrc|zshrc|profile|netrc|npmrc|config)$/.test(n)) return true;
  const dot = n.lastIndexOf(".");
  const ext = dot === -1 ? "" : n.slice(dot + 1);
  return SCAN_EXTENSIONS.includes(ext);
}

// Split vault/scan items by last-test health. Used by the vault headline,
// "Save working to vault", and "Remove broken" — one definition everywhere.
//   working   lastTest exists and ok === true
//   rejected  lastTest exists and ok === false
//   untested  no lastTest (or a null result — no fixed base URL etc.)
export function splitByHealth(items) {
  const working = [], rejected = [], untested = [];
  for (const it of items || []) {
    const r = it?.lastTest?.result;
    if (!r) untested.push(it);
    else if (r.ok === true) working.push(it);
    else if (r.ok === false) rejected.push(it);
    else untested.push(it);
  }
  return { working, rejected, untested };
}
