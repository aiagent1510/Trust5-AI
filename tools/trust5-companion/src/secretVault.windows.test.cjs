"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSecretVault } = require("./secretVault");

test("real Windows DPAPI vault protects and restores provider and per-profile keys", {
  skip: process.platform !== "win32",
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-real-dpapi-vault-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "secrets.dpapi");
  const first = createSecretVault({ filePath });
  const providerKey = "trust5-windows-dpapi-provider-fixture";
  const profileKey = "trust5-windows-dpapi-profile-fixture";
  first.set("openai", providerKey);
  first.set("profile_openai-profile_fixture", profileKey);
  const encrypted = fs.readFileSync(filePath, "utf8");
  assert.equal(encrypted.includes(providerKey), false);
  assert.equal(encrypted.includes(profileKey), false);

  const second = createSecretVault({ filePath });
  assert.equal(second.get("openai"), providerKey);
  assert.equal(second.get("profile_openai-profile_fixture"), profileKey);
  assert.deepEqual(second.list(), ["openai", "profile_openai-profile_fixture"]);
  second.delete("openai");
  assert.equal(first.get("openai"), null);
});
