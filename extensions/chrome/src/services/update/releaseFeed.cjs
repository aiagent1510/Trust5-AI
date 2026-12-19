"use strict";

/**
 * Trust5 release feed client (CommonJS).
 *
 * Fetches release metadata from the GitHub repository. Returns normalized
 * release entries (version, channel, assets, publishedAt, body) and never
 * reveals secrets. Intended for the Update Manager UI — the user always
 * initiates an update; nothing downloads or installs automatically.
 *
 * Release channels are derived from the GitHub tag name:
 *   - tags starting with "v" and containing "-beta" → beta channel
 *   - all other version tags → stable channel
 */

const GITHUB_REPO = "aiagent1510/Trust5-AI";
const GITHUB_API = "https://api.github.com";

function parseVersion(tag) {
    // Strip leading "v" and split into numeric components.
    const clean = String(tag || "").replace(/^v/i, "");
    const parts = clean.split(/[.-]/).map((p) => Number(p) || 0);
    return { major: parts[0] || 0, minor: parts[1] || 0, patch: parts[2] || 0, raw: clean };
}

function versionGt(a, b) {
    const pa = parseVersion(a);
    const pb = parseVersion(b);
    if (pa.major !== pb.major) return pa.major > pb.major;
    if (pa.minor !== pb.minor) return pa.minor > pb.minor;
    return pa.patch > pb.patch;
}

function channelFor(tag) {
    const t = String(tag || "").toLowerCase();
    return t.includes("-beta") || t.includes("-rc") ? "beta" : "stable";
}

async function fetchJson(url, { signal, timeoutMs = 15000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const abort = signal ? signal : controller;
    try {
        const res = await fetch(url, { signal: abort.signal, headers: { Accept: "application/vnd.github+json" } });
        if (!res.ok) throw new Error(`GitHub API returned ${res.status} ${res.statusText}`);
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

/**
 * List releases from GitHub, newest first. Returns normalized entries.
 * @param {Object} opts
 * @param {string} [opts.channel] - "stable" | "beta" | null (all)
 * @param {number} [opts.limit] - max releases to return
 * @returns {Promise<Array<{version, tag, channel, body, publishedAt, assets, downloadUrl}>>}
 */
async function listReleases({ channel = null, limit = 10 } = {}) {
    const data = await fetchJson(`${GITHUB_API}/repos/${GITHUB_REPO}/releases?per_page=${limit}`);
    if (!Array.isArray(data)) return [];
    return data
        .map((r) => {
            const tag = r.tag_name || "";
            const ch = channelFor(tag);
            if (channel && ch !== channel) return null;
            const assets = (r.assets || []).map((a) => ({
                name: a.name || "",
                url: a.browser_download_url || a.url || "",
                size: a.size || 0,
                // GitHub doesn't expose SHA256 via the public releases API without
                // auth; the caller verifies against a separately published checksum.
                sha256: null,
            }));
            const zipAsset = assets.find((a) => a.name.endsWith(".zip")) || assets[0] || {};
            return {
                version: tag.replace(/^v/i, ""),
                tag,
                channel: ch,
                body: r.body || "",
                publishedAt: r.published_at || null,
                prerelease: Boolean(r.prerelease),
                assets,
                downloadUrl: zipAsset.url || `https://github.com/${GITHUB_REPO}/releases/tag/${tag}`,
            };
        })
        .filter(Boolean);
}

/**
 * Fetch the latest release (stable by default). Returns null if none found.
 */
async function latestRelease({ channel = "stable" } = {}) {
    const releases = await listReleases({ channel, limit: 20 });
    if (!releases.length) return null;
    return releases[0];
}

/**
 * Check whether a candidate version is newer than the current version.
 */
function isNewerThan(candidate, current) {
    if (!candidate || !current) return false;
    return versionGt(candidate, current);
}

module.exports = { listReleases, latestRelease, isNewerThan, parseVersion, channelFor, versionGt };
module.exports.default = module.exports;
