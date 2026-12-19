"use strict";

const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { verifySignedEnvelope } = require("./releaseSignature");

const DEFAULT_FEED = "https://api.github.com/repos/aiagent1510/Trust5-AI/releases?per_page=30";
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CHECKSUM_ASSET_RE = /^Trust5-Release-v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)-([a-f0-9]{64})\.zip$/i;
const SIGNED_MANIFEST_ASSET_RE = /^Trust5-Update-v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\.json$/i;

function requestJson(url, timeoutMs = 10000, redirects = 0) {
    return new Promise((resolve, reject) => {
        let parsed;
        try { parsed = new URL(url); } catch (_) { return reject(new Error("Invalid update feed URL.")); }
        if (parsed.protocol !== "https:") return reject(new Error("Update feed must use HTTPS."));
        const req = https.get(parsed, { headers: { accept: "application/json", "user-agent": "Trust5-Updater" } }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
                const location = res.headers.location;
                res.resume();
                if (!location || redirects >= 5) return reject(new Error("Update feed redirect limit exceeded."));
                const next = new URL(location, parsed);
                if (next.protocol !== "https:") return reject(new Error("Update feed redirect must use HTTPS."));
                return resolve(requestJson(next.toString(), timeoutMs, redirects + 1));
            }
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error("Update feed returned HTTP " + res.statusCode + "."));
            }
            const chunks = [];
            let size = 0;
            res.on("data", (chunk) => {
                size += chunk.length;
                if (size > 524288) req.destroy(new Error("Update feed is too large."));
                else chunks.push(chunk);
            });
            res.on("end", () => {
                try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
                catch (_) { reject(new Error("Update feed contains invalid JSON.")); }
            });
        });
        req.setTimeout(timeoutMs, () => req.destroy(new Error("Update feed request timed out.")));
        req.on("error", reject);
    });
}

function validateManifest(m, channel = "stable") {
    if (!m || m.channel !== channel || !VERSION_RE.test(m.version || "") ||
        typeof m.packageUrl !== "string" || !/^[a-f0-9]{64}$/i.test(m.sha256 || "")) {
        throw new Error("Update manifest is invalid.");
    }
    const u = new URL(m.packageUrl);
    if (u.protocol !== "https:" || u.username || u.password) {
        throw new Error("Update package must use credential-free HTTPS.");
    }
    return {
        channel,
        version: m.version,
        packageUrl: u.toString(),
        sha256: m.sha256.toLowerCase(),
        notes: String(m.notes || "").slice(0, 4000),
        publishedAt: m.publishedAt || null,
    };
}

function validateSignedManifest(envelope, channel, publicKey) {
    const manifest = verifySignedEnvelope(envelope, publicKey);
    return validateManifest(manifest, channel);
}

function loadPinnedPublicKey(options = {}) {
    if (typeof options.publicKey === "string" && options.publicKey.trim()) return options.publicKey;
    const fromEnv = process.env.TRUST5_UPDATE_PUBLIC_KEY;
    if (typeof fromEnv === "string" && fromEnv.trim()) return fromEnv;
    const keyPath = options.publicKeyPath || path.resolve(__dirname, "..", "update-public-key.pem");
    try {
        const fromFile = fs.readFileSync(keyPath, "utf8");
        if (fromFile.trim()) return fromFile;
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
    throw new Error("Trust5 update signing public key is not configured. Add tools/trust5-companion/update-public-key.pem.");
}

function compareVersions(a, b) {
    const parse = (v) => {
        const m = String(v).match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
        return m ? { n: m.slice(1, 4).map(Number), pre: m[4] ? m[4].split(".") : null } : null;
    };
    const x = parse(a), y = parse(b);
    if (!x || !y) return 0;
    for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] - y.n[i];
    if (!x.pre && !y.pre) return 0;
    if (!x.pre) return 1;
    if (!y.pre) return -1;
    for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
        if (x.pre[i] === undefined) return -1;
        if (y.pre[i] === undefined) return 1;
        if (x.pre[i] === y.pre[i]) continue;
        const xn = /^\d+$/.test(x.pre[i]), yn = /^\d+$/.test(y.pre[i]);
        if (xn && yn) return Number(x.pre[i]) - Number(y.pre[i]);
        if (xn !== yn) return xn ? -1 : 1;
        return x.pre[i].localeCompare(y.pre[i]);
    }
    return 0;
}

