// Find a Google Colab or Kaggle model server from the notebook output shown
// in an open browser tab. The notebook prints its HTTPS endpoint and a
// temporary API key; Trust5 reads them so the user does not copy them by hand.
// Pure logic: no browser APIs here, so every helper is unit-tested in Node.

export const COLAB_NOTEBOOK_URL =
  "https://colab.research.google.com/drive/1FAmyairkrWXVhaF1ktOs8KwCFspmy7NM";
export const COLAB_NGROK_URL = "https://dashboard.ngrok.com/get-started/your-authtoken";
export const COLAB_MODEL_URL =
  "https://huggingface.co/AtomicChat/Muse-Glimmer-1.5-30B-Uncensored-GGUF";
export const KAGGLE_NOTEBOOKS_URL = "https://www.kaggle.com/code";
export const KAGGLE_GPU_SETTINGS_URL = "https://www.kaggle.com/settings";
export const KAGGLE_QWEN_NOTEBOOK_URL =
  "https://www.kaggle.com/code/keithvo/qwen3-8-27b-on-free-kaggle-gpu-t4-x2-api";
export const KAGGLE_MODEL_SEARCH_URL =
  "https://huggingface.co/models?search=Qwen3.8-27B%20abliterated%20GGUF";

/** Links that show the user what they need to start each notebook server. */
export function gpuServerLinks(kind) {
  if (kind === "colab") {
    return [
      { label: "Open your Colab notebook", href: COLAB_NOTEBOOK_URL },
      { label: "Get a free ngrok token", href: COLAB_NGROK_URL },
      { label: "Muse GGUF model files", href: COLAB_MODEL_URL },
    ];
  }
  if (kind === "kaggle") {
    return [
      { label: "Open your Kaggle notebooks", href: KAGGLE_NOTEBOOKS_URL },
      { label: "Turn on Kaggle GPU access", href: KAGGLE_GPU_SETTINGS_URL },
      { label: "Qwen3.8-27B notebook (public, T4 x2)", href: KAGGLE_QWEN_NOTEBOOK_URL },
      { label: "Qwen3.8-27B GGUF files", href: KAGGLE_MODEL_SEARCH_URL },
    ];
  }
  return [];
}

