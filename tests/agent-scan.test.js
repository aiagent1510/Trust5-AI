// Whole-disk scanner agent — runs the real script against a fixture tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, "agent", "trust5-scan.mjs");

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "trust5-scan-"));
  mkdirSync(join(dir, "project", "node_modules", "junk"), { recursive: true });
  mkdirSync(join(dir, "srv"), { recursive: true });
  writeFileSync(
    join(dir, "project", ".env"),
    "OPENAI_API_KEY=sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa1234\n# placeholder\nANTHROPIC_API_KEY=your_api_key_here\n",
  );
  writeFileSync(
    join(dir, "project", "node_modules", "junk", "leak.env"),
    "GROQ_API_KEY=gsk_should_be_skipped_because_of_dir_000000000\n",
  );
  writeFileSync(
    join(dir, "srv", "settings.json"),
    JSON.stringify({ openrouter_api_key: "sk-or-v1-abcdefghijklmnopqrstuvwxyz012345" }),
  );
  writeFileSync(join(dir, "binary.dll"), String.fromCharCode(0, 1, 2));
  return dir;
}

test("agent scan finds keys, skips junk dirs, writes importable JSON", () => {
  const dir = makeFixture();
  const out = join(dir, "out.json");
  const stdout = execFileSync("node", [SCRIPT, "--out", out, dir], { encoding: "utf8" });
  assert.match(stdout, /unique key candidates/);

  const data = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(data.tool, "trust5-scan");
  assert.equal(data.version, 1);
  assert.ok(data.filesRead >= 2); // .env + settings.json; binary.dll and node_modules skipped

  const values = data.candidates.map((c) => c.value);
  assert.ok(values.includes("sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa1234"), "OpenAI key found");
  assert.ok(values.includes("sk-or-v1-abcdefghijklmnopqrstuvwxyz012345"), "OpenRouter key found");
  assert.ok(!values.some((v) => v.startsWith("gsk_")), "node_modules skipped");
  assert.ok(!values.includes("your_api_key_here"), "placeholder dropped");

  const openai = data.candidates.find((c) => c.value === "sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa1234");
  assert.ok(openai.providers.includes("openai"), "env var name maps to provider");
  assert.ok(openai.sources.some((s) => s.includes(".env")), "source path recorded");

  rmSync(dir, { recursive: true, force: true });
});

test("agent scan dedupes the same key found in multiple files", () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-scan-"));
  const key = "sk-ant-api03-abcdefghijklmnopqrstuv0123456789";
  writeFileSync(join(dir, "a.txt"), `KEY=${key}\n`);
  writeFileSync(join(dir, "b.yaml"), `anthropic_key: "${key}"\n`);
  const out = join(dir, "out.json");
  execFileSync("node", [SCRIPT, "--out", out, dir], { stdio: "ignore" });
  const data = JSON.parse(readFileSync(out, "utf8"));
  const hits = data.candidates.filter((c) => c.value === key);
  assert.equal(hits.length, 1, "one entry, not two");
  assert.equal(hits[0].sources.length, 2);
  rmSync(dir, { recursive: true, force: true });
});

// ── v0.9.6: archive sweeping ────────────────────────────────────────────
// Fixtures built by hand (stored zip, ustar tar, gzip) so the scanner's own
// readers are exercised with byte-accurate archives — no zip CLI needed.

import { gzipSync } from "node:zlib";
import { zipEntries, tarEntries, archiveKind, scanRoots } from "../agent/trust5-scan.mjs";

function buildZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameB = Buffer.from(name, "utf8");
    const data = Buffer.from(content, "utf8");
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); // local sig
    lh.writeUInt16LE(0, 8); // method 0 = stored
    lh.writeUInt32LE(0, 14); // crc (unchecked by the scanner)
    lh.writeUInt32LE(data.length, 18); // csize
    lh.writeUInt32LE(data.length, 22); // usize
    lh.writeUInt16LE(nameB.length, 26);
    chunks.push(lh, nameB, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); // central sig
    cd.writeUInt16LE(0, 10); // method
    cd.writeUInt32LE(data.length, 20); // csize
    cd.writeUInt32LE(data.length, 24); // usize
    cd.writeUInt16LE(nameB.length, 28);
    cd.writeUInt32LE(offset, 42); // local header offset
    central.push(Buffer.concat([cd, nameB]));
    offset += 30 + nameB.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8); // entries on this disk
  eocd.writeUInt16LE(Object.keys(files).length, 10); // total entries
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16); // central dir offset
  return Buffer.concat([...chunks, cdBuf, eocd]);
}

function buildTar(files) {
  const chunks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, "utf8");
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii"); // mtime
    header.write("        ", 148, 8, "ascii"); // checksum placeholder
    header[156] = 0x30; // typeflag '0'
    header.write("ustar\0", 257, 6, "ascii");
    const sum = header.reduce((a, b) => a + b, 0);
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
    chunks.push(header, data, pad);
  }
  chunks.push(Buffer.alloc(1024)); // two zero blocks = EOF
  return Buffer.concat(chunks);
}

test("archiveKind classifies containers, incl. zip-disguised docs", () => {
  assert.equal(archiveKind("backup.zip"), "zip");
  assert.equal(archiveKind("report.docx"), "zip");
  assert.equal(archiveKind("app.jar"), "zip");
  assert.equal(archiveKind("server.tar"), "tar");
  assert.equal(archiveKind("bundle.tar.gz"), "targz");
  assert.equal(archiveKind("bundle.tgz"), "targz");
  assert.equal(archiveKind("config.json.gz"), "gz");
  assert.equal(archiveKind("notes.txt"), null);
});

test("zipEntries and tarEntries parse hand-built archives", () => {
  const zip = buildZip({ "prod.env": "OPENAI_API_KEY=sk-abc\n", "docs/readme.md": "nothing" });
  const z = zipEntries(zip);
  assert.equal(z.length, 2);
  assert.equal(z[0].name, "prod.env");
  assert.equal(z[0].data.toString("utf8"), "OPENAI_API_KEY=sk-abc\n");

  const tar = buildTar({ "settings.json": '{"groq":"gsk_x"}' });
  const t = tarEntries(tar);
  assert.equal(t.length, 1);
  assert.equal(t[0].name, "settings.json");
  assert.equal(t[0].data.toString("utf8"), '{"groq":"gsk_x"}');
});

test("agent scan sweeps keys out of zip, tar, tgz, gz and docx", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-scan-"));
  const K = (suffix) => `sk-ant-api03-${suffix.padEnd(30, "x").slice(0, 30)}`;
  const zipKey = "sk-or-v1-zz" + "01234567890123456789012"; // openrouter shape
  writeFileSync(join(dir, "backup.zip"), buildZip({
    "prod.env": `OPENAI_API_KEY=sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa1234\n`,
  }));
  writeFileSync(join(dir, "server.tar"), buildTar({
    "conf.json": `{"key":"${zipKey}"}`,
  }));
  writeFileSync(join(dir, "logs.tgz"), gzipSync(buildTar({
    "app.log": `GROQ_API_KEY=gsk_1111111111111111111111\n`,
  })));
  writeFileSync(join(dir, "secrets.json.gz"), gzipSync(
    `XAI_API_KEY=xai-2222222222222222222\n`,
  ));
  writeFileSync(join(dir, "notes.docx"), buildZip({
    "word/document.xml": `<w:t>TOGETHER_API_KEY=tgp_v1_33333333333333333333</w:t>`,
  }));
  // nested: a tar.gz holding a zip holding the .env
  writeFileSync(join(dir, "nested.tgz"), gzipSync(buildTar({
    "inner.zip": buildZip({ ".env": "MISTRAL_API_KEY=abc" + "defghijklmnopqrstuv0123456789" }),
  })));

  const { candidates, filesRead } = await scanRoots([dir]);
  const values = candidates.map((c) => c.value);
  assert.ok(values.includes("sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa1234"), "key inside .zip found");
  assert.ok(values.includes(zipKey), "key inside .tar found");
  assert.ok(values.includes("gsk_1111111111111111111111"), "key inside .tar.gz found");
  assert.ok(values.includes("xai-2222222222222222222"), "key inside .gz found");
  assert.ok(values.includes("tgp_v1_33333333333333333333"), "key inside .docx (zip of xml) found");
  const mistral = candidates.find((c) => c.value === "abcdefghijklmnopqrstuv0123456789");
  assert.ok(mistral, "key inside nested tar.gz>zip>.env found");
  assert.ok(
    mistral.sources.some((s) => s.includes("nested.tgz") && s.includes("inner.zip")),
    "nested source path recorded as archive!archive!file",
  );
  const byZip = candidates.find((c) => c.value === "sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa1234");
  assert.ok(byZip.sources.some((s) => s.includes("backup.zip!prod.env")), "zip inner path recorded");
  assert.ok(filesRead >= 6, "inner files counted");
  rmSync(dir, { recursive: true, force: true });
});

