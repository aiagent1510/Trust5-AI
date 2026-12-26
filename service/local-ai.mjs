// Start the PC's Free-LLM Router for the extension and return its live details.
//
// The extension cannot start a process itself. It asks the local helper
// (service/server.mjs, port 47800) through POST /local-ai/ensure. The helper
// starts the bundled router if it is not running, keeps the extension's local
// key file in step and returns the address and key to the paired extension.
// The key is only sent in the authenticated JSON reply and is never logged.

import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  runStartup,
  loadLocalEnv,
  readBuiltinKeyFile,
  builtinKeyPath,
  readRouterConfigKey,
  routerConfigPath,
  routerProviderSlugs,
  findRouterKey,
} from "../tools/start-local-ai.mjs";

// Trust5 keycheck provider ids -> Free-LLM Router catalog slugs. The router
// validates each slug; an unknown id is passed through and skipped on 404.
const ROUTER_SLUG_ALIASES = Object.freeze({
  groq: "groq-cloud",
  gemini: "google-ai-studio",
  google: "google-ai-studio",
  mistral: "mistral-ai",
  nvidia: "nvidia-nim",
  cloudflare: "cloudflare-workers-ai",
  zai: "z-ai",
  glm: "z-ai",
  hf: "huggingface-inference",
  huggingface: "huggingface-inference",
  qwen: "qwen-alibaba",
  together: "together-ai",
  fireworks: "fireworks-ai",
  llm7: "llm7-io",
  kilo: "kilo-gateway",
  vercel: "vercel-ai-gateway",
  ovh: "ovh-ai",
});

/** Router provider slug for a Trust5 provider id. Empty for an empty id. */
export function routerSlugForProvider(providerId) {
  const id = String(providerId || "").trim().toLowerCase();
  if (!id) return "";
  return ROUTER_SLUG_ALIASES[id] || id;
}

/** Listening port from the router config, or 4000 when it is missing or bad. */
export function localRouterPort(env = process.env) {
  try {
    const cfg = JSON.parse(fs.readFileSync(routerConfigPath(env), "utf8"));
    const port = Number(cfg && cfg.port);
    if (Number.isInteger(port) && port > 0 && port < 65536) return port;
  } catch {
    /* no config yet */
  }
  return 4000;
}

/**
 * Make sure the local router runs, then return { ok, running, starting,
 * baseUrl, hasKey, apiKey, ready, providers, lines }. No key is logged.
 */
export async function ensureLocalRouter({
  rootDir,
  env = process.env,
  quiet = true,
  fetchImpl = fetch,
  spawnImpl,
  sleepImpl,
} = {}) {
  if (!rootDir) throw new Error("rootDir is required.");
  const localEnv = loadLocalEnv(rootDir, env);
  const port = localRouterPort(localEnv);
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  let result;
  try {
    result = await runStartup({
      rootDir,
      env: localEnv,
      port,
      tunnel: false,
      quiet,
      fetchImpl,
      ...(spawnImpl ? { spawnImpl } : {}),
      ...(sleepImpl ? { sleepImpl } : {}),
    });
  } catch {
    return { ok: false, running: false, starting: false, baseUrl, hasKey: false, apiKey: "", ready: false, providers: [], lines: [] };
  }
  const apiKey = readBuiltinKeyFile(builtinKeyPath(rootDir)) || readRouterConfigKey(localEnv);
  const starting = !!(result && result.alreadyStarting);
  const running = !!(result && result.ok && result.router && result.router.running !== false);
  return {
    ok: running,
    running,
    starting,
    baseUrl,
    hasKey: !!apiKey,
    apiKey,
    ready: !!(result && result.ready),
    providers: routerProviderSlugs(localEnv),
    lines: (result && Array.isArray(result.lines) ? result.lines : []).slice(0, 6),
  };
}

// Router slug -> Trust5 provider id (the reverse of ROUTER_SLUG_ALIASES).
const PROVIDER_BY_ROUTER_SLUG = Object.freeze(
  Object.entries(ROUTER_SLUG_ALIASES).reduce((acc, [id, slug]) => {
    acc[slug] = id;
    return acc;
  }, {}),
);

/** Trust5 provider id for a router slug. Unknown slugs are kept as they are. */
export function providerForRouterSlug(slug) {
  const s = String(slug || "").trim().toLowerCase();
  if (!s) return "";
  return PROVIDER_BY_ROUTER_SLUG[s] || s;
}

/** Router master key from the env or ~/.free-llm/master.key. Null when missing. */
function routerMasterKey(env = process.env) {
  if (env.FREE_LLM_MASTER_KEY) {
    return crypto.createHash("sha256").update(String(env.FREE_LLM_MASTER_KEY)).digest();
  }
  const home = env.FREE_LLM_HOME || path.join(os.homedir(), ".free-llm");
  try {
    const raw = fs.readFileSync(path.join(home, "master.key"), "utf8").trim();
    const key = Buffer.from(raw, "base64");
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

/** Decrypt one router config value (enc:v1:iv:tag:data). Empty when unreadable. */
function decryptRouterValue(value, key) {
  if (typeof value !== "string" || !value.startsWith("enc:v1:")) return String(value || "");
  if (!key) return "";
  const [, , iv, tag, ct] = value.split(":");
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
  } catch {
    return "";
  }
}

/**
 * Read the primary key of every enabled provider from the router config on
 * this PC. Returns [{ slug, providerId, value }] — never log this list.
 * Keys are stored encrypted by the router (master.key / FREE_LLM_MASTER_KEY).
 */
export function readRouterProviderKeys({ env = process.env } = {}) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(routerConfigPath(env), "utf8"));
  } catch {
    return [];
  }
  const providers = cfg && typeof cfg.providers === "object" && cfg.providers ? cfg.providers : {};
  const key = routerMasterKey(env);
  const out = [];
  for (const [slug, p] of Object.entries(providers)) {
    if (!p || p.enabled === false || !Array.isArray(p.keys)) continue;
    for (const k of p.keys) {
      const value = decryptRouterValue(k && k.value, key);
      if (!value) continue;
      out.push({ slug, providerId: providerForRouterSlug(slug), value });
      break;
    }
  }
  return out;
}

