"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSecretVault } = require("./secretVault");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-vault-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "secrets.dpapi");
  const protect = (plain) => "dpapi-test:" + Buffer.from(plain, "utf8").toString("base64");
  const unprotect = (cipher) => {
    if (!cipher.startsWith("dpapi-test:")) throw new Error("invalid test ciphertext");
    return Buffer.from(cipher.slice(11), "base64").toString("utf8");
  };
  return { filePath, protect, unprotect, vault: createSecretVault({ filePath, protect, unprotect }) };
}

test("DPAPI vault stores, reads, lists and deletes provider secrets", (t) => {
  const { filePath, vault } = fixture(t);
  const secret = "sk-live-" + "x".repeat(64);
  vault.set("openai", secret);
  vault.set("mcpServerTokens", { server_1: "token-123" });
  vault.set("profile_model-123", "profile-specific-key");
  vault.set("agent_openbot", "agent-scoped-token");
  assert.equal(vault.get("openai"), secret);
  assert.deepEqual(vault.get("mcpServerTokens"), { server_1: "token-123" });
  assert.equal(vault.get("profile_model-123"), "profile-specific-key");
  assert.equal(vault.get("agent_openbot"), "agent-scoped-token");
  assert.deepEqual(vault.list(), ["agent_openbot", "mcpServerTokens", "openai", "profile_model-123"]);
  assert.equal(fs.readFileSync(filePath, "utf8").includes(secret), false);
  assert.equal(vault.delete("openai"), true);
  assert.equal(vault.get("openai"), null);
  assert.equal(vault.delete("openai"), false);
});

test("vault rejects unapproved names, malformed MCP records and oversized secrets", (t) => {
  const { vault } = fixture(t);
  assert.throws(() => vault.set("../config", "bad"), /Unsupported secret name/);
  assert.throws(() => vault.set("openai", "x".repeat(8193)), /8 KB limit/);
  assert.throws(() => vault.set("mcpServerTokens", { "../bad": "token" }), /MCP token record/);
});

test("failed encryption preserves the last known-good vault", (t) => {
  const { filePath, vault, unprotect } = fixture(t);
  vault.set("openai", "known-good");
  const broken = createSecretVault({ filePath, unprotect, protect: () => { throw new Error("DPAPI unavailable"); } });
  assert.throws(() => broken.set("gemini", "new-secret"), /DPAPI unavailable/);
  assert.equal(vault.get("openai"), "known-good");
  assert.equal(vault.get("gemini"), null);
});

test("vault rejects malformed encrypted data instead of silently resetting it", (t) => {
  const { filePath, vault } = fixture(t);
  fs.writeFileSync(filePath, "not-a-valid-ciphertext");
  assert.throws(() => vault.get("openai"), /invalid test ciphertext/);
});
