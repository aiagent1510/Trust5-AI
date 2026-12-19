"use strict";
const OFFICIAL_OWNER = "aiagent1510";
const OFFICIAL_REPO = "Trust5-AI";
const API_URL = `https://api.github.com/repos/${OFFICIAL_OWNER}/${OFFICIAL_REPO}/releases?per_page=100`;
const MAX_RELEASES = 100;
const MAX_ASSET_BYTES = 200 * 1024 * 1024;
const ASSET_NAMES = Object.freeze({ extension: "Trust5-Chrome-Extension.zip", companion: "Trust5-Platform-Companion-Windows.zip" });
function parseVersion(value) {
    const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value || ""));
    if (!match) return null;
    return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] ? match[4].split(".") : [] };
}
function compareVersions(left, right) {
    const a = parseVersion(left); const b = parseVersion(right);
    if (!a || !b) throw new Error("Cannot compare invalid Trust5 version numbers.");
    for (const key of ["major", "minor", "patch"]) if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
    if (!a.prerelease.length && b.prerelease.length) return 1;
    if (a.prerelease.length && !b.prerelease.length) return -1;
    for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index++) {
        if (a.prerelease[index] === undefined) return -1;
        if (b.prerelease[index] === undefined) return 1;
        const ai = /^\d+$/.test(a.prerelease[index]) ? Number(a.prerelease[index]) : null;
        const bi = /^\d+$/.test(b.prerelease[index]) ? Number(b.prerelease[index]) : null;
        if (ai !== null && bi !== null && ai !== bi) return ai < bi ? -1 : 1;
        if (ai !== null && bi === null) return -1;
        if (ai === null && bi !== null) return 1;
        if (ai === null && bi === null && a.prerelease[index] !== b.prerelease[index]) return a.prerelease[index] < b.prerelease[index] ? -1 : 1;
    }
    return 0;
}
function normalizeReleaseList(value) {
    if (!Array.isArray(value) || value.length > MAX_RELEASES) throw new Error("The Trust5 release feed returned an invalid response.");
    return value.filter((release) => release && !release.draft && typeof release.tag_name === "string" && parseVersion(release.tag_name) && Array.isArray(release.assets));
}
function selectRelease(value, channel = "stable") {
    const releases = normalizeReleaseList(value).filter((release) => channel === "beta" || !release.prerelease);
    releases.sort((a, b) => compareVersions(b.tag_name, a.tag_name));
    return releases[0] || null;
}
function getReleaseAsset(release, component) {
    const name = ASSET_NAMES[component];
    if (!name) throw new Error("Unknown Trust5 update component.");
    const asset = release?.assets?.find((item) => item?.name === name);
    if (!asset) return null;
    const url = new URL(String(asset.browser_download_url || ""));
    if (url.protocol !== "https:" || url.hostname !== "github.com" || !url.pathname.startsWith(`/${OFFICIAL_OWNER}/${OFFICIAL_REPO}/releases/download/`)) throw new Error("The release asset URL is not from the official Trust5 GitHub repository.");
    if (!Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > MAX_ASSET_BYTES) throw new Error("The release asset has an invalid or excessive size.");
    const digest = /^sha256:([a-f0-9]{64})$/i.exec(String(asset.digest || ""));
    if (!digest) throw new Error("This asset has no GitHub-published SHA-256 digest; download is disabled until a verifiable release is published.");
    return { name, url: url.toString(), size: asset.size, sha256: digest[1].toLowerCase() };
}
function isUpdateAvailable(currentVersion, release) {
    return Boolean(release && compareVersions(release.tag_name, currentVersion) > 0);
}
module.exports = { OFFICIAL_OWNER, OFFICIAL_REPO, API_URL, MAX_RELEASES, MAX_ASSET_BYTES, ASSET_NAMES, parseVersion, compareVersions, normalizeReleaseList, selectRelease, getReleaseAsset, isUpdateAvailable };
