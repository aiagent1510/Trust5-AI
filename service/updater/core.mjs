// Trust5 desktop Update Manager: core helpers.
// Zero npm dependencies. Used by manager.mjs and the updater tests.

import { createHash, timingSafeEqual, verify as cryptoVerify } from "node:crypto";

export const UPDATE_CHANNELS = ["stable", "beta"];
export const DEFAULT_CHANNEL = "stable";
export const UPDATE_MAX_BYTES = 250 * 1024 * 1024;

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

export class UpdateError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export function normalizeChannel(value) {
  return UPDATE_CHANNELS.includes(value) ? value : DEFAULT_CHANNEL;
}

export function parseVersion(value) {
  const m = VERSION_RE.exec(String(value == null ? "" : value).trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split(".") : [] };
}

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

export function cleanSha256(value) {
  const s = String(value == null ? "" : value).trim().toLowerCase().replace(/^sha256:/, "");
  return SHA256_RE.test(s) ? s : "";
}

export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function hashMatches(bytes, expected) {
  const want = cleanSha256(expected);
  if (!want) return false;
  const got = Buffer.from(sha256Hex(bytes), "hex");
  const exp = Buffer.from(want, "hex");
  return got.length === exp.length && timingSafeEqual(got, exp);
}

// Ed25519 detached signature over the exact package bytes. The release feed
// carries a base64 `signature` per release. When a public key is configured the
// signature is mandatory; a release without one is refused.
export function verifyArtifactSignature(bytes, signatureBase64, publicKey) {
  if (!publicKey) return false;
  const sig = Buffer.from(String(signatureBase64 || ""), "base64");
  if (!sig.length) return false;
  try {
    return cryptoVerify(null, bytes, publicKey, sig);
  } catch {
    return false;
  }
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

function pickAsset(assets, component) {
  const list = Array.isArray(assets) ? assets.filter((a) => a && typeof a === "object") : [];
  const zips = list.filter((a) => /\.zip$/i.test(String(a.name || "")));
  return (
    zips.find((a) => new RegExp(component.replace(/[^a-z0-9]/gi, "[-_.]?"), "i").test(String(a.name || ""))) ||
    zips.find((a) => new RegExp(`^trust5[-_.]`, "i").test(String(a.name || "")) && zips.length === 1) ||
    null
  );
}

// Native Trust5 release feed, or GitHub Releases API objects. Returns one
// normalized release for the named component, or null.
export function normalizeRelease(raw, { component, feedUrl = "" } = {}) {
  if (!raw || typeof raw !== "object" || !component) return null;
  const relComponent = String(raw.component || component).toLowerCase();
  if (relComponent !== component.toLowerCase()) return null;
  const version = String(raw.version || raw.tag_name || raw.tag || "").trim().replace(/^v/i, "");
  if (!parseVersion(version)) return null;
  const channel = raw.channel
    ? normalizeChannel(raw.channel)
    : raw.prerelease || /-/.test(version)
      ? "beta"
      : "stable";
  const asset = raw.url ? null : pickAsset(raw.assets, component);
  const rawUrl = String(raw.url || raw.browser_download_url || (asset && (asset.browser_download_url || asset.url)) || "").trim();
  let resolved = rawUrl;
  if (feedUrl && rawUrl) {
    try {
      resolved = new URL(rawUrl, feedUrl).toString();
    } catch {
      /* rejected below */
    }
  }
  const url = releaseUrl(resolved);
  const sha256 = cleanSha256(raw.sha256 || raw.sha256sum || raw.digest || (asset && (asset.sha256 || asset.digest)));
  if (!url || !sha256) return null;
  const rawName = String(raw.fileName || raw.filename || (asset && asset.name) || "").trim() || `trust5-${component}-${version}.zip`;
  const fileName = rawName.split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]/g, "_") || `trust5-${component}-${version}.zip`;
  const size = Number(raw.size != null ? raw.size : asset && asset.size);
  return {
    component,
    version,
    channel,
    url,
    sha256,
    size: Number.isFinite(size) && size > 0 ? Math.floor(size) : 0,
    fileName,
    notes: String(raw.notes || raw.body || raw.description || "").trim(),
    publishedAt: raw.publishedAt || raw.published_at || raw.created_at || null,
    signature: typeof raw.signature === "string" ? raw.signature : "",
  };
}

export function normalizeReleases(feed, { component, feedUrl = "" } = {}) {
  const list = Array.isArray(feed) ? feed : feed && Array.isArray(feed.releases) ? feed.releases : [];
  return list.map((r) => normalizeRelease(r, { component, feedUrl })).filter(Boolean);
}

export function channelAllows(releaseChannel, chosen) {
  const c = normalizeChannel(chosen);
  return c === "beta" ? releaseChannel === "beta" || releaseChannel === "stable" : releaseChannel === "stable";
}

export function selectUpdate({ releases, currentVersion, channel = DEFAULT_CHANNEL, component, feedUrl = "" }) {
  const chosen = normalizeChannel(channel);
  const candidates = normalizeReleases(releases, { component, feedUrl })
    .filter((r) => channelAllows(r.channel, chosen) && isNewerVersion(r.version, currentVersion))
    .sort((a, b) => compareVersions(b.version, a.version));
  return candidates[0] || null;
}

export function assertSafeFeedUrl(url) {
  let u;
  try {
    u = new URL(String(url || ""));
  } catch {
    throw new UpdateError("bad_feed", "The update feed URL is not valid.");
  }
  const local = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
    throw new UpdateError("bad_feed", "The update feed must use https (http is allowed only for localhost).");
  }
  return u.toString();
}

export function assertSafeArtifactUrl(url) {
  let u;
  try {
    u = new URL(String(url || ""));
  } catch {
    throw new UpdateError("bad_url", "The release download link is not valid.");
  }
  const local = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
    throw new UpdateError("bad_url", "The release download must use https (http is allowed only for localhost).");
  }
  return u.toString();
}
