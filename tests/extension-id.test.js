// Checks for tools/extension-id.mjs: it prints the Chromium id from the
// manifest key and rejects a stale saved id (for example from an older build).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { extensionIdForManifest, STORE_EXTENSION_ID } from "../tools/extension-id.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tool = join(root, "tools", "extension-id.mjs");
const manifest = join(root, "manifest.json");

test("extension id matches the manifest key", () => {
  const id = extensionIdForManifest(manifest);
  assert.match(id, /^[a-p]{32}$/);
  const printed = spawnSync(process.execPath, [tool, manifest], { encoding: "utf8" });
  assert.equal(printed.status, 0);
  assert.equal(printed.stdout, id);
});

test("saved id check accepts the installed id and rejects a stale one", () => {
  const id = extensionIdForManifest(manifest);
  const dir = mkdtempSync(join(tmpdir(), "trust5-extid-"));
  try {
    const good = join(dir, "good.txt");
    const stale = join(dir, "stale.txt");
    writeFileSync(good, id + "\r\n");
    writeFileSync(stale, "imjnneeepghcmdnicdmfcomjafimiaai");
    assert.equal(spawnSync(process.execPath, [tool, "--check", good, manifest]).status, 0);
    assert.equal(spawnSync(process.execPath, [tool, "--check", stale, manifest]).status, 1);
    assert.equal(spawnSync(process.execPath, [tool, "--check", join(dir, "missing.txt"), manifest]).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Chrome Web Store id is accepted for the installed extension", () => {
  assert.equal(STORE_EXTENSION_ID, "kephadopoalnodjmibogekilhfcoahbg");
  assert.match(STORE_EXTENSION_ID, /^[a-p]{32}$/);
  const dir = mkdtempSync(join(tmpdir(), "trust5-extid-store-"));
  try {
    const saved = join(dir, "store.txt");
    writeFileSync(saved, STORE_EXTENSION_ID + "\n");
    assert.equal(spawnSync(process.execPath, [tool, "--check", saved, manifest]).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
