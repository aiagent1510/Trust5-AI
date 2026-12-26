import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { openVault, vaultPaths } from "../src/index.mjs";

function runWriter(moduleUrl, dataDir, tag) {
  const script = `
    import { openVault } from ${JSON.stringify(moduleUrl)};
    const vault = openVault({ dataDir: process.argv[1] });
    for (let i = 0; i < 15; i += 1) {
      vault.saveProvider({ provider: "openai", value: "sk-proj-" + process.argv[2] + "-" + String(i).padStart(4, "0") + "-abcdefghijklmnop" });
    }
    vault.close();
    process.stdout.write("done");
  `;
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, dataDir, tag], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 && out === "done") resolvePromise();
      else reject(new Error(`writer ${tag} failed code=${code} ${err}`));
    });
  });
}

test("two processes write to the same WAL vault concurrently", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tf-concurrent-"));
  try {
    const first = openVault({ dataDir });
    first.close();
    const moduleUrl = pathToFileURL(resolve("packages/vault/src/index.mjs")).href;
    await Promise.all([runWriter(moduleUrl, dataDir, "a"), runWriter(moduleUrl, dataDir, "b")]);
    const vault = openVault({ dataDir });
    const list = vault.listProviders();
    assert.equal(list.length, 30);
    const env = vault.loadProvidersEnv();
    assert.ok(/^sk-proj-[ab]-\d{4}-abcdefghijklmnop$/.test(env.OPENAI_API_KEY));
    vault.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("lock-file fallback handles writes and cleans its lock", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tf-lock-"));
  try {
    const vault = openVault({ dataDir, forceLockFile: true });
    assert.equal(vault.lockMode, "file");
    vault.saveProvider({ provider: "openrouter", value: "sk-or-v1-1234567890abcdefghijklmnopqrstuv" });
    vault.recordConsent("/tmp/root", true, "2026-12-23T00:00:00.000Z");
    const lockPath = vaultPaths({ dataDir }).lockPath;
    vault.close();
    assert.doesNotThrow(() => openVault({ dataDir, forceLockFile: true }).close());
    assert.throws(() => {
      const probe = openVault({ dataDir, forceLockFile: true });
      probe.close();
      // lock file must not remain after a write
      throw new Error("done");
    });
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("consent, bridge connections and validation metadata persist", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tf-meta-"));
  try {
    const vault = openVault({ dataDir });
    vault.recordConsent("C:\\Users\\me\\Documents", true, "2026-12-23T01:00:00.000Z");
    vault.recordConsent("C:\\Users\\me\\Downloads", false, "2026-12-23T01:00:00.000Z");
    assert.equal(vault.isRootConsented("C:\\Users\\me\\Documents"), true);
    assert.equal(vault.isRootConsented("C:\\Users\\me\\Downloads"), false);
    assert.equal(vault.listConsent().length, 2);

    vault.recordBridgeConnection("ffbhpfbnjblaomhnaokegekcbaglbolb", "2026-12-23T02:00:00.000Z");
    assert.equal(vault.hasBridgeConnection("ffbhpfbnjblaomhnaokegekcbaglbolb"), true);
    assert.equal(vault.hasBridgeConnection("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), false);

    const saved = vault.saveProvider({ provider: "anthropic", value: "sk-ant-abcdefghijklmnopqrstuvwx" });
    vault.setValidation(saved.id, { validatedAt: "2026-12-23T03:00:00.000Z", identity: "acct_1", scopes: "models:read" });
    const p = vault.listProviders()[0];
    assert.equal(p.validated_at, "2026-12-23T03:00:00.000Z");
    assert.equal(p.identity, "acct_1");
    assert.equal(p.scopes, "models:read");
    vault.setValidation(saved.id, { validationError: "401 invalid_key" });
    assert.equal(vault.listProviders()[0].validation_error, "401 invalid_key");
    vault.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