/** True when the tab URL is a Colab (or Kaggle) notebook page. */
export function isNotebookTabUrl(url, kind) {
  let u;
  try {
    u = new URL(String(url || ""));
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  if (kind === "colab") return host === "colab.research.google.com";
  if (kind === "kaggle") {
    return (
      (host === "kaggle.com" || host.endsWith(".kaggle.com")) &&
      /^\/(?:code|kernels|notebooks)(?:\/|$)/.test(u.pathname)
    );
  }
  return false;
}

/** Notebook tabs of this kind, newest or active first. */
export function notebookTabs(tabs, kind) {
  return (Array.isArray(tabs) ? tabs : [])
    .filter((tab) => tab && typeof tab === "object" && isNotebookTabUrl(tab.url, kind))
    .sort(
      (a, b) =>
        Number(Boolean(b.active)) - Number(Boolean(a.active)) ||
        Number(b.lastAccessed || 0) - Number(a.lastAccessed || 0),
    );
}

const TUNNEL_HOST =
  /(?:^|\.)(?:ngrok-free\.app|ngrok\.app|ngrok\.io|ngrok\.dev|trycloudflare\.com|cfargotunnel\.com|loca\.lt|lhr\.life|localhost\.run|serveo\.net|serveousercontent\.com|pinggy\.link|pinggy\.io|bore\.pub|tunnelmole\.net|tunnelmole\.com|ts\.net)$/i;

const IGNORED_HOST =
  /(?:^|\.)(?:huggingface\.co|hf\.co|github\.com|githubusercontent\.com|google\.com|googleapis\.com|googleusercontent\.com|kaggle\.com|kaggleusercontent\.com|meta\.ai|python\.org|pypi\.org|npmjs\.com|openai\.com|anthropic\.com|cloudflare\.com|ngrok\.com)$/i;

const PLACEHOLDER_HOST = /your|example|placeholder|replace|paste|changeme|xxxx|tunnel-url/i;

/**
 * Turn a URL found in notebook text into a clean HTTPS endpoint that ends in
 * /v1, or null when it is not a usable server address.
 */
export function normalizeGpuEndpoint(raw) {
  const match = String(raw || "").trim().match(/https:\/\/[^\s"'<>`]+/i);
  if (!match) return null;
  const cleaned = match[0].replace(/[),.;:\]]+$/, "").replace(/\/+$/, "");
  let u;
  try {
    u = new URL(cleaned);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || host === "localhost" || host === "127.0.0.1") return null;
  if (IGNORED_HOST.test(host) || PLACEHOLDER_HOST.test(host)) return null;
  const path = u.pathname.replace(/\/+$/, "");
  if (/\/v1$/i.test(path)) return `${u.origin}${path}`;
  if (TUNNEL_HOST.test(host) && (path === "" || path === "/")) return `${u.origin}/v1`;
  return null;
}

/** Clean one candidate API key, or "" when it is blank or a placeholder. */
export function cleanGpuKey(raw) {
  const value = String(raw || "").trim().replace(/^["']+|["']+$/g, "");
  if (value.length < 8 || value.length > 200) return "";
  if (/^(?:your|paste|replace|changeme|example|placeholder|none|null|undefined|true|false|api[_-]?key|<)/i.test(value)) {
    return "";
  }
  if (/^[xX*.-]+$/.test(value)) return "";
  return value;
}

function lastMatch(text, regex, pick) {
  let best = "";
  regex.lastIndex = 0;
  let m;
  while ((m = regex.exec(text))) {
    const value = pick(m);
    if (value) best = value;
  }
  return best;
}

/**
 * Read the server endpoint and the temporary API key from notebook text.
 * Later text wins, so a fresh run replaces an expired address. Returns
 * { endpoint: string|null, apiKey: string|null, found: boolean }.
 */
export function findServerDetailsFromText(text) {
  const body = String(text || "").slice(0, 600000);

  let endpoint = lastMatch(
    body,
    /(?:TRUST5_ENDPOINT|T5_ENDPOINT|OPENAI_BASE_URL|BASE_URL|Base\s*URL|API\s*URL|API\s*base(?:\s*URL)?|Endpoint|Server\s*(?:URL|address)|Public\s*URL|OpenAI\s*base\s*URL)\s*[:=]\s*["']?(https:\/\/[^\s"'<>`]+)/gi,
    (m) => normalizeGpuEndpoint(m[1]),
  );
  if (!endpoint) {
    const urls = body.match(/https:\/\/[^\s"'<>`]+/gi) || [];
    // Prefer a tunnel address with no path, then any address that ends in /v1.
    const candidates = urls.map((u) => normalizeGpuEndpoint(u)).filter(Boolean);
    const tunnel = candidates.filter((u) => TUNNEL_HOST.test(new URL(u).hostname));
    endpoint = tunnel.length ? tunnel[tunnel.length - 1] : candidates.length ? candidates[candidates.length - 1] : null;
  }

  let apiKey =
    lastMatch(
      body,
      /(?:TRUST5_API_KEY|T5_API_KEY)\s*["']?\s*[:=]\s*["']?([A-Za-z0-9._~+/=-]{8,200})/g,
      (m) => cleanGpuKey(m[1]),
    ) ||
    lastMatch(
      body,
      /(?:OPENAI_API_KEY|API_KEY|API[ _-]?KEY|apiKey|ApiKey|api_key)\s*["']?\s*[:=]\s*["']?([A-Za-z0-9._~+/=-]{8,200})/gi,
      (m) => cleanGpuKey(m[1]),
    ) ||
    lastMatch(
      body,
      /(?:--api-key|--api_key|-a)\s+["']?([A-Za-z0-9._~+/=-]{8,200})/g,
      (m) => cleanGpuKey(m[1]),
    ) ||
    lastMatch(
      body,
      /Authorization\s*:\s*Bearer\s+([A-Za-z0-9._~+/=-]{8,200})/gi,
      (m) => cleanGpuKey(m[1]),
    ) ||
    lastMatch(body, /\b(sk-[A-Za-z0-9_-]{16,200})\b/g, (m) => cleanGpuKey(m[1]));

  if (!apiKey) apiKey = null;
  return { endpoint: endpoint || null, apiKey, found: Boolean(endpoint) };
}

/**
 * First endpoint found when reading several notebook tabs (newest first).
 * Falls back to the last key found in any tab when the endpoint tab has none.
 */
export function findServerDetailsInTabs(texts) {
  let apiKey = null;
  for (const text of Array.isArray(texts) ? texts : []) {
    const details = findServerDetailsFromText(text);
    if (!apiKey && details.apiKey) apiKey = details.apiKey;
    if (details.endpoint) return { endpoint: details.endpoint, apiKey: details.apiKey || apiKey, found: true };
  }
  return { endpoint: null, apiKey, found: false };
}