function releaseManifest(releases, channel) {
    if (!Array.isArray(releases)) throw new Error("GitHub release feed returned an unexpected response.");
    const candidates = releases.filter((r) => r && !r.draft && (channel === "beta" || !r.prerelease)).map((r) => {
        const tag = String(r.tag_name || "").replace(/^v/, "");
        if (channel === "stable" && tag.includes("-")) return null;
        for (const asset of r.assets || []) {
            const match = String(asset.name || "").match(CHECKSUM_ASSET_RE);
            if (!match || match[1] !== tag) continue;
            return { channel, version: tag, packageUrl: asset.browser_download_url, sha256: match[2], notes: String(r.body || "").slice(0, 4000), publishedAt: r.published_at || null };
        }
        return null;
    }).filter(Boolean).sort((a, b) => compareVersions(b.version, a.version));
    if (!candidates.length) throw new Error("No published Trust5 " + channel + " release with a verified SHA-256 asset was found.");
    return validateManifest(candidates[0], channel);
}

function signedReleaseCandidates(releases, channel) {
    if (!Array.isArray(releases)) throw new Error("GitHub release feed returned an unexpected response.");
    return releases.filter((r) => r && !r.draft && (channel === "beta" || !r.prerelease)).map((r) => {
        const tag = String(r.tag_name || "").replace(/^v/, "");
        if (!VERSION_RE.test(tag)) return null;
        if (channel === "stable" && tag.includes("-")) return null;
        for (const asset of r.assets || []) {
            const match = String(asset.name || "").match(SIGNED_MANIFEST_ASSET_RE);
            if (!match || match[1] !== tag || !asset.browser_download_url) continue;
            return { version: tag, release: r, asset };
        }
        return null;
    }).filter(Boolean).sort((a, b) => compareVersions(b.version, a.version));
}

async function signedReleaseManifest(releases, channel, publicKey, request = requestJson) {
    const candidates = signedReleaseCandidates(releases, channel);
    if (!candidates.length) throw new Error("No published Trust5 " + channel + " release with a signed update manifest was found.");
    const candidate = candidates[0];
    const envelope = await request(candidate.asset.browser_download_url);
    const update = validateSignedManifest(envelope, channel, publicKey);
    if (update.version !== candidate.version) throw new Error("Signed update manifest version does not match its release tag.");
    const packageAsset = (candidate.release.assets || []).find((asset) => asset && asset.browser_download_url === update.packageUrl);
    if (!packageAsset) throw new Error("Signed update manifest package URL does not match a release asset.");
    const match = String(packageAsset.name || "").match(CHECKSUM_ASSET_RE);
    if (!match || match[1] !== update.version || match[2].toLowerCase() !== update.sha256) {
        throw new Error("Signed update manifest checksum does not match the release package asset.");
    }
    return update;
}

async function checkForUpdate({ currentVersion = "0.1.0", channel = "stable", publicKey, feedUrl, request = requestJson } = {}) {
    if (channel !== "stable" && channel !== "beta") throw new Error("Update channel must be stable or beta.");
    const key = publicKey || loadPinnedPublicKey();
    const customFeed = feedUrl || (channel === "beta" ? (process.env.TRUST5_UPDATE_FEED_URL_BETA || "") : (process.env.TRUST5_UPDATE_FEED_URL || ""));
    const feedData = await request(customFeed || DEFAULT_FEED);
    const update = customFeed
        ? validateSignedManifest(feedData, channel, key)
        : await signedReleaseManifest(feedData, channel, key, request);
    return { currentVersion, channel, updateAvailable: compareVersions(update.version, currentVersion) > 0, update };
}

function startInstaller(update, installRoot, scriptPath, { spawnImpl = spawn } = {}) {
    if (process.platform !== "win32") throw new Error("Automatic installation is supported on Windows only.");
    if (!path.win32.isAbsolute(installRoot) || !path.win32.isAbsolute(scriptPath) || !fs.existsSync(scriptPath)) {
        throw new Error("Updater configuration is incomplete.");
    }
    if (!VERSION_RE.test(update.version || "")) throw new Error("Updater version is invalid.");
    const args = [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath,
        "-PackageUrl", update.packageUrl,
        "-ExpectedSha256", update.sha256,
        "-ExpectedVersion", update.version,
        "-InstallRoot", installRoot,
    ];
    const child = spawnImpl("powershell.exe", args, { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
    return { accepted: true, pid: child.pid || null };
}

module.exports = {
    DEFAULT_FEED,
    validateManifest,
    validateSignedManifest,
    loadPinnedPublicKey,
    compareVersions,
    releaseManifest,
    signedReleaseCandidates,
    signedReleaseManifest,
    checkForUpdate,
    startInstaller,
};
