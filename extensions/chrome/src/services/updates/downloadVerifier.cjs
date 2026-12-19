"use strict";
async function fetchVerifiedAsset(asset, { fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto } = {}) {
    if (!asset || typeof asset.url !== "string" || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > 200 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(String(asset.sha256 || ""))) {
        throw new Error("The Trust5 update asset metadata is invalid.");
    }
    const url = new URL(asset.url);
    if (url.protocol !== "https:" || url.hostname !== "github.com" || !url.pathname.startsWith("/aiagent1510/Trust5-AI/releases/download/")) throw new Error("The update asset URL is not from the official Trust5 release repository.");
    const response = await fetchImpl(url.toString(), { redirect: "follow", cache: "no-store", credentials: "omit" });
    if (!response.ok) throw new Error("Package download returned HTTP " + response.status + ".");
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== asset.size) throw new Error("Downloaded size does not match GitHub release metadata.");
    if (!cryptoImpl?.subtle?.digest) throw new Error("This browser cannot verify SHA-256; the package was not saved.");
    const digest = await cryptoImpl.subtle.digest("SHA-256", bytes);
    const actual = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    if (actual !== String(asset.sha256).toLowerCase()) throw new Error("SHA-256 verification failed. The package was not saved.");
    return { bytes, sha256: actual };
}
module.exports = { fetchVerifiedAsset };
