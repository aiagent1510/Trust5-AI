"use strict";
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
function encodeBase64Url(bytes) {
    let binary = "";
    const values = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (let offset = 0; offset < values.length; offset += 0x8000) binary += String.fromCharCode(...values.subarray(offset, offset + 0x8000));
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decodeBase64Url(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Encrypted settings backup is malformed.");
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
async function deriveSyncKey(pairingToken) {
    const token = String(pairingToken || "").trim();
    if (token.length < 32) throw new Error("Pair the local Companion before syncing; its pairing token is required.");
    const cryptoApi = globalThis.crypto;
    if (!cryptoApi?.subtle) throw new Error("This browser does not provide secure profile encryption.");
    const material = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode("Trust5 encrypted settings sync v1:" + token));
    return cryptoApi.subtle.importKey("raw", material, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
async function encryptProfileSnapshot(snapshot, pairingToken, now = new Date().toISOString()) {
    const cryptoApi = globalThis.crypto;
    const serialized = JSON.stringify(snapshot);
    if (new TextEncoder().encode(serialized).byteLength > MAX_SNAPSHOT_BYTES) throw new Error("Settings snapshot exceeds the 4 MB limit.");
    const key = await deriveSyncKey(pairingToken);
    const iv = cryptoApi.getRandomValues(new Uint8Array(12));
    const ciphertext = await cryptoApi.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(serialized));
    return { version: 1, updatedAt: now, iv: encodeBase64Url(iv), ciphertext: encodeBase64Url(ciphertext) };
}
async function decryptProfileSnapshot(envelope, pairingToken) {
    if (!envelope || envelope.version !== 1 || typeof envelope.updatedAt !== "string") throw new Error("Unsupported encrypted settings backup.");
    const iv = decodeBase64Url(envelope.iv);
    if (iv.length !== 12) throw new Error("Encrypted settings backup has an invalid initialization vector.");
    const ciphertext = decodeBase64Url(envelope.ciphertext);
    if (ciphertext.byteLength > MAX_SNAPSHOT_BYTES) throw new Error("Settings snapshot exceeds the 4 MB limit.");
    const key = await deriveSyncKey(pairingToken);
    try {
        const plaintext = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
        const snapshot = JSON.parse(new TextDecoder().decode(plaintext));
        if (!snapshot || snapshot.version !== 1 || typeof snapshot.updatedAt !== "string" || !snapshot.categories || typeof snapshot.categories !== "object") throw new Error("Snapshot contents are invalid.");
        return snapshot;
    } catch (error) {
        throw new Error(error.message === "Snapshot contents are invalid." ? error.message : "Could not decrypt settings. Check that this is the same Trust5 Companion pairing token.");
    }
}
module.exports = { MAX_SNAPSHOT_BYTES, encryptProfileSnapshot, decryptProfileSnapshot };
