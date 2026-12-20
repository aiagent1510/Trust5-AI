"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadConfig, saveConfig, encryptedPath } = require("./dpapiConfig");

test("DPAPI config round-trips through injected current-user protector without writing plaintext", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-dpapi-"));
    const configPath = path.join(dir, "companion-config.json");
    const secret = "a".repeat(64);
    const protect = (plain) => Buffer.from(plain, "utf8").toString("base64");
    const unprotect = (cipher) => Buffer.from(cipher, "base64").toString("utf8");
    try {
        const securePath = saveConfig({ token: secret, extensionId: "abcdefghijklmnopabcdefghijklmnop" }, { configPath, protect });
        assert.equal(securePath, encryptedPath(configPath));
        assert.equal(fs.existsSync(configPath), false);
        assert.equal(fs.readFileSync(securePath, "utf8").includes(secret), false);
        assert.deepEqual(loadConfig({ configPath, unprotect }), { token: secret, extensionId: "abcdefghijklmnopabcdefghijklmnop" });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("legacy plaintext config migrates only after encrypted file is written", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-dpapi-migrate-"));
    const configPath = path.join(dir, "companion-config.json");
    const secret = "b".repeat(64);
    const protect = (plain) => "sealed:" + Buffer.from(plain).toString("base64");
    const unprotect = (cipher) => Buffer.from(cipher.slice(7), "base64").toString();
    try {
        fs.writeFileSync(configPath, JSON.stringify({ token: secret, extensionId: "abcdefghijklmnopabcdefghijklmnop" }));
        assert.deepEqual(loadConfig({ configPath, protect }), { token: secret, extensionId: "abcdefghijklmnopabcdefghijklmnop" });
        assert.equal(fs.existsSync(configPath), false);
        assert.ok(fs.existsSync(encryptedPath(configPath)));
        assert.deepEqual(loadConfig({ configPath, unprotect }), { token: secret, extensionId: "abcdefghijklmnopabcdefghijklmnop" });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("failed encryption leaves the legacy plaintext file intact for recovery", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-dpapi-fail-"));
    const configPath = path.join(dir, "companion-config.json");
    try {
        fs.writeFileSync(configPath, JSON.stringify({ token: "c".repeat(64), extensionId: "abcdefghijklmnopabcdefghijklmnop" }));
        assert.throws(() => loadConfig({ configPath, protect: () => { throw new Error("DPAPI unavailable"); } }), /DPAPI unavailable/);
        assert.ok(fs.existsSync(configPath));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
