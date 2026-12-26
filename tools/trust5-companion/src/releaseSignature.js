"use strict";

const crypto = require("node:crypto");

const ENVELOPE_SCHEMA = "trust5.signed-release-manifest.v1";

function decodeKey(value) {
    if (typeof value !== "string" || !value.trim()) throw new Error("Release signing key is missing.");
    const trimmed = value.trim();
    if (trimmed.startsWith("-----BEGIN")) return trimmed.replace(/\\n/g, "\n");
    const decoded = Buffer.from(trimmed, "base64");
    const text = decoded.toString("utf8").trim();
    if (text.startsWith("-----BEGIN")) return text;
    if (!decoded.length) throw new Error("Release signing key is invalid.");
    return decoded;
}

function canonicalize(value) {
    if (value === null || typeof value !== "object") {
        const encoded = JSON.stringify(value);
        if (encoded === undefined) throw new Error("Release manifest contains an unsupported value.");
        return encoded;
    }
    if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalize(value[key])).join(",") + "}";
}

function signingPayload(manifest) {
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
        throw new Error("Release manifest must be an object.");
    }
    return Buffer.from(canonicalize(manifest), "utf8");
}

function signManifest(manifest, privateKey) {
    const key = crypto.createPrivateKey(decodeKey(privateKey));
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Release signing key must be Ed25519.");
    const signature = crypto.sign(null, signingPayload(manifest), key).toString("base64");
    return { schema: ENVELOPE_SCHEMA, manifest, signature };
}

function verifySignedEnvelope(envelope, publicKey) {
    if (!envelope || typeof envelope !== "object" || envelope.schema !== ENVELOPE_SCHEMA) {
        throw new Error("Signed release manifest has an unexpected format.");
    }
    if (!envelope.manifest || typeof envelope.manifest !== "object" || Array.isArray(envelope.manifest)) {
        throw new Error("Signed release manifest is missing its manifest.");
    }
    if (typeof envelope.signature !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.signature)) {
        throw new Error("Signed release manifest is missing its signature.");
    }
    const signature = Buffer.from(envelope.signature, "base64");
    if (signature.length !== 64) throw new Error("Signed release manifest signature has an invalid length.");
    const key = crypto.createPublicKey(decodeKey(publicKey));
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Release verification key must be Ed25519.");
    let valid = false;
    try {
        valid = crypto.verify(null, signingPayload(envelope.manifest), key, signature);
    } catch (_) {
        valid = false;
    }
    if (!valid) throw new Error("Release manifest signature verification failed.");
    return envelope.manifest;
}

function derivePublicKeyPem(privateKey) {
    return crypto.createPublicKey(crypto.createPrivateKey(decodeKey(privateKey)))
        .export({ type: "spki", format: "pem" }).toString();
}

function publicKeysMatch(privateKey, publicKey) {
    const derived = crypto.createPublicKey(crypto.createPrivateKey(decodeKey(privateKey))).export({ type: "spki", format: "der" });
    const pinned = crypto.createPublicKey(decodeKey(publicKey)).export({ type: "spki", format: "der" });
    return derived.length === pinned.length && crypto.timingSafeEqual(derived, pinned);
}

module.exports = {
    ENVELOPE_SCHEMA,
    decodeKey,
    canonicalize,
    signManifest,
    verifySignedEnvelope,
    derivePublicKeyPem,
    publicKeysMatch,
};
