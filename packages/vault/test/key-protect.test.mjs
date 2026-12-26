import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadOrCreateKey, openVault, VaultKeyUnavailableError } from "../src/index.mjs";

function fakeExec(fail) {
  return (_cmd, args, opts) => {
    if (fail) throw new Error("CryptUnprotectData failed");
    const encoded = args[args.length - 1];
    const helper = Buffer.from(encoded, "base64").toString("utf16le");
    const payload = Buffer.from(opts.env.TRUST5_VAULT_KEY_PAYLOAD, "base64");
    const mask = (buf) => Buffer.from(buf.map((b) => b ^ 0x5a));
    if (helper.includes("$mode='protect'")) {
      return Buffer.concat([Buffer.from("DPAPI-TEST:"), mask(payload)]).toString("base64");
    }
    if (helper.includes("$mode='unprotect'")) {
      if (!payload.subarray(0, 11).toString("utf8").startsWith("DPAPI-TEST:")) throw new Error("bad blob");
      return mask(payload.subarray(11)).toString("base64");
    }
    throw new Error("unexpected helper");
  };
}

test("DPAPI protect and unprotect round trip with a fake Windows helper", () => {
  const dir = mkdtempSync(join(tmpdir(), "tf-dpapi-"));
  try {
    const keyPath = join(dir, "key.bin");
    const first = loadOrCreateKey(keyPath, { platform: "win32", exec: fakeExec(false) });
    assert.equal(first.created, true);
    assert.equal(first.key.length, 32);
    const onDisk = readFileSync(keyPath);
    assert.ok(onDisk.subarray(0, 11).toString("utf8").startsWith("DPAPI-TEST:"));
    assert.ok(!onDisk.includes(first.key));
    const second = loadOrCreateKey(keyPath, { platform: "win32", exec: fakeExec(false) });
    assert.equal(second.created, false);
    assert.deepEqual(second.key, first.key);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("DPAPI failure shows vault key unavailable and offers no plaintext fallback", () => {
  const dir = mkdtempSync(join(tmpdir(), "tf-dpapi-"));
  try {
    const keyPath = join(dir, "key.bin");
    writeFileSync(keyPath, Buffer.from("sealed-by-another-profile"));
    assert.throws(
      () => loadOrCreateKey(keyPath, { platform: "win32", exec: fakeExec(true) }),
      (e) => e instanceof VaultKeyUnavailableError && e.message === "Vault key unavailable — re-scan required",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("openVault creates key.bin and reopens with the same key", () => {
  const dir = mkdtempSync(join(tmpdir(), "tf-dpapi-"));
  try {
    const dataDir = join(dir, "TrustFive");
    const v1 = openVault({ dataDir, platform: "win32", exec: fakeExec(false) });
    v1.saveProvider({ provider: "anthropic", value: "sk-ant-abcdefghijklmnopqrstuvwx" });
    v1.close();
    assert.ok(readFileSync(join(dataDir, "key.bin")).subarray(0, 11).toString("utf8").startsWith("DPAPI-TEST:"));
    const v2 = openVault({ dataDir, platform: "win32", exec: fakeExec(false) });
    assert.equal(v2.getProviders()[0].value, "sk-ant-abcdefghijklmnopqrstuvwx");
    v2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
