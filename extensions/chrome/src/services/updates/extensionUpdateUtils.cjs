"use strict";

// Pure update logic shared by the Trust5 extension background worker, the
// update banner and the Node tests. No chrome.* calls and no DOM here.
//
// A Trust5 release publishes a machine-readable manifest asset
// (trust5-release-manifest.json, schema trust5.release-manifest.v1) next to the
// signed release ZIP and the Chrome extension ZIP. When a release predates the
// manifest, a Chrome ZIP asset with a GitHub digest is accepted as a fallback.

const EXT_UPDATE_SCHEMA = "trust5.release-manifest.v1";
const EXT_UPDATE_CHANNELS = ["stable", "beta", "dev"];
const DEFAULT_CHANNEL = "stable";
const RELEASES_URL = "https://api.github.com/repos/aiagent1510/Trust5-AI/releases?per_page=20";
const HISTORY_MAX = 20;
const CHECK_MINUTES = 60;
const MAX_DOWNLOAD_BYTES = 80 * 1024 * 1024;
const MANIFEST_ASSET_NAME = "trust5-release-manifest.json";

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

const STATUS_TEXT = Object.freeze({
    idle: { title: "Updates", detail: "" },
    checking: { title: "Checking for updates", detail: "Looking for a newer Trust5 release." },
    "up-to-date": { title: "Trust5 is up to date", detail: "" },
    available: { title: "Update available", detail: "A new Trust5 update is ready." },
    downloading: { title: "Downloading update", detail: "Downloading the Trust5 package." },
    verifying: { title: "Verifying update", detail: "Checking the size, ZIP header and SHA-256 of the package." },
    installing: { title: "Installing update", detail: "Installing Trust5 and restarting its components." },
    restarting: { title: "Restarting Trust5", detail: "Waiting for Trust5 to reconnect." },
    ready: { title: "Update ready", detail: "Restart Trust5 to finish the update." },
    downloaded: { title: "Update downloaded", detail: "The update package was saved to Downloads." },
    complete: { title: "Update complete", detail: "Trust5 is running the new version." },
    failed: { title: "Update failed", detail: "The update did not finish. Your data was not changed." },
});

function normalizeChannel(value) {
    const channel = String(value || "").trim().toLowerCase();
    return EXT_UPDATE_CHANNELS.includes(channel) ? channel : DEFAULT_CHANNEL;
}

function parseVersion(value) {
    const match = VERSION_RE.exec(String(value == null ? "" : value).trim());
    if (!match) return null;
    return {
        major: Number(match[1]),
        minor: Number(match[2]),
        patch: Number(match[3]),
        pre: match[4] ? match[4].split(".") : [],
    };
}

function compareVersions(a, b) {
    const pa = typeof a === "string" ? parseVersion(a) : a;
    const pb = typeof b === "string" ? parseVersion(b) : b;
    if (!pa || !pb) return 0;
    for (const key of ["major", "minor", "patch"]) {
        if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
    }
    if (!pa.pre.length && !pb.pre.length) return 0;
    if (!pa.pre.length) return 1;
    if (!pb.pre.length) return -1;
    const count = Math.max(pa.pre.length, pb.pre.length);
    for (let i = 0; i < count; i++) {
        const x = pa.pre[i];
        const y = pb.pre[i];
        if (x === undefined) return -1;
        if (y === undefined) return 1;
        const nx = /^\d+$/.test(x);
        const ny = /^\d+$/.test(y);
        if (nx && ny) {
            const diff = Number(x) - Number(y);
            if (diff) return diff < 0 ? -1 : 1;
        } else if (nx !== ny) {
            return nx ? -1 : 1;
        } else if (x !== y) {
            return x < y ? -1 : 1;
        }
    }
    return 0;
}

function isNewerVersion(candidate, current) {
    const a = parseVersion(candidate);
    const b = parseVersion(current);
    return !!(a && b && compareVersions(a, b) > 0);
}

// stable accepts stable only; beta accepts beta and stable; dev accepts every
// published channel. A stable install never jumps to a beta or dev build.
function channelAllows(candidateChannel, chosen) {
    const chosenChannel = normalizeChannel(chosen);
    const candidate = String(candidateChannel || "").trim().toLowerCase();
    if (candidate === "stable") return true;
    if (chosenChannel === "stable") return false;
    if (chosenChannel === "beta") return candidate === "beta";
    return candidate === "beta" || candidate === "dev";
}

