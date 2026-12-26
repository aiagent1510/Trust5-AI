import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseVersion,
  compareVersions,
  isNewerVersion,
  selectUpdate,
  hashMatches,
  verifyArtifactSignature,
  UpdateError,
} from "../service/updater/core.mjs";
import { readZipEntries, extractZipBuffer } from "../service/updater/zip.mjs";
import { UpdateManager } from "../service/updater/manager.mjs";

// ── helpers ───────────────────────────────────────────────────────────────

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeZip(files = [], extra = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(String(file.data), "utf8");
    const mode = file.mode || 0o100644;
    local: {
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(0, 6);
      lh.writeUInt16LE(0, 8); // stored
      lh.writeUInt32LE(crc32(data), 14);
      lh.writeUInt32LE(data.length, 18);
      lh.writeUInt32LE(data.length, 22);
      lh.writeUInt16LE(name.length, 26);
      lh.writeUInt16LE(extra.localExtra || 0, 28);
      locals.push(lh, name, data);
    }
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE((3 << 8) | 20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt32LE(crc32(data), 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(((mode << 16) >>> 0), 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function tempDir(t, prefix = "trust5-updater-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitHealth(url, wantVersion, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < end) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(800) });
      if (res.ok) {
        const body = await res.json();
        if (!wantVersion || body.version === wantVersion) return body;
        last = `version ${body.version}`;
      } else last = `HTTP ${res.status}`;
    } catch (e) {
      last = e.message;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`health check did not reach ${wantVersion || "ok"}: ${last}`);
}

function killPidFile(pidFile) {
  try {
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    if (pid > 1) process.kill(pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

const FAKE_SERVER = `import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const dir = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
const port = Number(process.env.TRUST5_TEST_PORT);
const server = http.createServer((req, res) => {
  if (pkg.broken) { res.writeHead(500, { "content-type": "application/json" }); res.end('{"ok":false}'); return; }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, version: pkg.version }));
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;

function companionZip(version, broken = false) {
  return makeZip([
    { name: "server.mjs", data: FAKE_SERVER },
    { name: "package.json", data: JSON.stringify({ name: "trust5-companion", version, broken }) },
    { name: "sub/readme.txt", data: `companion ${version}` },
  ]);
}

function extensionZip(version) {
  return makeZip([
    { name: "manifest.json", data: JSON.stringify({ manifest_version: 3, name: "Trust5", version }) },
    { name: "src/panel.js", data: `// panel ${version}\n` },
  ]);
}

// ── core ──────────────────────────────────────────────────────────────────

test("updater core: versions, channels, release selection and checksums", () => {
  assert.equal(compareVersions("1.0.6", "1.0.5"), 1);
  assert.equal(compareVersions("1.0.6-beta.2", "1.0.6-beta.10"), -1);
  assert.equal(isNewerVersion("1.0.6", "1.0.5"), true);
  assert.equal(isNewerVersion("1.0.5", "1.0.5"), false);
  const H1 = "1".repeat(64);
  const H2 = "2".repeat(64);
  const releases = [
    { component: "companion", version: "1.0.6", channel: "stable", url: "https://x/comp16.zip", sha256: H1 },
    { component: "companion", version: "1.0.7-beta.1", channel: "beta", url: "https://x/comp17b.zip", sha256: H2 },
    { component: "voice-server", version: "0.9.1", channel: "stable", url: "https://x/voice.zip", sha256: H1 },
  ];
  const stable = selectUpdate({ releases, component: "companion", currentVersion: "1.0.5", channel: "stable" });
  assert.equal(stable.version, "1.0.6");
  const beta = selectUpdate({ releases, component: "companion", currentVersion: "1.0.5", channel: "beta" });
  assert.equal(beta.version, "1.0.7-beta.1");
  assert.equal(selectUpdate({ releases, component: "other", currentVersion: "1.0.5", channel: "stable" }), null);
  assert.equal(selectUpdate({ releases, component: "companion", currentVersion: "1.0.6", channel: "stable" }), null);
  assert.equal(hashMatches(Buffer.from("abc"), sha256(Buffer.from("abc"))), true);
  assert.equal(hashMatches(Buffer.from("abc"), H1), false);
  assert.equal(hashMatches(Buffer.from("abc"), "bad"), false);
  assert.equal(parseVersion("nope"), null);
});

test("updater core: Ed25519 release signatures verify, wrong key or tampering fails", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519");
  const bytes = Buffer.from("signed update bytes");
  const sig = sign(null, bytes, privateKey).toString("base64");
  assert.equal(verifyArtifactSignature(bytes, sig, publicKey.export({ type: "spki", format: "pem" })), true);
  assert.equal(verifyArtifactSignature(Buffer.from("changed"), sig, publicKey.export({ type: "spki", format: "pem" })), false);
  assert.equal(verifyArtifactSignature(bytes, sig, other.publicKey.export({ type: "spki", format: "pem" })), false);
  assert.equal(verifyArtifactSignature(bytes, "", publicKey.export({ type: "spki", format: "pem" })), false);
});

// ── zip ───────────────────────────────────────────────────────────────────

test("updater zip: extracts nested files and refuses traversal, symlinks and bad CRCs", (t) => {
  const dir = tempDir(t);
  const zip = makeZip([
    { name: "a.txt", data: "hello" },
    { name: "nested/b.txt", data: "world" },
  ]);
  const names = extractZipBuffer(zip, dir);
  assert.deepEqual(names.sort(), ["a.txt", "nested/b.txt"]);
  assert.equal(readFileSync(join(dir, "nested/b.txt"), "utf8"), "world");

  assert.throws(() => readZipEntries(makeZip([{ name: "../escape.txt", data: "x" }])), (e) => e instanceof UpdateError && e.code === "bad_zip");
  assert.throws(() => readZipEntries(makeZip([{ name: "/abs.txt", data: "x" }])), (e) => e.code === "bad_zip");
  assert.throws(() => readZipEntries(makeZip([{ name: "C:/abs.txt", data: "x" }])), (e) => e.code === "bad_zip");
  assert.throws(() => readZipEntries(makeZip([{ name: "link", data: "target", mode: 0o120777 }])), (e) => /Symbolic links/.test(e.message));

  const corrupt = Buffer.from(zip);
  corrupt[30 + "a.txt".length] ^= 0xff; // flip the first data byte
  assert.throws(() => readZipEntries(corrupt), (e) => e.code === "bad_zip");
  assert.throws(() => readZipEntries(Buffer.from("not a zip at all, just some text")), (e) => e.code === "bad_zip");
});

// ── config safety ─────────────────────────────────────────────────────────

test("updater config: user data may not sit inside a component folder", (t) => {
  const root = tempDir(t);
  assert.throws(
    () =>
      new UpdateManager({
        dataDir: join(root, "app", "data"),
        components: { companion: { kind: "desktop", version: "1.0.5", dir: join(root, "app") } },
      }),
    (e) => e.code === "unsafe_config",
  );
  assert.throws(
    () =>
      new UpdateManager({
        dataDir: join(root, "data"),
        components: { companion: { kind: "desktop", version: "1.0.5", dir: join(root, "data", "app") } },
      }),
    (e) => e.code === "unsafe_config",
  );
  assert.throws(() => new UpdateManager({ dataDir: join(root, "d"), components: { x: { kind: "weird", version: "1.0.0", dir: join(root, "x") } } }), (e) => e.code === "bad_config");
});

// ── end-to-end desktop + extension manager ────────────────────────────────

test("updater manager: check, signed update, stop/swap/start, rollback on bad health, manual rollback", async (t) => {
  const root = tempDir(t);
  const dataDir = join(root, "data");
  const companionDir = join(root, "apps", "companion");
  const extDir = join(root, "apps", "extension");
  mkdirSync(join(dataDir, "known"), { recursive: true });
  writeFileSync(join(dataDir, "known", "user-settings.json"), JSON.stringify({ theme: "green", apiKey: "keep-me" }));
  mkdirSync(companionDir, { recursive: true });
  writeFileSync(join(companionDir, "server.mjs"), FAKE_SERVER);
  writeFileSync(join(companionDir, "package.json"), JSON.stringify({ name: "trust5-companion", version: "1.0.5" }));
  mkdirSync(join(extDir, "src"), { recursive: true });
  writeFileSync(join(extDir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Trust5", version: "0.11.0" }));
  writeFileSync(join(extDir, "src", "panel.js"), "// panel 0.11.0\n");

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const signRelease = (bytes) => sign(null, bytes, privateKey).toString("base64");

  const pkgs = {
    companion16: companionZip("1.0.6"),
    companion17broken: companionZip("1.0.7", true),
    companion18badsum: companionZip("1.0.8"),
    ext012: extensionZip("0.12.0"),
    ext013wrongsig: extensionZip("0.13.0"),
    ext014nosig: extensionZip("0.14.0"),
  };
  let releases = [];
  let base = "";
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, "http://127.0.0.1").pathname;
    if (p === "/feed.json") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ schema: "trust5.update-feed.v1", releases }));
      return;
    }
    const key = p.replace("/files/", "");
    if (p.startsWith("/files/") && pkgs[key]) {
      const data = pkgs[key];
      res.writeHead(200, { "content-type": "application/zip", "content-length": data.length });
      res.end(data);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end('{"error":"not found"}');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections?.();
    return new Promise((resolve) => server.close(resolve));
  });
  base = `http://127.0.0.1:${server.address().port}`;
  const rel = (component, version, channel, key, sha = sha256(pkgs[key]), signature = signRelease(pkgs[key]), extra = {}) => ({
    component,
    version,
    channel,
    url: `/files/${key}`,
    sha256: sha,
    size: pkgs[key].length,
    notes: `Release notes for ${component} ${version}`,
    signature: typeof signature === "string" ? signature : JSON.stringify(signature),
    ...extra,
  });

  const port = await freePort();
  const healthUrl = `http://127.0.0.1:${port}/health`;
  // Start the old companion by hand, like the installer would, and record its PID.
  const oldProc = spawn(process.execPath, ["server.mjs"], {
    cwd: companionDir,
    env: { ...process.env, TRUST5_TEST_PORT: String(port) },
    stdio: "ignore",
    detached: true,
  });
  oldProc.unref();
  await waitHealth(healthUrl, "1.0.5");
  const pidFile = join(dataDir, "updater", "run", "companion.pid");
  mkdirSync(join(dataDir, "updater", "run"), { recursive: true });
  writeFileSync(pidFile, String(oldProc.pid));
  t.after(() => killPidFile(pidFile));

  const manager = new UpdateManager({
    dataDir,
    feedUrl: `${base}/feed.json`,
    channel: "stable",
    publicKey: publicPem,
    components: {
      companion: {
        kind: "desktop",
        version: "1.0.5",
        dir: companionDir,
        command: process.execPath,
        args: ["server.mjs"],
        env: { TRUST5_TEST_PORT: String(port) },
        healthUrl,
        healthTimeoutMs: 5000,
        stopTimeoutMs: 3000,
      },
      extension: { kind: "extension", version: "0.11.0", dir: extDir },
    },
  });

  // Stable sees only 1.0.6; beta sees the newer prerelease; each component is separate.
  releases = [
    rel("companion", "1.0.6", "stable", "companion16"),
    rel("companion", "1.0.7-beta.1", "beta", "companion16"),
    rel("extension", "0.12.0", "stable", "ext012"),
    rel("extension", "0.13.0-beta.1", "beta", "ext012"),
  ];
  let checked = await manager.check();
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.available.map((r) => `${r.component}@${r.version}`).sort(), ["companion@1.0.6", "extension@0.12.0"]);
  manager.setChannel("beta");
  checked = await manager.check();
  assert.deepEqual(checked.available.map((r) => `${r.component}@${r.version}`).sort(), ["companion@1.0.7-beta.1", "extension@0.13.0-beta.1"]);
  // Channel persists in a fresh manager for the same data folder.
  assert.equal(new UpdateManager({ dataDir, feedUrl: `${base}/feed.json`, components: { companion: { kind: "desktop", version: "1.0.5", dir: companionDir } } }).channel, "beta");
  manager.setChannel("stable");
  await manager.check();

  // 1) Good desktop update: stop 1.0.5, swap files, start 1.0.6, health check passes.
  const good = await manager.update("companion");
  assert.equal(good.ok, true, good.error);
  assert.equal(good.outcome, "installed");
  assert.equal(good.version, "1.0.6");
  assert.equal(good.reloadRequired, false);
  assert.equal(JSON.parse(readFileSync(join(companionDir, "package.json"), "utf8")).version, "1.0.6");
  assert.equal(readFileSync(join(companionDir, "sub", "readme.txt"), "utf8"), "companion 1.0.6");
  assert.equal((await waitHealth(healthUrl, "1.0.6")).version, "1.0.6");
  assert.throws(() => process.kill(oldProc.pid, 0), "the old companion process must be stopped");
  assert.equal(JSON.parse(readFileSync(join(dataDir, "known", "user-settings.json"), "utf8")).apiKey, "keep-me");
  assert.equal(good.history[0].outcome, "installed");
  assert.equal(good.history[0].notes, "Release notes for companion 1.0.6");
  assert.equal(good.components.find((c) => c.name === "companion").version, "1.0.6");

  // 2) Extension update: staged only, no process, manifest checked.
  const ext = await manager.update("extension");
  assert.equal(ext.ok, true, ext.error);
  assert.equal(ext.outcome, "staged");
  assert.equal(ext.reloadRequired, true);
  assert.equal(JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8")).version, "0.12.0");
  assert.equal(readFileSync(join(extDir, "src", "panel.js"), "utf8"), "// panel 0.12.0\n");
  assert.equal(ext.history[0].component, "extension");
  assert.equal(ext.history[0].outcome, "staged");

  // 3) Broken desktop release: health check fails, old files and process come back.
  releases.push(rel("companion", "1.0.7", "stable", "companion17broken"));
  checked = await manager.check();
  assert.ok(checked.available.some((r) => r.component === "companion" && r.version === "1.0.7"));
  const broken = await manager.update("companion");
  assert.equal(broken.ok, false, `broken update passed unexpectedly: ${JSON.stringify(broken).slice(0, 700)}`);
  assert.equal(broken.code, "verify_failed");
  assert.equal(broken.rolledBack, true);
  assert.match(broken.error, /previous version was restored/);
  assert.equal(JSON.parse(readFileSync(join(companionDir, "package.json"), "utf8")).version, "1.0.6");
  assert.deepEqual(await waitHealth(healthUrl, "1.0.6"), { ok: true, version: "1.0.6" });
  assert.equal(broken.components.find((c) => c.name === "companion").version, "1.0.6");
  assert.equal(broken.history[0].outcome, "rolled-back");
  assert.equal(JSON.parse(readFileSync(join(dataDir, "known", "user-settings.json"), "utf8")).apiKey, "keep-me");

  // 4) Manual rollback recovers the saved 1.0.5 release and restarts it.
  const rolled = await manager.rollback("companion");
  assert.equal(rolled.ok, true, rolled.error);
  assert.equal(rolled.outcome, "rolled-back");
  assert.equal(rolled.version, "1.0.5");
  assert.equal(JSON.parse(readFileSync(join(companionDir, "package.json"), "utf8")).version, "1.0.5");
  assert.equal((await waitHealth(healthUrl, "1.0.5")).version, "1.0.5");
  assert.equal(rolled.history[0].manual, true);
  assert.equal(rolled.history[0].outcome, "rolled-back");

  // 5) Wrong SHA-256 is refused before anything is stopped or changed.
  releases.push(rel("companion", "1.0.8", "stable", "companion18badsum", "0".repeat(64)));
  await manager.check();
  const pidBefore = readFileSync(pidFile, "utf8").trim();
  const badSum = await manager.update("companion");
  assert.equal(badSum.ok, false);
  assert.equal(badSum.code, "bad_checksum");
  assert.match(badSum.error, /SHA-256 checksum/);
  assert.equal(JSON.parse(readFileSync(join(companionDir, "package.json"), "utf8")).version, "1.0.5");
  assert.equal(readFileSync(pidFile, "utf8").trim(), pidBefore, "the running process must not be stopped for a bad checksum");
  assert.equal((await waitHealth(healthUrl, "1.0.5")).version, "1.0.5");

  // 6) Authenticity: a package signed by a different key is refused. A release
  //    with no signature is refused too while a public key is configured.
  const otherKey = generateKeyPairSync("ed25519").privateKey;
  const wrongSig = sign(null, pkgs.ext013wrongsig, otherKey).toString("base64");
  releases.push(rel("extension", "0.13.0", "stable", "ext013wrongsig", sha256(pkgs.ext013wrongsig), wrongSig));
  await manager.check();
  const badSig = await manager.update("extension");
  assert.equal(badSig.ok, false);
  assert.equal(badSig.code, "bad_signature");
  assert.match(badSig.error, /signature check/);
  assert.equal(JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8")).version, "0.12.0");
  releases.push(rel("extension", "0.14.0", "stable", "ext014nosig", sha256(pkgs.ext014nosig), ""));
  await manager.check();
  const noSig = await manager.update("extension");
  assert.equal(noSig.ok, false);
  assert.equal(noSig.code, "bad_signature");
  assert.equal(JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8")).version, "0.12.0");

  // 7) State and history survive a new manager on the same data folder.
  const reopened = new UpdateManager({
    dataDir,
    feedUrl: `${base}/feed.json`,
    publicKey: publicPem,
    components: manager.components,
  });
  const status = reopened.status();
  assert.equal(status.components.find((c) => c.name === "companion").version, "1.0.5");
  assert.equal(status.components.find((c) => c.name === "extension").version, "0.12.0");
  assert.ok(status.history.some((h) => h.outcome === "installed" && h.component === "companion"));
  assert.ok(status.history.some((h) => h.outcome === "rolled-back" && h.component === "companion"));
});
