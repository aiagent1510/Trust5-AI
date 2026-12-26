import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openVault, hashKey } from "../../vault/src/vault.mjs";
import { vaultPaths } from "../../vault/src/paths.mjs";
import { runScan } from "../src/scan.js";
import { FAKE_OPENAI, FAKE_ANTHROPIC, FAKE_OPENROUTER, FAKE_GOOGLE } from "./helpers.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "tf-scan-root-"));
  const dataDir = mkdtempSync(join(tmpdir(), "tf-scan-data-"));
  writeFileSync(join(root, ".env"), `OPENAI_API_KEY=${FAKE_OPENAI}\nANTHROPIC_API_KEY=${FAKE_ANTHROPIC}\nCUSTOM_TOKEN=Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv\n`);
  writeFileSync(join(root, "notes.txt"), `OPENAI_API_KEY=${FAKE_OPENAI}\nsk-test-7fK2mQ9xR4tV8wZ1nB6cH3jL\n`);
  writeFileSync(join(root, "prose.md"), `Some prose mentions ${FAKE_OPENROUTER} without any nearby field name.\n`);
  mkdirSync(join(root, "sub"));
  writeFileSync(join(root, "sub", "config.json"), JSON.stringify({ token: FAKE_GOOGLE }));
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, "node_modules", "leak.env"), `OPENAI_API_KEY=${FAKE_OPENAI}\n`);
  return { root, dataDir };
}

test("full scan saves encrypted providers, separates low confidence and redacts logs", async () => {
  const { root, dataDir } = fixture();
  try {
    const vault = openVault({ dataDir });
    vault.recordConsent(root, true);
    const calls = [];
    const result = await runScan({
      vault,
      dataDir,
      roots: [root],
      validate: { providers: ["openai"] },
      fetchImpl: async (url) => {
        calls.push(url);
        return { status: 200, json: async () => ({ id: "acct_scan" }) };
      },
      sleep: async () => {},
    });
    vault.close();

    assert.equal(result.ok, true);
    assert.equal(result.filesRead, 4);
    assert.equal(result.scanned, 4);
    assert.equal(result.skippedDirs, 1);
    assert.ok(result.warnings.includes("kunji_unavailable"));
    assert.equal(result.warnings.filter((w) => w === "kunji_unavailable").length, 1);
    assert.equal(result.lowConfidence.length, 1);
    assert.equal(result.lowConfidence[0].provider, "openrouter");
    assert.equal(result.highConfidence.length, 3);
    assert.deepEqual(calls, ["https://api.openai.com/v1/models"]);
    assert.equal(result.validation.validated, 1);
    assert.equal(result.detected.find((p) => p.provider === "openai").validated_at !== null, true);
    assert.ok(!JSON.stringify(result).includes(FAKE_OPENAI));
    assert.ok(!JSON.stringify(result).includes(FAKE_ANTHROPIC));

    const raw = new DatabaseSync(join(dataDir, "vault.db"));
    const rows = raw.prepare("SELECT provider, key_hash, key_ciphertext, key_nonce, first_seen_path, last_seen_path, low_confidence, identity FROM providers ORDER BY provider").all();
    const oa = raw.prepare("SELECT first_seen_path, last_seen_path, identity, validated_at FROM providers WHERE provider='openai'").get();
    raw.close();
    assert.equal(rows.length, 4);
    const envPaths = new Set([join(root, ".env"), join(root, "notes.txt")]);
    assert.ok(envPaths.has(oa.first_seen_path));
    assert.ok(envPaths.has(oa.last_seen_path));
    assert.notEqual(oa.first_seen_path, oa.last_seen_path);
    assert.equal(oa.identity, "acct_scan");
    for (const row of rows) {
      assert.ok(!Buffer.from(row.key_ciphertext).toString("utf8").includes("sk-"));
      assert.equal(Buffer.from(row.key_nonce).length, 12);
    }
    const dbBytes = readFileSync(join(dataDir, "vault.db"));
    assert.ok(!dbBytes.includes(Buffer.from(FAKE_OPENAI)));

    const logDir = join(vaultPaths({ dataDir }).dataDir, "logs");
    const logs = readdirSync(logDir).map((f) => readFileSync(join(logDir, f), "utf8")).join("\n");
    assert.ok(logs.includes("scan_done"));
    assert.ok(logs.includes(`key_hash=${JSON.stringify(hashKey(FAKE_OPENAI).slice(0, 8))}`) || logs.includes(hashKey(FAKE_OPENAI).slice(0, 8)));
    for (const value of [FAKE_OPENAI, FAKE_ANTHROPIC, FAKE_OPENROUTER, FAKE_GOOGLE]) {
      assert.ok(!logs.includes(value), "log must not contain a key value");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("validation 401 records validation_error without retry", async () => {
  const { root, dataDir } = fixture();
  try {
    const vault = openVault({ dataDir });
    vault.recordConsent(root, true);
    let calls = 0;
    const result = await runScan({
      vault,
      dataDir,
      roots: [root],
      validate: ["anthropic"],
      fetchImpl: async () => {
        calls += 1;
        return { status: 401, json: async () => ({ error: { message: `invalid ${FAKE_ANTHROPIC}` } }) };
      },
      sleep: async () => {},
    });
    const anthropic = result.detected.find((p) => p.provider === "anthropic");
    assert.equal(calls, 1);
    assert.equal(anthropic.validation_error, "401 invalid_key");
    assert.equal(anthropic.validated_at, null);
    assert.equal(result.validation.failed, 1);
    vault.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Kunji identify adds unmatched candidates when available", async () => {
  const { root, dataDir } = fixture();
  try {
    const vault = openVault({ dataDir });
    vault.recordConsent(root, true);
    const result = await runScan({
      vault,
      dataDir,
      roots: [root],
      kunji: { identify: async () => ({ provider: "openai", confidence: 0.92 }) },
      sleep: async () => {},
    });
    assert.ok(!result.warnings.includes("kunji_unavailable"));
    assert.equal(result.detected.length, 5);
    const added = result.detected.find((p) => p.key_hash === hashKey("Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv").slice(0, 16));
    assert.ok(added);
    assert.equal(added.low_confidence, true);
    vault.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("scan refuses roots without consent", async () => {
  const { root, dataDir } = fixture();
  try {
    const vault = openVault({ dataDir });
    await assert.rejects(
      () => runScan({ vault, dataDir, roots: [root] }),
      (e) => e.code === "consent_required" && e.root === root,
    );
    vault.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});