function cleanSha256(value) {
    const text = String(value == null ? "" : value).trim().toLowerCase().replace(/^sha256:/, "");
    return SHA256_RE.test(text) ? text : "";
}

function isHttpsUrl(value) {
    try {
        const url = new URL(String(value || ""));
        return url.protocol === "https:" && !url.username && !url.password;
    } catch (_) {
        return false;
    }
}

function safeName(value, fallback) {
    const base = String(value || "").split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]/g, "_");
    return base && base !== "." && base !== ".." ? base : fallback;
}

function sanitizeNotes(value, max = 4000) {
    return String(value == null ? "" : value)
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
        .trim()
        .slice(0, max);
}

function packageRecord(raw, { requireSignature = false } = {}) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Release manifest is missing a package.");
    if (!isHttpsUrl(raw.url)) throw new Error("Release package URL must be a credential-free HTTPS address.");
    const sha256 = cleanSha256(raw.sha256);
    if (!sha256) throw new Error("Release package is missing a valid SHA-256 checksum.");
    const size = Number(raw.size);
    if (!Number.isFinite(size) || size < 0) throw new Error("Release package size is invalid.");
    const record = {
        name: safeName(raw.name, "trust5-package.zip"),
        url: new URL(raw.url).toString(),
        sha256,
        size: Math.floor(size),
    };
    if (raw.signatureUrl !== undefined && raw.signatureUrl !== "") {
        if (!isHttpsUrl(raw.signatureUrl)) throw new Error("Release signature URL must be a credential-free HTTPS address.");
        record.signatureUrl = new URL(raw.signatureUrl).toString();
    } else if (requireSignature) {
        throw new Error("Release package is missing its signature URL.");
    }
    return record;
}

// Validate and normalize a release manifest. Throws a plain Error when the
// manifest is malformed, uses a wrong schema or channel, or points at an
// insecure or unverified package.
function validateReleaseManifest(raw, { channel } = {}) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Release manifest is not an object.");
    if (raw.schema !== EXT_UPDATE_SCHEMA) throw new Error("Release manifest schema is not supported.");
    const version = String(raw.version || "").trim().replace(/^v/i, "");
    if (!parseVersion(version)) throw new Error("Release manifest version is invalid.");
    const manifestChannel = String(raw.channel || "").trim().toLowerCase();
    if (!EXT_UPDATE_CHANNELS.includes(manifestChannel)) throw new Error("Release manifest channel is invalid.");
    if (channel && normalizeChannel(channel) !== manifestChannel) throw new Error("Release manifest channel does not match the chosen channel.");
    const extensionVersion = String(raw.extensionVersion || version).trim().replace(/^v/i, "");
    if (!parseVersion(extensionVersion)) throw new Error("Release extension version is invalid.");
    const companionVersion = raw.companionVersion == null || raw.companionVersion === "" ? "" : String(raw.companionVersion).trim();
    if (companionVersion && !parseVersion(companionVersion)) throw new Error("Release Companion version is invalid.");
    const minSupported = raw.minSupportedVersion == null || raw.minSupportedVersion === "" ? "" : String(raw.minSupportedVersion).trim().replace(/^v/i, "");
    if (minSupported && !parseVersion(minSupported)) throw new Error("Release minimum supported version is invalid.");
    const packages = raw.packages && typeof raw.packages === "object" ? raw.packages : {};
    const chrome = packageRecord(packages.chrome);
    const release = packages.release ? packageRecord(packages.release) : null;
    const migrations = Array.isArray(raw.migrations)
        ? raw.migrations.filter((item) => typeof item === "string" && item.trim()).slice(0, 50).map((item) => item.trim().slice(0, 200))
        : [];
    const compatibility = raw.compatibility && typeof raw.compatibility === "object" && !Array.isArray(raw.compatibility) ? { ...raw.compatibility } : {};
    return {
        schema: EXT_UPDATE_SCHEMA,
        version,
        channel: manifestChannel,
        extensionVersion,
        companionVersion,
        minSupportedVersion: minSupported,
        publishedAt: typeof raw.publishedAt === "string" ? raw.publishedAt : null,
        notes: sanitizeNotes(raw.notes),
        migrations,
        compatibility,
        packages: { chrome, release },
    };
}

function releaseVersionOf(release) {
    const tag = String((release && (release.tag_name || release.tag)) || "").trim();
    const version = tag.replace(/^v/i, "");
    return parseVersion(version) ? version : "";
}