/**
 * Copy keys from the router config into the shared vault, so keys added in
 * the router dashboard (127.0.0.1:4000) are remembered and come back after an
 * update, reinstall or router reset. The router's first key for a provider is
 * the one saved. Never throws on a locked vault; returns counts and ids only.
 */
export function importRouterKeysToVault({ vault, env = process.env, catalogFor = null } = {}) {
  const entries = readRouterProviderKeys({ env });
  let imported = 0;
  let updated = 0;
  const providers = [];
  if (!vault || typeof vault.getProviderSecret !== "function" || typeof vault.upsertProvider !== "function") {
    return { ok: false, imported: 0, updated: 0, providers: [], skipped: "no-vault" };
  }
  for (const item of entries) {
    const id = String(item.providerId || "").trim().toLowerCase();
    if (!id) continue;
    let existing;
    try {
      existing = vault.getProviderSecret(id);
    } catch (e) {
      if (String((e && e.code) || "") === "vault_locked") {
        return { ok: false, imported, updated, providers: [...new Set(providers)], skipped: "vault_locked" };
      }
      continue;
    }
    if (existing && existing.apiKey === item.value) continue;
    const entry = typeof catalogFor === "function" ? catalogFor(id) : null;
    const patch = { id, apiKey: item.value };
    const name = (entry && entry.name) || (existing && existing.name) || id;
    patch.name = name;
    const kind = (entry && entry.type) || (existing && existing.kind);
    if (kind) patch.kind = kind;
    const baseUrl = (entry && entry.baseUrl) || (existing && existing.baseUrl);
    if (baseUrl) patch.baseUrl = baseUrl;
    const model = (existing && existing.model) || (entry && entry.defaultModel);
    if (model) patch.model = model;
    try {
      vault.upsertProvider(patch);
    } catch {
      continue;
    }
    if (existing) updated += 1;
    else imported += 1;
    providers.push(id);
  }
  return { ok: true, imported, updated, providers: [...new Set(providers)] };
}

/**
 * Turn shared-vault provider records into the working-key shape the router
 * sync below expects. Only records with a key and an id are used. Returns
 * [{ value, providerTested, providers }] — never log the returned list.
 */
export function vaultProvidersToWorking(providers = []) {
  const working = [];
  for (const p of Array.isArray(providers) ? providers : []) {
    if (!p || typeof p !== "object") continue;
    const value = String(p.apiKey || "").trim();
    const id = String(p.id || "").trim().toLowerCase();
    if (!value || !id) continue;
    working.push({ value, providerTested: id, providers: [id] });
  }
  return working;
}

/**
 * Put the shared vault's keys back into the local router. The router stores
 * each key encrypted in its own config and ignores a duplicate key. Used
 * after a router update or a reinstall so the router gets its keys again.
 * Best effort: a stopped router returns { ok:false, skipped:"router-offline" }.
 */
export async function syncVaultKeysToRouter({ rootDir, providers, env = process.env, ...opts } = {}) {
  const working = vaultProvidersToWorking(providers);
  if (!working.length) return { ok: true, added: 0, providers: [], skipped: "no-keys" };
  return addWorkingKeysToRouter({ rootDir, working, env, ...opts });
}

/**
 * Send scanner-found working keys to the running local router through its
 * admin API. The router encrypts keys in its own config. Key values are never
 * logged or returned. Best effort: missing router or unknown providers are
 * skipped.
 */
export async function addWorkingKeysToRouter({
  rootDir,
  working,
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = 10000,
  maxKeys = 15,
} = {}) {
  const localEnv = loadLocalEnv(rootDir, env);
  const apiKey = findRouterKey(rootDir, localEnv);
  if (!apiKey) return { ok: false, added: 0, providers: [], skipped: "no-router-key" };
  const root = `http://127.0.0.1:${localRouterPort(localEnv)}`;
  const seen = new Set();
  const providers = new Set();
  let added = 0;
  let reachable = false;
  let tried = 0;
  for (const w of Array.isArray(working) ? working : []) {
    if (tried >= maxKeys) break;
    if (!w || !w.value) continue;
    const id = String(w.providerTested || (Array.isArray(w.providers) && w.providers[0]) || "").trim().toLowerCase();
    const slug = routerSlugForProvider(id);
    const key = String(w.value);
    if (!slug || !key) continue;
    const dedupe = `${slug}:${key}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    tried += 1;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, Math.max(500, Number(timeoutMs) || 10000));
      let res;
      try {
        res = await fetchImpl(`${root}/admin/api/keys`, {
          method: "POST",
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ provider: slug, key, label: "Trust5 scanner" }),
          signal: ctrl.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res) continue;
      reachable = true;
      if (!res.ok) continue;
      added += 1;
      providers.add(slug);
    } catch {
      /* router not running or refused this provider: skip it */
    }
  }
  return { ok: reachable, added, providers: [...providers].sort(), skipped: reachable ? "" : "router-offline" };
}
