// Provider auto-discovery: guess the provider from a base URL, a localhost
// address or a pasted endpoint, and merge the result into the provider list
// without ever overwriting an existing provider.
//
// This is an independent idea inspired by the public Crush README (local
// provider detection). No Crush code was copied — see docs/CRUSH_INSPIRED.md.
// Pure module (no chrome.*, no fetch), unit-tested.

export const DEFAULT_PROBE_TIMEOUT_MS = 2500;

/** Known local OpenAI-compatible servers, by port. */
export const KNOWN_LOCAL_ENDPOINTS = Object.freeze([
  { id: "ollama", name: "Ollama", port: 11434, basePath: "/v1", probePaths: ["/v1/models", "/api/tags"], defaultModel: "" },
  { id: "lmstudio", name: "LM Studio", port: 1234, basePath: "/v1", probePaths: ["/v1/models"], defaultModel: "" },
  { id: "jan", name: "Jan", port: 1337, basePath: "/v1", probePaths: ["/v1/models"], defaultModel: "" },
  { id: "llamacpp", name: "llama.cpp server", port: 8080, basePath: "/v1", probePaths: ["/v1/models"], defaultModel: "" },
  { id: "vllm", name: "vLLM", port: 8000, basePath: "/v1", probePaths: ["/v1/models"], defaultModel: "" },
  { id: "koboldcpp", name: "KoboldCpp", port: 5001, basePath: "/v1", probePaths: ["/v1/models"], defaultModel: "" },
  { id: "textgen", name: "Text generation web UI", port: 5000, basePath: "/v1", probePaths: ["/v1/models"], defaultModel: "" },
]);

/** Hosted providers recognised by hostname. basePath is used when no path is given. */
const HOSTED_ENDPOINTS = Object.freeze([
  { host: "api.openai.com", id: "openai", name: "OpenAI", type: "openai", basePath: "/v1" },
  { host: "api.anthropic.com", id: "anthropic", name: "Anthropic (Claude)", type: "anthropic", basePath: "/v1" },
  { host: "openrouter.ai", id: "openrouter", name: "OpenRouter", type: "openai", basePath: "/api/v1" },
  { host: "api.groq.com", id: "groq", name: "Groq", type: "openai", basePath: "/openai/v1" },
  { host: "api.together.xyz", id: "together", name: "Together AI", type: "openai", basePath: "/v1" },
  { host: "api.mistral.ai", id: "mistral", name: "Mistral", type: "openai", basePath: "/v1" },
  { host: "generativelanguage.googleapis.com", id: "google", name: "Google AI Studio (Gemini)", type: "openai", basePath: "/v1beta/openai" },
  { host: "api.deepseek.com", id: "deepseek", name: "DeepSeek", type: "openai", basePath: "/v1" },
  { host: "api.x.ai", id: "xai", name: "xAI (Grok)", type: "openai", basePath: "/v1" },
  { host: "api.cerebras.ai", id: "cerebras", name: "Cerebras", type: "openai", basePath: "/v1" },
  { host: "api.perplexity.ai", id: "perplexity", name: "Perplexity", type: "openai", basePath: "" },
  { host: "api.sambanova.ai", id: "sambanova", name: "SambaNova", type: "openai", basePath: "/v1" },
  { host: "api.cohere.com", id: "cohere", name: "Cohere", type: "openai", basePath: "/compatibility/v1" },
  { host: "api.fireworks.ai", id: "fireworks", name: "Fireworks AI", type: "openai", basePath: "/inference/v1" },
  { host: "api.hyperbolic.xyz", id: "hyperbolic", name: "Hyperbolic", type: "openai", basePath: "/v1" },
  { host: "api.venice.ai", id: "venice", name: "Venice AI", type: "openai", basePath: "/api/v1" },
  { host: "models.github.ai", id: "github-models", name: "GitHub Models", type: "openai", basePath: "/inference" },
]);

function cleanHost(hostname) {
  return String(hostname || "").toLowerCase().replace(/\.+$/, "");
}