test("new doc-type extensions are scanned as plain files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-scan-"));
  writeFileSync(join(dir, "export.csv"), `api_key,sk-or-v1-abcdefghijklmn012345\n`);
  writeFileSync(join(dir, "server.log"), `DEBUG openai key sk-proj-bbbbbbbbbbbbbbbbbbbbbbbb1234\n`);
  writeFileSync(join(dir, "dump.sql"), `INSERT INTO cfg VALUES ('gsk_55555555555555555555');\n`);
  writeFileSync(join(dir, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const { candidates } = await scanRoots([dir]);
  const values = candidates.map((c) => c.value);
  assert.ok(values.includes("sk-or-v1-abcdefghijklmn012345"), "csv scanned");
  assert.ok(values.includes("sk-proj-bbbbbbbbbbbbbbbbbbbbbbbb1234"), "log scanned");
  assert.ok(values.includes("gsk_55555555555555555555"), "sql scanned");
  assert.ok(!values.some((v) => v.includes(String.fromCharCode(0x89))), "png skipped");
  rmSync(dir, { recursive: true, force: true });
});

// --- v0.9.9: network discovery (--net) --------------------------------------
import { expandCidr, localSubnets, guessHost, PROBE_PORTS } from "../agent/trust5-scan.mjs";

test("expandCidr enumerates subnets exactly, caps the reckless", () => {
  assert.deepEqual(expandCidr("10.0.0.0/30"), ["10.0.0.0", "10.0.0.1", "10.0.0.2", "10.0.0.3"]);
  assert.equal(expandCidr("192.168.1.0/24").length, 256);
  assert.equal(expandCidr("192.168.1.0/24")[1], "192.168.1.1");
  assert.equal(expandCidr("1.2.3.4/32").length, 1);
  assert.equal(expandCidr("1.2.3.4/32")[0], "1.2.3.4");
  assert.deepEqual(expandCidr("nope"), []);
  assert.deepEqual(expandCidr("300.1.1.0/24"), []);
  assert.deepEqual(expandCidr("10.0.0.0/33"), []);
  assert.deepEqual(expandCidr("10.0.0.0/8"), [], "bigger than the cap is refused, not half-probed");
  assert.equal(expandCidr("10.0.0.0/20").length, 4096, "exactly at the cap is allowed");
  assert.deepEqual(expandCidr("10.0.0.0/19"), [], "one past the cap is refused");
});

test("localSubnets finds the IPv4 LANs, skips loopback and IPv6", () => {
  const subs = localSubnets({
    wlan0: [
      { family: "IPv4", address: "192.168.1.5", internal: false },
      { family: "IPv6", address: "fe80::1", internal: false },
    ],
    eth0: [{ family: "IPv4", address: "192.168.1.9", internal: false }],
    lo: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
  });
  assert.deepEqual(subs, ["192.168.1.0/24"]);
});

