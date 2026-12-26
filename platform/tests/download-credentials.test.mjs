import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdtempSync, existsSync, readFileSync, statSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadVerified, assertDownloadUrl } from "../src/download.mjs";
import { createCredentialStore, redactSecret, maskSecret, windowsProtector } from "../src/credentials.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");

async function withServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try { return await fn(url); } finally { await new Promise((r) => server.close(r)); }
}

test("download verifies size and checksum, and rejects a changed file", async () => {
  const body = Buffer.from("Trust5 verified download payload ".repeat(200));
  const dir = mkdtempSync(join(tmpdir(), "t5dl-"));
  await withServer((req, res) => {
    res.writeHead(200, { "content-length": body.length });
    res.end(body);
  }, async (url) => {
    const dest = join(dir, "file.bin");
    const progress = [];
    const result = await downloadVerified({ url: `${url}/file.bin`, dest, sha256: sha(body), expectedSize: body.length, onProgress: (e) => progress.push(e.phase) });
    assert.equal(result.ok, true);
    assert.equal(readFileSync(dest).toString(), body.toString());
    assert.ok(progress.includes("verifying") && progress.includes("done"));

    await assert.rejects(
      downloadVerified({ url: `${url}/file.bin`, dest: join(dir, "bad.bin"), sha256: "0".repeat(64), expectedSize: body.length }),
      /Checksum check failed/,
    );
    assert.equal(existsSync(join(dir, "bad.bin")), false);
    await assert.rejects(downloadVerified({ url: `${url}/file.bin`, dest: join(dir, "size.bin"), sha256: sha(body), expectedSize: 5 }), /size check failed|Checksum/);
  });
  rmSync(dir, { recursive: true, force: true });
});

test("download resumes from a partial file with an HTTP Range request", async () => {
  const body = Buffer.from("A".repeat(5000) + "B".repeat(5000));
  const dir = mkdtempSync(join(tmpdir(), "t5dl-"));
  const ranges = [];
  await withServer((req, res) => {
    const range = req.headers.range;
    ranges.push(range || "");
    if (range) {
      const start = Number(/bytes=(\d+)-/.exec(range)[1]);
      res.writeHead(206, { "content-length": body.length - start, "content-range": `bytes ${start}-${body.length - 1}/${body.length}` });
      res.end(body.subarray(start));
    } else {
      res.writeHead(200, { "content-length": body.length });
      res.end(body);
    }
  }, async (url) => {
    const dest = join(dir, "resume.bin");
    writeFileSync(`${dest}.part`, body.subarray(0, 5000));
    const result = await downloadVerified({ url, dest, sha256: sha(body), expectedSize: body.length });
    assert.equal(result.ok, true);
    assert.equal(result.resumed, true);
    assert.equal(ranges[0], "bytes=5000-");
    assert.equal(readFileSync(dest).length, 10000);
  });
  rmSync(dir, { recursive: true, force: true });
});

test("a paused download keeps the partial file and can continue", async () => {
  const body = Buffer.from("C".repeat(60000));
  const dir = mkdtempSync(join(tmpdir(), "t5dl-"));
  await withServer(async (req, res) => {
    const start = req.headers.range ? Number(/bytes=(\d+)-/.exec(req.headers.range)[1]) : 0;
    res.writeHead(start ? 206 : 200, { "content-length": body.length - start });
    const part = body.subarray(start);
    let i = 0;
    const timer = setInterval(() => {
      if (i >= part.length) { clearInterval(timer); res.end(); return; }
      res.write(part.subarray(i, i + 4000));
      i += 4000;
    }, 20);
    req.on("close", () => clearInterval(timer));
  }, async (url) => {
    const dest = join(dir, "pause.bin");
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 60);
    const first = await downloadVerified({ url, dest, sha256: sha(body), expectedSize: body.length, signal: ctrl.signal });
    assert.equal(first.ok, false);
    assert.equal(first.paused, true);
    assert.ok(first.bytes > 0);
    assert.equal(existsSync(dest), false);
    const second = await downloadVerified({ url, dest, sha256: sha(body), expectedSize: body.length });
    assert.equal(second.ok, true);
    assert.equal(readFileSync(dest).length, body.length);
  });
  rmSync(dir, { recursive: true, force: true });
});

