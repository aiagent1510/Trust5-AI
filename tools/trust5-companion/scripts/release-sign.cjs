#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { signManifest, verifySignedEnvelope, publicKeysMatch } = require("../src/releaseSignature");

function usage() {
    console.error("Usage: release-sign.cjs generate | sign <manifest.json> <envelope.json> | build-and-sign <envelope.json>");
    process.exit(2);
}

function generate() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    console.log("Public key (save as tools/trust5-companion/update-public-key.pem):\n" + publicPem);
    console.log("Private key (save in GitHub Actions secret TRUST5_UPDATE_SIGNING_KEY, base64):\n" + Buffer.from(privatePem, "utf8").toString("base64"));
}

function signFile(manifestPath, outPath) {
    const secret = process.env.TRUST5_UPDATE_SIGNING_KEY;
    if (!secret || !secret.trim()) throw new Error("Set TRUST5_UPDATE_SIGNING_KEY to the base64 Ed25519 private key.");
    const pinnedPath = path.resolve(__dirname, "..", "update-public-key.pem");
    if (!fs.existsSync(pinnedPath)) throw new Error("Add the release public key at tools/trust5-companion/update-public-key.pem before signing.");
    const pinned = fs.readFileSync(pinnedPath, "utf8");
    if (!publicKeysMatch(secret, pinned)) throw new Error("TRUST5_UPDATE_SIGNING_KEY does not match the pinned update-public-key.pem.");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const envelope = signManifest(manifest, secret);
    verifySignedEnvelope(envelope, pinned);
    fs.writeFileSync(outPath, JSON.stringify(envelope, null, 2) + "\n", "utf8");
    console.log("Wrote signed release manifest: " + outPath);
}

function buildAndSign(outPath) {
    const manifest = {
        schema: "trust5.release-manifest.v1",
        channel: process.env.RELEASE_CHANNEL === "beta" ? "beta" : "stable",
        version: process.env.RELEASE_VERSION,
        packageUrl: process.env.RELEASE_PACKAGE_URL,
        sha256: process.env.RELEASE_SHA256,
        notes: process.env.RELEASE_NOTES || "",
        publishedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    };
    const tmp = outPath + ".manifest.tmp.json";
    fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    try { signFile(tmp, outPath); }
    finally { fs.rmSync(tmp, { force: true }); }
}

const [command, ...args] = process.argv.slice(2);
try {
    if (command === "generate" && !args.length) generate();
    else if (command === "sign" && args.length === 2) signFile(path.resolve(args[0]), path.resolve(args[1]));
    else if (command === "build-and-sign" && args.length === 1) buildAndSign(path.resolve(args[0]));
    else usage();
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
