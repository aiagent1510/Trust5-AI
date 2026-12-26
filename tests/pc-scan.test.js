// Whole-PC roots and scan options (pc-roots + scanner walk limits).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPcRoots, parseDriveList, defaultListDrives } from "../service/pc-roots.mjs";
import { scanRoots } from "../agent/trust5-scan.mjs";

test("parseDriveList and defaultListDrives read Windows fixed drives only", () => {
  assert.deepEqual(parseDriveList("Name\r\nC:\r\nD:\r\n\r\n"), ["C:\\", "D:\\"]);
  assert.deepEqual(parseDriveList("E:"), ["E:\\"]);
  assert.deepEqual(parseDriveList(""), []);
  assert.deepEqual(defaultListDrives({ platform: "linux" }), []);
  const calls = [];
  const drives = defaultListDrives({
    platform: "win32",
    env: { PATH: "x" },
    execFileSyncImpl: (bin, args, opts) => {
      calls.push(bin);
      assert.equal(opts.windowsHide, true);
      return "C:\\\r\n";
    },
  });
  assert.deepEqual(drives, ["C:\\"]);
  assert.equal(calls[0], "powershell.exe");
});

test("getPcRoots returns local drives and home on Windows, root on POSIX", () => {
  const win = getPcRoots({
    platform: "win32",
    homeDir: "C:\\Users\\sam",
    env: { SystemDrive: "C:" },
    listDrives: () => ["C:\\", "D:\\", "D:\\"],
    isDir: () => true,
  });
  assert.deepEqual(win.map((r) => [r.path, r.kind]), [
    ["C:\\", "drive"],
    ["D:\\", "drive"],
    ["C:\\Users\\sam", "home"],
  ]);
  assert.equal(win[0].label, "Drive C:");
  assert.equal(win[1].label, "Drive D:");

  const posix = getPcRoots({
    platform: "linux",
    homeDir: "/home/sam",
    isDir: (p) => p === "/" || p === "/home/sam",
  });
  assert.deepEqual(posix.map((r) => r.path), ["/", "/home/sam"]);
  assert.equal(posix[0].kind, "computer");
  assert.equal(posix[1].label, "Home folder");
});

test("scanRoots whole-PC mode skips system folders and caches but keeps user files", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "trust5-pc-roots-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = "sk-proj-pcScanTestKey1234567890abcdefgh";
  mkdirSync(join(root, "Users", "sam", "Documents"), { recursive: true });
  writeFileSync(join(root, "Users", "sam", "Documents", "notes.txt"), `OPENAI_API_KEY=${key}\n`);
  // These are skipped in a whole-PC scan.
  for (const skipped of ["usr", "proc", "bin", ".cache"]) {
    mkdirSync(join(root, skipped), { recursive: true });
    writeFileSync(join(root, skipped, "secret.txt"), "OPENAI_API_KEY=sk-proj-skippedFolderKey1234567890abcdef\n");
  }
  const pc = await scanRoots([root], { skipSystem: true, maxFiles: 500, maxMs: 5000 });
  assert.equal(pc.candidates.length, 1);
  assert.equal(pc.candidates[0].value, key);
  assert.equal(pc.truncated, false);
  assert.ok(pc.filesRead >= 1);
  assert.ok(pc.dirsScanned >= 2);

  // An explicit folder scan does not apply the whole-PC skip list.
  const explicit = await scanRoots([join(root, ".cache")], { skipSystem: false });
  assert.equal(explicit.candidates.length, 1, "explicit .cache folder is scanned when named directly");

  // Limits stop the walk and mark the result as truncated.
  const limited = await scanRoots([root], { skipSystem: true, maxFiles: 1 });
  assert.equal(limited.truncated, true);
  assert.equal(limited.stopReason, "files");
  assert.ok(limited.filesRead <= 1);
});

test("whole-PC scan finds .env.local keys before heavy AppData files", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "trust5-pc-env-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = "sk-proj-envLocalTestKey1234567890abcdef";
  const home = join(root, "Users", "sam");
  // A full AppData folder that would have used up the old file limit first.
  mkdirSync(join(home, "AppData", "Local", "Temp"), { recursive: true });
  for (let i = 0; i < 20; i++) {
    writeFileSync(join(home, "AppData", "Local", "Temp", `log-${i}.txt`), "log line without keys\n");
  }
  mkdirSync(join(home, "Documents"), { recursive: true });
  writeFileSync(join(home, "Documents", ".env.local"), `OPENAI_API_KEY=${key}\n`);

  const found = await scanRoots([home], { skipSystem: true, maxFiles: 10, maxMs: 5000 });
  assert.equal(found.candidates.length, 1, "the key in .env.local must be found");
  assert.equal(found.candidates[0].value, key);
  assert.deepEqual(found.candidates[0].providers, ["openai"]);
});