// Channel of a release: a -dev.<n> prerelease is dev, any other prerelease is
// beta, and a plain version is stable.
function releaseChannelOf(release, version) {
    if (!/-/.test(version)) return "stable";
    if (/-dev(?:\.|-|$)/i.test(version)) return "dev";
    return "beta";
}

// Pick the newest non-draft release allowed by the chosen channel.
function chooseRelease(releases, { channel = DEFAULT_CHANNEL } = {}) {
    const chosen = normalizeChannel(channel);
    const list = Array.isArray(releases) ? releases.filter((r) => r && typeof r === "object" && !r.draft) : [];
    const allowed = list.filter((r) => {
        const version = releaseVersionOf(r);
        if (!version) return false;
        return channelAllows(releaseChannelOf(r, version), chosen);
    });
    allowed.sort((a, b) => compareVersions(releaseVersionOf(b), releaseVersionOf(a)));
    return allowed[0] || null;
}

function assetName(asset) {
    return String((asset && asset.name) || "");
}

function findManifestAsset(release) {
    const assets = Array.isArray(release && release.assets) ? release.assets : [];
    return (
        assets.find((a) => assetName(a).toLowerCase() === MANIFEST_ASSET_NAME && a.browser_download_url) ||
        assets.find((a) => /manifest.*\.json$/i.test(assetName(a)) && a.browser_download_url) ||
        null
    );
}

// Fallback for releases without a manifest asset: the Chrome extension ZIP.
function findChromeAsset(release) {
    const assets = Array.isArray(release && release.assets) ? release.assets : [];
    const zips = assets.filter((a) => /\.zip$/i.test(assetName(a)) && a.browser_download_url && !/\.(sig|sha256)$/i.test(assetName(a)));
    const chrome = zips.find((a) => /^Trust5-Chrome-v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.zip$/i.test(assetName(a))) || zips.find((a) => /chrome/i.test(assetName(a)));
    if (!chrome) return null;
    const match = /^Trust5-Chrome-v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.zip$/i.exec(assetName(chrome));
    const sha256 = cleanSha256(chrome.digest) || cleanSha256(chrome.sha256);
    return {
        name: safeName(assetName(chrome), "Trust5-Chrome.zip"),
        url: isHttpsUrl(chrome.browser_download_url) ? new URL(chrome.browser_download_url).toString() : "",
        sha256,
        size: Number.isFinite(Number(chrome.size)) ? Math.max(0, Math.floor(Number(chrome.size))) : 0,
        versionFromName: match ? match[1] : "",
    };
}

// Compare the newest release with the installed extension version. `manifest`
// is the already-downloaded, parsed manifest JSON for that release (or null to
// use the release asset fallback). Returns the chosen update or null.
function selectExtensionUpdate({ releases, manifest = null, currentVersion, channel = DEFAULT_CHANNEL, manifestRelease = null } = {}) {
    const chosen = normalizeChannel(channel);
    const current = String(currentVersion || "").trim();
    if (!parseVersion(current)) return null;
    let release = manifestRelease || null;
    if (!release) {
        // With a manifest, look for the newest release that has one; otherwise
        // fall back to the newest release with a verifiable Chrome ZIP.
        release = chooseRelease(releases, { channel: chosen });
    }
    if (!release) return null;
    const version = releaseVersionOf(release);
    if (!version) return null;
    const releaseChannel = releaseChannelOf(release, version);
    if (!channelAllows(releaseChannel, chosen)) return null;

    let candidate = null;
    if (manifest) {
        let checked;
        try {
            checked = validateReleaseManifest(manifest);
        } catch (_) {
            return null;
        }
        if (checked.version !== version) return null;
        if (!channelAllows(checked.channel, chosen)) return null;
        candidate = {
            version: checked.version,
            extensionVersion: checked.extensionVersion,
            companionVersion: checked.companionVersion,
            channel: checked.channel,
            notes: checked.notes,
            publishedAt: checked.publishedAt || release.published_at || null,
            minSupportedVersion: checked.minSupportedVersion,
            migrations: checked.migrations,
            chrome: checked.packages.chrome,
            release: checked.packages.release,
            source: "manifest",
            releaseUrl: typeof release.html_url === "string" ? release.html_url : "",
        };
    } else {
        const asset = findChromeAsset(release);
        if (!asset || !asset.url || !asset.sha256) return null;
        candidate = {
            version,
            extensionVersion: asset.versionFromName || version,
            companionVersion: "",
            channel: releaseChannel,
            notes: sanitizeNotes(release.body),
            publishedAt: release.published_at || null,
            minSupportedVersion: "",
            migrations: [],
            chrome: { name: asset.name, url: asset.url, sha256: asset.sha256, size: asset.size },
            release: null,
            source: "release-asset",
            releaseUrl: typeof release.html_url === "string" ? release.html_url : "",
        };
    }
    const compareTo = candidate.extensionVersion || candidate.version;
    if (!isNewerVersion(compareTo, current)) return null;
    return {
        ...candidate,
        requiresManual: !!(candidate.minSupportedVersion && isNewerVersion(candidate.minSupportedVersion, current)),
    };
}