test("guessHost names what the ports and banners say", () => {
  assert.match(guessHost("192.168.1.9", [11434], { 11434: "HTTP/1.0 200 OK\r\n\r\nOllama is running" }), /Ollama local-AI server/);
  assert.match(guessHost("192.168.1.9", [1234], { 1234: "HTTP/1.1 200 OK\r\nserver: LM Studio" }), /LM Studio/);
  assert.match(guessHost("192.168.1.9", [22, 445], {}), /SSH reachable/);
  assert.match(guessHost("192.168.1.9", [22, 445], {}), /file server/);
  assert.match(guessHost("192.168.1.9", [80], {}), /web/);
  assert.match(guessHost("192.168.1.9", [3306, 5432], {}), /database/);
  assert.match(guessHost("192.168.1.9", [3389], {}), /Windows/);
  assert.ok(PROBE_PORTS.includes(11434) && PROBE_PORTS.includes(1234));
});

// --- v0.24.0: remote SSH scan and live key checking -------------------------
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmodSync, existsSync } from "node:fs";
import {
  parseTargets,
  parseTargetsFile,
  buildRemoteScanCommand,
  parseRemoteStream,
  runRemoteScan,
} from "../agent/trust5-scan.mjs";

const execFileAsync = promisify(execFile);
const FAKE_KEY = "sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa1234";
const FAKE_GROQ = "gsk_cccccccccccccccccccccccc";

async function runCli(args, opts = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", ...opts });
    return { code: 0, stdout, stderr };
  } catch (e) {
    return { code: typeof e.code === "number" ? e.code : 1, stdout: e.stdout || "", stderr: e.stderr || "" };
  }
}

function writeFakeSsh(dir) {
  const p = join(dir, "fake-ssh.sh");
  writeFileSync(
    p,
    `#!/bin/sh
for a in "$@"; do
  case "$a" in *failhost*) echo "ssh: connect to host failhost: Connection refused" >&2; exit 255;; esac
done
if [ "$T5_FAKE_MODE" = "askpass" ]; then
  if [ -z "$SSH_ASKPASS" ] || [ ! -x "$SSH_ASKPASS" ]; then echo "no askpass" >&2; exit 2; fi
  printf '\\n===T5FILE /home/alice/notes.txt===\\nGROQ_API_KEY=${FAKE_GROQ}\\n'
  exit 0
fi
if [ "$T5_FAKE_MODE" = "fail" ]; then echo "Permission denied (publickey)." >&2; exit 255; fi
printf '\\n===T5FILE /home/alice/.env===\\nOPENAI_API_KEY=${FAKE_KEY}\\n'
exit 0
`,
  );
  chmodSync(p, 0o755);
  return p;
}

test("parseTargets validates, fills defaults and never echoes passwords", async () => {
  const list = parseTargets([
    { host: " laptop.local ", user: " alice ", password: "top-secret-pw" },
    { host: "win.local", user: "bob", port: "2222", shell: "PowerShell", paths: ["C:\\Users\\bob"], keyPath: " /k " },
  ]);
  assert.equal(list[0].host, "laptop.local");
  assert.equal(list[0].user, "alice");
  assert.equal(list[0].port, 22);
  assert.equal(list[0].shell, "posix");
  assert.deepEqual(list[0].paths, ["$HOME"]);
  assert.equal(list[1].port, 2222);
  assert.equal(list[1].shell, "powershell");
  assert.equal(list[1].keyPath, "/k");
  assert.deepEqual(parseTargets({ targets: [{ host: "h", user: "u" }] }).map((t) => t.host), ["h"]);

  assert.throws(() => parseTargets("nope"), /array|targets/i);
  assert.throws(() => parseTargets([{ user: "u" }]), /host/i);
  assert.throws(() => parseTargets([{ host: "h" }]), /user/i);
  assert.throws(() => parseTargets([{ host: "h", user: "u", port: 70000 }]), /port/i);
  assert.throws(() => parseTargets([{ host: "h", user: "u", shell: "fish" }]), /shell/i);
  assert.throws(() => parseTargets([{ host: "h", user: "u", paths: "x" }]), /paths/i);

  const dir = mkdtempSync(join(tmpdir(), "trust5-targets-"));
  const file = join(dir, "targets.json");
  writeFileSync(file, JSON.stringify([{ host: "h", user: "u", password: "pw-should-not-appear" }]));
  chmodSync(file, 0o644);
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  try {
    const parsed = await parseTargetsFile(file);
    assert.equal(parsed.length, 1);
  } finally {
    console.error = origError;
  }
  assert.ok(errors.some((e) => /chmod 600/.test(e) && /readable by other users/.test(e)), "loose password file warns");
  assert.ok(!errors.join(" ").includes("pw-should-not-appear"), "password never appears in the warning");
  chmodSync(file, 0o600);
  errors.length = 0;
  console.error = (...a) => errors.push(a.join(" "));
  try { await parseTargetsFile(file); } finally { console.error = origError; }
  assert.equal(errors.length, 0, "a 0600 password file does not warn");
  await assert.rejects(() => parseTargetsFile(join(dir, "missing.json")), /Could not read targets file/);
  rmSync(dir, { recursive: true, force: true });
});

