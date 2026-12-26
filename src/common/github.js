// GitHub tools: settings shape, request builder, repo parsing and UTF-8-safe
// base64 helpers. Pure (no chrome APIs) so the options page, the background
// worker and the tests share one definition.
//
// The token stays in chrome.storage.local and goes only to api.github.com.

export const GITHUB_API_BASE = "https://api.github.com";
export const GITHUB_TOKEN_URL = "https://github.com/settings/tokens";
export const GITHUB_TIMEOUT_MS = 20_000;
export const GITHUB_FILE_MAX = 20_000;
export const GITHUB_SEARCH_MAX = 10;

export function normalizeGithubSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: r.enabled === true,
    token: String(r.token || "").trim().slice(0, 300),
    repo: String(r.repo || "").trim().slice(0, 200),
    branch: String(r.branch || "main").trim().slice(0, 100) || "main",
  };
}

// "owner/repo" or "owner/repo.git" -> { owner, repo }, else null.
export function parseRepo(text) {
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(String(text || "").trim());
  if (!m) return null;
  if (m[1] === "." || m[1] === ".." || m[2] === "." || m[2] === "..") return null;
  return { owner: m[1], repo: m[2] };
}

export function githubConfigured(raw) {
  const s = normalizeGithubSettings(raw);
  return s.enabled && !!s.token && !!parseRepo(s.repo);
}

// The request for GitHub, as data: { url, method, headers, body }.
export function buildGithubRequest(settings, method, path, body) {
  const s = normalizeGithubSettings(settings);
  const headers = {
    Authorization: "Bearer " + s.token,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const out = { url: GITHUB_API_BASE + path, method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    out.body = JSON.stringify(body);
  }
  return out;
}

function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

// UTF-8 safe base64 (GitHub wants base64 for file contents).
export function encodeBase64(text) {
  return bytesToBase64(new TextEncoder().encode(String(text ?? "")));
}

export function decodeBase64(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  if (!clean) return "";
  const bin = atob(clean);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
