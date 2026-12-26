// Trust5 update logic shared by the service worker and tests. Pure functions:
// no chrome.* calls and no DOM. A feed is either Trust5's own JSON
// ({ schema: "trust5.update-feed.v1", releases: [...] }) or the public GitHub
// Releases API. Both use the same normalized release shape here.

export const UPDATE_SCHEMA = "trust5.update-feed.v1";
export const UPDATE_CHANNELS = ["stable", "beta"];
export const DEFAULT_UPDATE_CHANNEL = "stable";
export const TRUST5_GITHUB_REPO = "aiagent1510/Trust5-AI";
export const TRUST5_RELEASES_URL = `https://github.com/${TRUST5_GITHUB_REPO}/releases/latest`;
export const HELPER_SETUP_ASSET = "Trust5-Setup.exe";
export const HELPER_SETUP_URL = `${TRUST5_RELEASES_URL}/download/${HELPER_SETUP_ASSET}`;
export const DEFAULT_UPDATE_FEED =
  `https://api.github.com/repos/${TRUST5_GITHUB_REPO}/releases?per_page=30`;
// Check every ten minutes so a new release is noticed soon after it is
// published. The side panel also asks for a check when it opens after five
// quiet minutes. GitHub allows 60 uncached requests an hour per address.
export const UPDATE_CHECK_MINUTES = 10;
// Opening the side panel checks at once when the last check is older than this.
export const UPDATE_OPEN_CHECK_MS = 5 * 60 * 1000;
export const UPDATE_ALARM = "osk:update-check";
export const UPDATE_MAX_BYTES = 60 * 1024 * 1024;
export const UPDATE_HISTORY_MAX = 20;

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

export function normalizeChannel(value) {
  return UPDATE_CHANNELS.includes(value) ? value : DEFAULT_UPDATE_CHANNEL;
}

export function parseVersion(value) {
  const m = VERSION_RE.exec(String(value == null ? "" : value).trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split(".") : [],
  };
}

// Semantic-version order: numeric parts, then prerelease (no prerelease is
// newer than any prerelease; numeric identifiers sort below text ones).
export function compareVersions(a, b) {
  const pa = typeof a === "string" ? parseVersion(a) : a;
  const pb = typeof b === "string" ? parseVersion(b) : b;
  if (!pa || !pb) return 0;
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  if (!pa.pre.length && !pb.pre.length) return 0;
  if (!pa.pre.length) return 1;
  if (!pb.pre.length) return -1;
  const n = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < n; i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d) return d < 0 ? -1 : 1;
    } else if (nx !== ny) {
      return nx ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

export function isNewerVersion(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  return !!(a && b && compareVersions(a, b) > 0);
}

// Text for the desktop notice shown once when a newer release is found.
export function updateNotification(releaseVersion, currentVersion) {
  const version = String(releaseVersion || "").trim();
  const current = String(currentVersion || "").trim();
  return {
    id: `trust5-update-${version}`,
    title: `Trust5 ${version} is available`,
    message: `You have v${current}. Open Trust5 and click Update to get v${version}.`,
  };
}

export function sha256Hex(bytes) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) return Promise.reject(new Error("SHA-256 is not available here."));
  return subtle.digest("SHA-256", bytes).then((buf) =>
    [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join(""),
  );
}

export function cleanSha256(value) {
  const s = String(value == null ? "" : value).trim().toLowerCase().replace(/^sha256:/, "");
  return SHA256_RE.test(s) ? s : "";
}

function releaseUrl(value) {
  try {
    const u = new URL(String(value || ""));
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
  } catch {
    /* not a URL */
  }
  return "";
}

function pickZipAsset(assets) {
  const list = Array.isArray(assets) ? assets.filter((a) => a && typeof a === "object") : [];
  const zips = list.filter((a) => /\.zip$/i.test(String(a.name || "")) && !/\.(sha256|sig)$/i.test(String(a.name || "")));
  return (
    zips.find((a) => /(?:extension|chrome)/i.test(String(a.name || ""))) ||
    zips.find((a) => /^trust5[-_.]/i.test(String(a.name || ""))) ||
    (zips.length === 1 ? zips[0] : null)
  );
}

