"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");

const TRUST5_RELEASE_PUBLIC_KEY = fs.readFileSync(require("node:path").join(__dirname, "..", "release-public-key.pem"), "utf8");

function verifyPackageSignature(packagePath, signaturePath) {
    if (!packagePath || !signaturePath) throw new Error("Package and signature paths are required.");
    const packageBytes = fs.readFileSync(packagePath);
    const encoded = fs.readFileSync(signaturePath, "utf8").trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error("Release signature is not valid base64.");
    const signature = Buffer.from(encoded, "base64");
    if (signature.length !== 64) throw new Error("Release signature has an invalid length.");
    const publicKey = crypto.createPublicKey(TRUST5_RELEASE_PUBLIC_KEY);
    if (!crypto.verify(null, packageBytes, publicKey, signature)) {
        throw new Error("Trust5 release publisher signature verification failed.");
    }
    return true;
}

if (require.main === module) {
    try {
        const args = process.argv.slice(2);
        const get = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ""; };
        verifyPackageSignature(get("--file"), get("--signature"));
        process.stdout.write("Trust5 publisher signature verified.\n");
    } catch (error) {
        process.stderr.write("Trust5 signature verification failed: " + error.message + "\n");
        process.exitCode = 1;
    }
}
module.exports = { verifyPackageSignature, TRUST5_RELEASE_PUBLIC_KEY };