async function sha256Hex(bytes) {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle) throw new Error("SHA-256 is not available here.");
    const digest = await subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function isZip(bytes) {
    return bytes instanceof Uint8Array && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

// Check a downloaded package before anything uses it: bounded size, ZIP header,
// size match and SHA-256 match against the manifest or release digest.
async function verifyDownloadedPackage(bytes, { sha256, size = 0, maxBytes = MAX_DOWNLOAD_BYTES } = {}) {
    if (!(bytes instanceof Uint8Array)) throw new Error("The update package is not binary data.");
    if (bytes.length > maxBytes) throw new Error("The update package is larger than Trust5 allows.");
    if (!isZip(bytes)) throw new Error("The downloaded file is not a ZIP package.");
    const expected = cleanSha256(sha256);
    if (!expected) throw new Error("The update has no valid SHA-256 checksum.");
    if (Number.isFinite(Number(size)) && Number(size) > 0 && bytes.length !== Number(size)) {
        throw new Error("The update package size does not match the release.");
    }
    const actual = await sha256Hex(bytes);
    if (actual !== expected) throw new Error("The update package did not match its SHA-256 checksum.");
    return { sha256: actual, bytes: bytes.length };
}

function appendHistory(list, entry, max = HISTORY_MAX) {
    const current = Array.isArray(list) ? list.filter((item) => item && typeof item === "object") : [];
    if (!entry || typeof entry !== "object") return current.slice(0, max);
    const clean = {
        version: String(entry.version || "").slice(0, 40),
        channel: normalizeChannel(entry.channel),
        component: String(entry.component || "extension").slice(0, 40),
        outcome: String(entry.outcome || "checked").slice(0, 40),
        at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : Date.now(),
        message: sanitizeNotes(entry.message, 300),
    };
    return [clean, ...current].slice(0, Math.max(1, max));
}

function describeUpdateState(status) {
    return STATUS_TEXT[status] || STATUS_TEXT.idle;
}

// Retry with exponential backoff after failed checks: 5 min, 10 min, 20 min,
// 40 min, then capped at 60 min. Offline operation never spams GitHub.
function backoffDelayMs(failures, baseMs = 5 * 60 * 1000, capMs = CHECK_MINUTES * 60 * 1000) {
    const count = Math.max(1, Math.min(10, Number(failures) || 1));
    return Math.min(capMs, baseMs * Math.pow(2, count - 1));
}

function shouldCheck({ lastCheckedAt = 0, now = Date.now(), failures = 0, intervalMs = CHECK_MINUTES * 60 * 1000 } = {}) {
    if (!lastCheckedAt) return true;
    const wait = failures > 0 ? backoffDelayMs(failures) : intervalMs;
    return now - lastCheckedAt >= wait;
}

function updateFileName(update) {
    const version = String((update && (update.version || update.extensionVersion)) || "update").replace(/[^0-9A-Za-z.-]/g, "_");
    return "trust5-chrome-v" + version + ".zip";
}

module.exports = {
    EXT_UPDATE_SCHEMA,
    EXT_UPDATE_CHANNELS,
    DEFAULT_CHANNEL,
    RELEASES_URL,
    HISTORY_MAX,
    CHECK_MINUTES,
    MAX_DOWNLOAD_BYTES,
    MANIFEST_ASSET_NAME,
    normalizeChannel,
    parseVersion,
    compareVersions,
    isNewerVersion,
    channelAllows,
    cleanSha256,
    isHttpsUrl,
    sanitizeNotes,
    validateReleaseManifest,
    chooseRelease,
    releaseChannelOf,
    findManifestAsset,
    findChromeAsset,
    selectExtensionUpdate,
    sha256Hex,
    isZip,
    verifyDownloadedPackage,
    appendHistory,
    describeUpdateState,
    backoffDelayMs,
    shouldCheck,
    updateFileName,
};
