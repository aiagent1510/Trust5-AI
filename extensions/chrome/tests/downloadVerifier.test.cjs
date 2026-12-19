const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { fetchVerifiedAsset } = require("../src/services/updates/downloadVerifier.cjs");
const url = "https://github.com/aiagent1510/Trust5-AI/releases/download/v1.2.0/Trust5-Chrome-Extension.zip";
async function digest(bytes) {
    const hash = await webcrypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
const response = (status, bytes) => ({ ok: status >= 200 && status < 300, status, arrayBuffer: async () => bytes });

test("verified downloader saves bytes only when official metadata size and SHA-256 match", async () => {
    const bytes = new TextEncoder().encode("trusted test ZIP payload").buffer;
    let request;
    const verified = await fetchVerifiedAsset({ url, size: bytes.byteLength, sha256: await digest(bytes) }, {
        fetchImpl: async (input, options) => { request = { input, options }; return response(200, bytes); }, cryptoImpl: webcrypto,
    });
    assert.deepEqual([...new Uint8Array(verified.bytes)], [...new Uint8Array(bytes)]);
    assert.equal(verified.sha256, await digest(bytes));
    assert.equal(request.input, url);
    assert.equal(request.options.credentials, "omit");
    assert.equal(request.options.redirect, "follow");
});

test("verified downloader rejects altered, truncated, oversized, unavailable, and non-official assets", async () => {
    const bytes = new TextEncoder().encode("payload").buffer;
    const valid = { url, size: bytes.byteLength, sha256: await digest(bytes) };
    await assert.rejects(fetchVerifiedAsset({ ...valid, sha256: "0".repeat(64) }, { fetchImpl: async () => response(200, bytes), cryptoImpl: webcrypto }), /SHA-256/);
    await assert.rejects(fetchVerifiedAsset({ ...valid, size: bytes.byteLength + 1 }, { fetchImpl: async () => response(200, bytes), cryptoImpl: webcrypto }), /size/);
    await assert.rejects(fetchVerifiedAsset(valid, { fetchImpl: async () => response(503, bytes), cryptoImpl: webcrypto }), /HTTP 503/);
    await assert.rejects(fetchVerifiedAsset({ ...valid, url: "https://evil.example/aiagent1510/Trust5-AI/releases/download/v1/file.zip" }, { fetchImpl: async () => response(200, bytes), cryptoImpl: webcrypto }), /official/);
    await assert.rejects(fetchVerifiedAsset(valid, { fetchImpl: async () => response(200, bytes), cryptoImpl: {} }), /cannot verify SHA-256/);
});
