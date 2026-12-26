import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverFiles, isAllowedFile, MAX_FILE_BYTES } from "../src/discover.js";
import { runScan } from "../src/scan.js";
import { openVault } from "../../vault/src/vault.mjs";
import { FAKE_OPENAI, FAKE_ANTHROPIC } from "./helpers.mjs";

test("file filter accepts listed extensions and .env files only", () => {
  for (const name of [".env", ".env.local", "prod.env", "config.json", "notes.txt", "script.ps1", "app.ts", "readme.md"]) {
    assert.equal(isAllowedFile(name), true, name);
  }
  for (const name of ["image.png", "archive.zip", "vault.db", "key.bin", "app.exe"]) {
    assert.equal(isAllowedFile(name), false, name);
  }
});

test("discover skips large files, skipped folders and symlinks", () => {
  const root = mkdtempSync(join(tmpdir(), "tf-discover-"));
  try {
    writeFileSync(join(root, ".env"), `OPENAI_API_KEY=${FAKE_OPENAI}\n`);
    writeFileSync(join(root, "config.json"), "{}");
    writeFileSync(join(root, "large.txt"), "x".repeat(MAX_FILE_BYTES + 10));
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules", "leak.env"), `OPENAI_API_KEY=${FAKE_OPENAI}\n`);
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git", "config.txt"), "git config");
    let linked = false;
    try {
      symlinkSync(join(root, "config.json"), join(root, "link.json"));
      linked = true;
    } catch { /* Windows without symlink privilege */ }
    const found = discoverFiles({ roots: [root] });
    const names = found.files.map((f) => f.path.split(/[\\/]/).pop()).sort();
    assert.deepEqual(names, [".env", "config.json"]);
    assert.equal(found.skippedLarge.length, 1);
    assert.equal(found.skippedDirs.length, 2);
    if (linked) assert.equal(found.skippedSymlinks.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("single-file root and missing root are handled", () => {
  const dir = mkdtempSync(join(tmpdir(), "tf-rootfile-"));
  try {
    const envFile = join(dir, ".env");
    writeFileSync(envFile, "x");
    const found = discoverFiles({ roots: [envFile, join(dir, "missing")] });
    assert.equal(found.files.length, 1);
    assert.equal(found.files[0].path, envFile);
    assert.equal(found.rootErrors.length, 1);
    assert.equal(found.rootErrors[0].code, "ENOENT");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("locked files (EBUSY/EPERM) are counted and the scan continues", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tf-locked-data-"));
  const root = mkdtempSync(join(tmpdir(), "tf-locked-root-"));
  try {
    writeFileSync(join(root, "a.env"), `OPENAI_API_KEY=${FAKE_OPENAI}\n`);
    const locked = join(root, "b.env");
    writeFileSync(locked, `ANTHROPIC_API_KEY=${FAKE_ANTHROPIC}\n`);
    const vault = openVault({ dataDir });
    vault.recordConsent(root, true);
    const result = await runScan({
      vault,
      dataDir,
      roots: [root],
      readFile: (p) => {
        if (p.endsWith("b.env")) throw Object.assign(new Error("busy"), { code: "EBUSY" });
        return Buffer.from(`OPENAI_API_KEY=${FAKE_OPENAI}\n`);
      },
    });
    assert.equal(result.skippedLocked, 1);
    assert.equal(result.filesRead, 1);
    assert.equal(result.scanned, 1);
    vault.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