test("buildRemoteScanCommand makes read-only POSIX and PowerShell commands", () => {
  const posix = buildRemoteScanCommand({ shell: "posix", paths: ["/home/me/My Docs", "$HOME", "~/notes"] });
  assert.equal(posix.shell, "posix");
  assert.match(posix.command, /^find /);
  assert.match(posix.command, /'\/home\/me\/My Docs'/);
  assert.match(posix.command, /"\$HOME" "\$HOME"'\/notes'/);
  assert.match(posix.command, /-iname '\*\.txt'/);
  assert.match(posix.command, /-name '\.env\*'/);
  assert.match(posix.command, /===T5FILE %s===/);
  assert.match(posix.command, /-size -524288c/);
  assert.ok(!/rm |sudo|chmod|>/.test(posix.command.replace(/printf "[^"]*"/g, "")), "no write commands");

  const def = buildRemoteScanCommand({});
  assert.match(def.command, /^find "\$HOME" /, "defaults to the remote home folder");

  const ps = buildRemoteScanCommand({ shell: "powershell", paths: ["$HOME", "C:\\Users\\bob"] });
  assert.equal(ps.shell, "powershell");
  const m = /^powershell -NoProfile -NonInteractive -EncodedCommand (\S+)$/.exec(ps.command);
  assert.ok(m, "PowerShell command is base64 encoded");
  const script = Buffer.from(m[1], "base64").toString("utf16le");
  assert.match(script, /Get-ChildItem/);
  assert.match(script, /Get-Content -Raw/);
  assert.match(script, /===T5FILE /);
  assert.match(script, /'\.env'/);
  assert.match(script, /\$HOME/);
  assert.match(script, /'C:\\Users\\bob'/);
});

test("parseRemoteStream splits files, dedupes keys and labels sources", () => {
  const stream = [
    "",
    "===T5FILE /home/alice/.env===",
    `OPENAI_API_KEY=${FAKE_KEY}`,
    "===T5FILE /home/alice/notes.txt===",
    `OPENAI_API_KEY=${FAKE_KEY}`,
    `GROQ_API_KEY=${FAKE_GROQ}`,
    "===T5FILE /home/alice/big.md===",
    "x".repeat(600000),
  ].join("\n");
  const out = parseRemoteStream(stream, "alice@laptop");
  assert.equal(out.filesRead, 3);
  assert.equal(out.files.length, 3);
  assert.equal(out.files[0].path, "/home/alice/.env");
  assert.ok(out.files[2].text.length <= 524288, "file text is capped");
  const openai = out.candidates.find((c) => c.value === FAKE_KEY);
  assert.ok(openai);
  assert.deepEqual(openai.sources, ["alice@laptop:/home/alice/.env", "alice@laptop:/home/alice/notes.txt"]);
  assert.ok(openai.providers.includes("openai"));
  assert.ok(out.candidates.some((c) => c.value === FAKE_GROQ && c.providers.includes("groq")));
});

test("runRemoteScan uses a fake ssh binary, askpass for passwords, and clean failures", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-ssh-test-"));
  const fakeSsh = writeFakeSsh(dir);
  try {
    const ok = await runRemoteScan(
      { host: "laptop.local", user: "alice", port: 22, shell: "posix", paths: ["$HOME"] },
      { sshBin: fakeSsh, env: { ...process.env, T5_FAKE_MODE: "ok" } },
    );
    assert.equal(ok.ok, true);
    assert.equal(ok.filesRead, 1);
    assert.ok(ok.candidates.some((c) => c.value === FAKE_KEY && c.sources.includes("alice@laptop.local:/home/alice/.env")));

    const secret = "sup3r-secret-password-value";
    const asked = await runRemoteScan(
      { host: "laptop.local", user: "alice", password: secret, shell: "posix", paths: ["$HOME"] },
      { sshBin: fakeSsh, env: { ...process.env, T5_FAKE_MODE: "askpass" } },
    );
    assert.equal(asked.ok, true, asked.error || "askpass run failed");
    assert.ok(asked.candidates.some((c) => c.value === FAKE_GROQ), "askpass env reached ssh");
    assert.ok(!JSON.stringify(asked).includes(secret), "password never appears in the result");

    const failed = await runRemoteScan(
      { host: "laptop.local", user: "alice", password: secret, shell: "posix" },
      { sshBin: fakeSsh, env: { ...process.env, T5_FAKE_MODE: "fail" } },
    );
    assert.equal(failed.ok, false);
    assert.match(failed.error, /Permission denied|askpass|no askpass/i);
    assert.ok(!failed.error.includes(secret), "password never appears in an error");
    assert.deepEqual(failed.candidates, []);

    const missing = await runRemoteScan(
      { host: "x", user: "y", shell: "posix" },
      { sshBin: join(dir, "missing-ssh-binary") },
    );
    assert.equal(missing.ok, false);
    assert.ok(missing.error.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI --test keeps only live keys and merges the vault without duplicates", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-live-test-"));
  const scanDir = join(dir, "scan");
  mkdirSync(scanDir, { recursive: true });
  writeFileSync(join(scanDir, "docs.txt"), `OPENAI_API_KEY=${FAKE_KEY}\n`);
  writeFileSync(join(scanDir, "notes.md"), "OPENROUTER_API_KEY=sk-or-v1-abcdefghijklmnopqrstuvwxyz012345\n");
  writeFileSync(join(scanDir, "more.txt"), `GROQ_API_KEY=${FAKE_GROQ}\n`);

  const server = http.createServer((req, res) => {
    if (req.url === "/ok") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); return; }
    if (req.url === "/bad") { res.writeHead(401, { "content-type": "application/json" }); res.end("{}"); return; }
    if (req.url === "/limit") { res.writeHead(429, { "content-type": "application/json" }); res.end("{}"); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const endpointsPath = join(dir, "endpoints.json");
  writeFileSync(endpointsPath, JSON.stringify({
    openai: { url: `${base}/ok`, header: "bearer" },
    openrouter: { url: `${base}/bad`, header: "bearer" },
    groq: { url: `${base}/limit`, header: "bearer" },
    anthropic: { url: `${base}/ok`, header: "x-api-key" },
  }));
  const liveOut = join(dir, "live.json");
  const vault = join(dir, "vault.json");
  const allOut = join(dir, "all.json");
  try {
    const first = await runCli([
      "--test", "--delay", "0", "--timeout", "5000",
      "--endpoints", endpointsPath, "--live-out", liveOut, "--vault", vault, "--out", allOut, scanDir,
    ]);
    assert.equal(first.code, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /1 working, 1 rate limited, 1 rejected/);
    assert.ok(!existsSync(allOut), "scan-all file is not written in --test mode");
    const live = JSON.parse(readFileSync(liveOut, "utf8"));
    assert.equal(live.candidates.length, 1);
    assert.equal(live.candidates[0].value, FAKE_KEY);
    assert.equal(live.candidates[0].status, "working");
    assert.equal(live.summary.total, 3);
    assert.equal(live.summary.working, 1);
    assert.equal(live.summary.rejected, 1);
    assert.equal(live.summary.rateLimited, 1);
    const vault1 = JSON.parse(readFileSync(vault, "utf8"));
    assert.equal(vault1.tool, "trust5-vault");
    assert.equal(vault1.keys.length, 1);
    assert.equal(vault1.keys[0].providerId, "openai");
    assert.equal(vault1.keys[0].lastTest.result.ok, true);

    // A second run with a new key adds to the same vault file.
    const scanDir2 = join(dir, "scan2");
    mkdirSync(scanDir2, { recursive: true });
    writeFileSync(join(scanDir2, "a.txt"), "ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuv0123456789\n");
    const second = await runCli([
      "--test", "--delay", "0", "--endpoints", endpointsPath, "--live-out", join(dir, "live2.json"), "--vault", vault, scanDir2,
    ]);
    assert.equal(second.code, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /added 1 key, now holds 2/);
    const vault2 = JSON.parse(readFileSync(vault, "utf8"));
    assert.equal(vault2.keys.length, 2);
    assert.ok(vault2.keys.some((k) => k.providerId === "anthropic"));

    // Repeating the same scan adds nothing.
    const third = await runCli([
      "--test", "--delay", "0", "--endpoints", endpointsPath, "--live-out", join(dir, "live3.json"), "--vault", vault, scanDir2,
    ]);
    assert.equal(third.code, 0, third.stderr || third.stdout);
    assert.match(third.stdout, /added 0 keys, now holds 2/);
    assert.equal(JSON.parse(readFileSync(vault, "utf8")).keys.length, 2);

    // Zero candidates still writes a valid empty live file.
    const emptyDir = join(dir, "empty");
    mkdirSync(emptyDir, { recursive: true });
    writeFileSync(join(emptyDir, "plain.txt"), "nothing to see here\n");
    const emptyOut = join(dir, "empty-live.json");
    const empty = await runCli(["--test", "--delay", "0", "--live-out", emptyOut, emptyDir]);
    assert.equal(empty.code, 0, empty.stderr || empty.stdout);
    assert.match(empty.stdout, /No key candidates found/);
    const emptyLive = JSON.parse(readFileSync(emptyOut, "utf8"));
    assert.deepEqual(emptyLive.candidates, []);
    assert.equal(emptyLive.summary.total, 0);
  } finally {
    server.closeAllConnections?.();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI --targets scans remote machines with --ssh-bin and continues after one failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-remote-cli-"));
  const fakeSsh = writeFakeSsh(dir);
  const targetsPath = join(dir, "targets.json");
  writeFileSync(targetsPath, JSON.stringify([
    { host: "okhost", user: "alice", paths: ["/home/alice"] },
    { host: "failhost", user: "bob", paths: ["/home/bob"] },
  ]));
  const out = join(dir, "remote.json");
  try {
    const res = await runCli(["--targets", targetsPath, "--out", out, "--ssh-bin", fakeSsh], {
      env: { ...process.env, T5_FAKE_MODE: "ok" },
    });
    assert.equal(res.code, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /Scanning alice@okhost/);
    assert.match(res.stdout, /Could not scan bob@failhost: .*Connection refused/);
    const data = JSON.parse(readFileSync(out, "utf8"));
    assert.ok(data.roots.includes("ssh://alice@okhost"));
    assert.ok(data.roots.includes("ssh://bob@failhost"));
    assert.equal(data.remoteErrors.length, 1);
    assert.equal(data.remoteErrors[0].target, "bob@failhost");
    assert.equal(data.filesRead, 1, "no local home folder scan happened");
    const hit = data.candidates.find((c) => c.value === FAKE_KEY);
    assert.ok(hit, "remote key parsed into the scan file");
    assert.ok(hit.sources.includes("alice@okhost:/home/alice/.env"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