test("download refuses non-https remote URLs and missing checksums", async () => {
  assert.throws(() => assertDownloadUrl("http://example.com/a.zip"), /https/);
  assert.throws(() => assertDownloadUrl("file:///etc/passwd"), /https/);
  assert.equal(assertDownloadUrl("http://127.0.0.1:8080/a.zip"), "http://127.0.0.1:8080/a.zip");
  await assert.rejects(downloadVerified({ url: "https://example.com/a", dest: "/tmp/x", sha256: "" }), /SHA-256/);
});

test("credential store encrypts values at rest, never lists secrets and masks output", () => {
  const dir = mkdtempSync(join(tmpdir(), "t5cred-"));
  const fakeProtector = {
    scheme: "test-protector",
    protect: (plain) => Buffer.from([...Buffer.from(plain, "utf8")].reverse()).toString("base64"),
    unprotect: (cipher) => Buffer.from([...Buffer.from(cipher, "base64")].reverse()).toString("utf8"),
  };
  const store = createCredentialStore({ dataDir: dir, protector: fakeProtector });
  const secret = "sk-test-1234567890abcdefghijklmnop";
  const saved = store.set("OpenAI", secret, { providerName: "OpenAI" });
  assert.equal(saved.mask, "••••mnop");
  assert.equal(store.get("openai"), secret);
  assert.equal(store.has("openai"), true);
  const raw = readFileSync(join(dir, "credentials.json"), "utf8");
  assert.equal(raw.includes(secret), false, "plaintext secret must not be in the file");
  const listed = store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].secret, undefined);
  assert.equal(JSON.stringify(listed).includes(secret), false);
  assert.equal(listed[0].mask, "••••mnop");
  assert.equal(store.remove("openai"), true);
  assert.equal(store.has("openai"), false);
  const fileMode = statSync(join(dir, "credentials.json")).mode & 0o777;
  assert.equal(fileMode, 0o600);
  rmSync(dir, { recursive: true, force: true });
});

test("non-Windows fallback and masking helpers behave correctly", () => {
  const dir = mkdtempSync(join(tmpdir(), "t5cred-"));
  const store = createCredentialStore({ dataDir: dir, platform: "linux" });
  assert.equal(store.scheme, "file-owner-only");
  store.set("groq", "gsk_abcdefghijklmnop1234");
  assert.equal(store.get("groq"), "gsk_abcdefghijklmnop1234");
  assert.equal(readFileSync(join(dir, "credentials.json"), "utf8").includes("gsk_abcdefghijklmnop1234"), false);
  assert.equal(maskSecret("sk-1234567890abcd"), "••••abcd");
  assert.equal(redactSecret("Bearer sk-1234567890abcd"), "Bea••••abcd");
  assert.equal(redactSecret("short"), "••••");
  assert.equal(redactSecret(""), "");
  rmSync(dir, { recursive: true, force: true });
});

test("Windows DPAPI protector uses powershell with the payload only in the environment", () => {
  const calls = [];
  const fakeExec = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return "ZW5jcnlwdGVk";
  };
  const prot = windowsProtector(fakeExec);
  assert.equal(prot.scheme, "dpapi-current-user");
  const out = prot.protect("secret-value");
  assert.equal(out, "encrypted");
  assert.equal(calls[0].cmd, "powershell.exe");
  assert.ok(calls[0].args.includes("-EncodedCommand"));
  assert.equal(calls[0].args.join(" ").includes("secret-value"), false, "secret is not in argv");
  assert.equal(Buffer.from(calls[0].opts.env.TRUST5_DPAPI_PAYLOAD, "base64").toString(), "secret-value");
});