function slug(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function isLocalHost(host) {
  if (!host) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1" || host === "0.0.0.0" || host === "host.docker.internal") return true;
  if (host.endsWith(".local")) return true;
  if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
  const m = host.match(/^172\.(\d+)\./);
  return !!(m && Number(m[1]) >= 16 && Number(m[1]) <= 31);
}

/** Strip credentials and known endpoint suffixes from a URL. */
function cleanUrl(input) {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  if (!raw) return null;
  let text = raw;
  const localBare = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#].*)?$/i.test(text);
  if (!text.includes("://")) text = localBare ? "http://" + text : "https://" + text;
  const hostPart = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split(/[/?#]/)[0];
  if (!/[.:]/.test(hostPart) && !/^localhost$/i.test(hostPart)) return null;
  let u;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.username = "";
  u.password = "";
  u.hash = "";
  u.search = "";
  let path = u.pathname.replace(/\/+$/, "");
  let stripped = true;
  while (stripped) {
    stripped = false;
    for (const suffix of ["/chat/completions", "/completions", "/responses", "/models", "/messages"]) {
      if (path.toLowerCase().endsWith(suffix)) {
        path = path.slice(0, -suffix.length).replace(/\/+$/, "");
        stripped = true;
      }
    }
  }
  return { origin: u.origin, path, protocol: u.protocol, host: cleanHost(u.hostname), port: u.port || (u.protocol === "https:" ? "443" : "80") };
}

function probesFor(baseUrl, modelPath, extraPaths, protocol, host, port) {
  const out = [baseUrl + modelPath];
  for (const p of extraPaths || []) {
    const origin = `${protocol}//${host.includes(":") ? `[${host}]` : host}${port && port !== "80" && port !== "443" ? ":" + port : ""}`;
    out.push(origin + p);
  }
  return [...new Set(out)];
}

/**
 * Guess a provider from a pasted URL, host name or "localhost:port".
 * Returns { id, name, type, baseUrl, kind, modelsPath, needsKey, confident,
 *           probes, defaultModel, note } or null when the input is not http(s).
 */
export function discoverFromUrl(input) {
  const c = cleanUrl(input);
  if (!c) return null;
  const hostLabel = c.host.includes(":") ? `[${c.host}]` : c.host;
  const origin = `${c.protocol}//${hostLabel}${c.port && c.port !== "80" && c.port !== "443" ? ":" + c.port : ""}`;

  if (isLocalHost(c.host)) {
    const known = KNOWN_LOCAL_ENDPOINTS.find((e) => String(e.port) === String(c.port));
    if (known) {
      const baseUrl = origin + known.basePath;
      const modelsPath = "/models";
      return {
        id: known.id,
        name: known.name,
        type: "openai",
        baseUrl,
        kind: "local",
        modelsPath,
        needsKey: false,
        confident: true,
        probes: probesFor(origin + known.basePath, modelsPath, known.probePaths, c.protocol, c.host, c.port),
        defaultModel: known.defaultModel || "",
        note: `${known.name} runs on this computer. No API key needed.`,
      };
    }
    const baseUrl = origin + (c.path || "/v1");
    const modelsPath = "/models";
    return {
      id: c.port && c.port !== "80" ? `local-${c.port}` : "local",
      name: `Local server on ${c.host}${c.port && c.port !== "80" ? ":" + c.port : ""}`,
      type: "openai",
      baseUrl,
      kind: "local",
      modelsPath,
      needsKey: false,
      confident: false,
      probes: [...new Set([baseUrl + modelsPath, origin + "/v1/models", origin + "/models"])],
      defaultModel: "",
      note: "Unknown local address. Trust5 guesses the OpenAI-compatible path /v1 — check it with Test.",
    };
  }

  const hosted = HOSTED_ENDPOINTS.find((e) => e.host === c.host);
  if (hosted) {
    const path = c.path && c.path !== "/" ? c.path : hosted.basePath;
    const baseUrl = origin + path;
    const modelsPath = "/models";
    return {
      id: hosted.id,
      name: hosted.name,
      type: hosted.type,
      baseUrl,
      kind: "hosted",
      modelsPath,
      needsKey: true,
      confident: true,
      probes: [baseUrl + modelsPath],
      defaultModel: "",
      note: hosted.type === "anthropic" ? "Anthropic API. Needs your Anthropic key." : `${hosted.name} API. Needs your API key.`,
    };
  }

  const baseUrl = origin + (c.path && c.path !== "/" ? c.path : "/v1");
  return {
    id: `custom-${slug(c.host) || "provider"}`,
    name: c.host,
    type: "openai",
    baseUrl,
    kind: "custom",
    modelsPath: "/models",
    needsKey: true,
    confident: false,
    probes: [...new Set([baseUrl + "/models", origin + "/models"])],
    defaultModel: "",
    note: "Not a known provider. Trust5 guesses the OpenAI-compatible path — check it with Test.",
  };
}

/** Normalize a base URL for comparison: lowercase origin, no trailing slash. */
export function normalizeBaseUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw.includes("://") ? raw : "https://" + raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const path = u.pathname.replace(/\/+$/, "");
    return (u.origin + path).toLowerCase();
  } catch {
    return "";
  }
}

/** The GET request that lists models for a discovered provider. */
export function modelListRequest(found, apiKey) {
  const base = String((found && found.baseUrl) || "").replace(/\/+$/, "");
  const path = (found && found.modelsPath) || "/models";
  const url = base + (path.startsWith("/") ? path : "/" + path);
  const headers = {};
  if (found && found.type === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) headers["x-api-key"] = apiKey;
  } else if (apiKey) {
    headers["authorization"] = "Bearer " + apiKey;
  }
  return { url, headers, timeoutMs: DEFAULT_PROBE_TIMEOUT_MS };
}

/**
 * Add discovered providers to the list. Never changes or removes an existing
 * provider, and never adds a second provider with the same base URL.
 * Returns { providers, added, skipped } — skipped entries are { found, reason }.
 */
export function mergeDiscovered(existingProviders, found) {
  const existing = Array.isArray(existingProviders) ? existingProviders.filter((p) => p && typeof p === "object") : [];
  const foundList = Array.isArray(found) ? found : found ? [found] : [];
  const seen = new Set(existing.map((p) => normalizeBaseUrl(p.baseUrl)).filter(Boolean));
  const ids = new Set(existing.map((p) => p.id).filter(Boolean));
  const added = [];
  const skipped = [];
  for (const f of foundList) {
    if (!f || typeof f !== "object") continue;
    const baseUrl = String(f.baseUrl || "").trim();
    const key = normalizeBaseUrl(baseUrl);
    if (!key) {
      skipped.push({ found: f, reason: "invalid" });
      continue;
    }
    if (seen.has(key)) {
      skipped.push({ found: f, reason: "duplicate" });
      continue;
    }
    let id = String(f.id || "provider");
    if (ids.has(id)) {
      let n = 2;
      while (ids.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    const provider = {
      id,
      presetId: null,
      catalogId: null,
      name: String(f.name || f.id || "Provider"),
      type: f.type === "anthropic" ? "anthropic" : "openai",
      baseUrl,
      apiKey: "",
      model: String(f.defaultModel || ""),
      keyUrl: "",
      models: [],
    };
    added.push(provider);
    ids.add(id);
    seen.add(key);
  }
  return { providers: [...existing, ...added], added, skipped };
}