// One release -> one normalized update, or null if it is not a usable Trust5
// extension release. A package without a valid SHA-256 is refused.
export function normalizeRelease(raw, { component = "extension", feedUrl = "" } = {}) {
  if (!raw || typeof raw !== "object") return null;
  const relComponent = String(raw.component || "extension").toLowerCase();
  if (relComponent !== component) return null;
  const version = String(raw.version || raw.tag_name || raw.tag || "").trim().replace(/^v/i, "");
  const parsed = parseVersion(version);
  if (!parsed) return null;
  const channel = raw.channel
    ? normalizeChannel(raw.channel)
    : raw.prerelease || /-/.test(version)
      ? "beta"
      : "stable";
  // A GitHub Releases API object has a top-level `url` that points at its API
  // entry, not at a file. Only a real download link (a native feed entry)
  // skips the asset picker; the digest lives on the chosen asset.
  const apiEntry = /^https?:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases\/\d+$/i.test(String(raw.url || "").trim());
  const asset = raw.url && !apiEntry ? null : pickZipAsset(raw.assets);
  const rawUrl = String((apiEntry ? "" : raw.url) || raw.browser_download_url || (asset && (asset.browser_download_url || asset.url)) || "").trim();
  let resolved = rawUrl;
  if (feedUrl && rawUrl) {
    try {
      resolved = new URL(rawUrl, feedUrl).toString();
    } catch {
      /* leave it for releaseUrl to reject */
    }
  }
  const url = releaseUrl(resolved);
  const sha256 = cleanSha256(raw.sha256 || raw.sha256sum || raw.digest || (asset && (asset.sha256 || asset.digest)));
  if (!url || !sha256) return null;
  const fileName =
    String(raw.fileName || raw.filename || (asset && asset.name) || "").trim() ||
    `trust5-${component}-${version}.zip`;
  // The download name is a plain basename; it is never a path.
  const safeName = fileName.split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]/g, "_") || `trust5-${component}-${version}.zip`;
  const size = Number(raw.size != null ? raw.size : asset && asset.size);
  return {
    component,
    version,
    channel,
    url,
    sha256,
    size: Number.isFinite(size) && size > 0 ? Math.floor(size) : 0,
    fileName: safeName,
    notes: String(raw.notes || raw.body || raw.description || "").trim(),
    publishedAt: raw.publishedAt || raw.published_at || raw.created_at || null,
    signature: typeof raw.signature === "string" ? raw.signature : "",
  };
}

export function normalizeReleases(feed, opts = {}) {
  const list = Array.isArray(feed) ? feed : feed && Array.isArray(feed.releases) ? feed.releases : [];
  return list.map((r) => normalizeRelease(r, opts)).filter(Boolean);
}

export function channelAllows(releaseChannel, chosen) {
  return normalizeChannel(chosen) === "beta" ? releaseChannel === "beta" || releaseChannel === "stable" : releaseChannel === "stable";
}

// Highest newer release for the chosen channel. Beta takes beta and stable;
// stable takes stable only, so a beta never replaces a stable install unless
// the user chose beta.
export function selectUpdate({ releases, currentVersion, channel = DEFAULT_UPDATE_CHANNEL, component = "extension", feedUrl = "" }) {
  const chosen = normalizeChannel(channel);
  const candidates = normalizeReleases(releases, { component, feedUrl })
    .filter((r) => channelAllows(r.channel, chosen) && isNewerVersion(r.version, currentVersion))
    .sort((a, b) => compareVersions(b.version, a.version));
  if (!candidates.length) return null;
  return candidates[0];
}

export function formatBytes(n) {
  const size = Number(n);
  if (!Number.isFinite(size) || size <= 0) return "Available from release";
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function isZip(bytes) {
  return bytes instanceof Uint8Array && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function bytesToBase64(bytes) {
  let out = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(out);
}

export function base64ToBytes(text) {
  const bin = atob(String(text || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function updateFeedUrl(settings) {
  const custom = settings && typeof settings.feedUrl === "string" ? settings.feedUrl.trim() : "";
  if (!custom) return DEFAULT_UPDATE_FEED;
  try {
    const u = new URL(custom);
    const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
    if (u.protocol === "https:" || (u.protocol === "http:" && local)) return u.toString();
  } catch {
    /* bad custom URL: use the official feed */
  }
  return DEFAULT_UPDATE_FEED;
}
