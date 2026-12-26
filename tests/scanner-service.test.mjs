// Local service scanner route: validation, CORS, local scan + live key check,
// and SSH target merging with safe error text.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import { createService } from "../service/server.mjs";
import { detectNetworkTargets } from "../service/scanner.mjs";

const OPENAI_KEY = "sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa1111";
const GROQ_KEY = "gsk_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2222";
const GOOGLE_KEY = "AIzaCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC3333";

function tmpDir(prefix = "trust5-scanner-svc-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function startService(t, opts = {}) {
  const dataDir = opts.dataDir || tmpDir();
  const app = createService({ dataDir, token: "test-token", ...opts });
  const info = await app.listen(0);
  t.after(async () => {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { app, url: info.url, dataDir };
}

async function post(url, path, body, token = "test-token") {
  const res = await fetch(`${url}${path}`, {
    method: "POST",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, body: json, text };
}

// Local mock provider check server. /ok needs the exact OpenAI key in the
// Authorization header, so the test proves the key went in the right place.
async function startCheckServer(t, expected = OPENAI_KEY) {
  const hits = [];
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    hits.push({ url: req.url, pathname, auth: req.headers.authorization || "" });
    res.setHeader("content-type", "application/json");
    if (pathname === "/ok") {
      const allowed = Array.isArray(expected) ? expected : [expected];
      if (!allowed.some((k) => req.headers.authorization === `Bearer ${k}`)) {
        res.writeHead(401);
        res.end('{"error":"missing bearer"}');
        return;
      }
      res.writeHead(200);
      res.end('{"data":[{"id":"model-one"}]}');
    } else if (pathname === "/bad") {
      res.writeHead(401);
      res.end('{"error":"invalid key"}');
    } else if (pathname === "/limit") {
      res.writeHead(429);
      res.end('{"error":"rate limited"}');
    } else {
      res.writeHead(404);
      res.end("{}");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const endpoints = {
    openai: { url: `${base}/ok`, header: "bearer" },
    groq: { url: `${base}/bad`, header: "bearer" },
    google: { url: `${base}/limit`, header: "query" },
  };
  return { base, endpoints, hits };
}

function makeScanDir() {
  const dir = tmpDir("trust5-scanner-files-");
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "notes.txt"), `OPENAI_API_KEY=${OPENAI_KEY}\n`);
  writeFileSync(join(dir, "docs", "settings.yaml"), `groq_api_key: "${GROQ_KEY}"\n`);
  writeFileSync(join(dir, "docs", "plan.md"), `Use ${GOOGLE_KEY} for maps.\n`);
  return dir;
}

test("scanner route: OPTIONS preflight allows extension origins only", async (t) => {
  const { url } = await startService(t);
  const ext = await fetch(`${url}/scanner/run`, {
    method: "OPTIONS",
    headers: {
      origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization, content-type",
    },
  });
  assert.equal(ext.status, 204);
  assert.equal(ext.headers.get("access-control-allow-origin"), "chrome-extension://abcdefghijklmnopabcdefghijklmnop");
  assert.match(ext.headers.get("access-control-allow-methods") || "", /POST/);
  assert.match(ext.headers.get("access-control-allow-headers") || "", /authorization/i);

  const web = await fetch(`${url}/scanner/run`, {
    method: "OPTIONS",
    headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
  });
  assert.equal(web.status, 204);
  assert.equal(web.headers.get("access-control-allow-origin"), null);
});

test("scanner route: needs the bearer token", async (t) => {
  const { url } = await startService(t);
  const noAuth = await post(url, "/scanner/run", { roots: ["/tmp"] }, "");
  assert.equal(noAuth.status, 401);
  const wrong = await post(url, "/scanner/run", { roots: ["/tmp"] }, "nope");
  assert.equal(wrong.status, 401);
});

test("scanner route: rejects bad input before scanning and never echoes passwords", async (t) => {
  const { url } = await startService(t);
  const empty = await post(url, "/scanner/run", {});
  assert.equal(empty.status, 400);
  assert.match(empty.body.error.message, /at least one local folder or one remote target/i);

  const relative = await post(url, "/scanner/run", { roots: ["relative/folder"] });
  assert.equal(relative.status, 400);
  assert.match(relative.body.error.message, /full path/i);

  const missingDir = await post(url, "/scanner/run", { roots: [join(tmpdir(), "trust5-no-such-folder-xyz")] });
  assert.equal(missingDir.status, 400);
  assert.match(missingDir.body.error.message, /does not exist/i);

  const notDir = join(tmpDir("trust5-scanner-file-"), "file.txt");
  writeFileSync(notDir, "hello");
  const fileRoot = await post(url, "/scanner/run", { roots: [notDir] });
  assert.equal(fileRoot.status, 400);
  assert.match(fileRoot.body.error.message, /not a folder/i);

  const badTarget = await post(url, "/scanner/run", {
    targets: [{ host: "192.168.1.9", password: "super-secret-pw-123" }],
  });
  assert.equal(badTarget.status, 400);
  assert.match(badTarget.body.error.message, /needs a user/i);
  assert.ok(!badTarget.text.includes("super-secret-pw-123"), "password must not appear in the error reply");
});

test("scanner route: scanPc scans resolved PC roots with limits and returns working keys", async (t) => {
  const check = await startCheckServer(t);
  const { url } = await startService(t, { scannerEndpoints: check.endpoints, scannerDeps: { pcRoots: [makeScanDir()] } });
  const res = await post(url, "/scanner/run", { scanPc: true, test: true, delayMs: 0 });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.scanPc, true);
  assert.equal(res.body.pcRoots.length, 1);
  assert.ok(res.body.filesRead >= 3, "PC scan should read the fixture files");
  assert.ok(res.body.dirsScanned >= 2);
  assert.equal(res.body.summary.working, 1);
  assert.equal(res.body.working[0].value, OPENAI_KEY);
  assert.equal(res.body.truncated, false);
  assert.deepEqual(res.body.warnings, []);

  // No explicit folders needed, but scanPc must be a real boolean flag.
  const off = await post(url, "/scanner/run", { roots: [], targets: [], scanPc: false });
  assert.equal(off.status, 400);
});

test("scanner route: local scan tests keys and returns only working keys", async (t) => {
  const check = await startCheckServer(t);
  const { url } = await startService(t, { scannerEndpoints: check.endpoints });
  const dir = makeScanDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const res = await post(url, "/scanner/run", { roots: [dir], test: true, delayMs: 0 });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.tested, true);
  assert.deepEqual(
    { working: res.body.summary.working, rateLimited: res.body.summary.rateLimited, rejected: res.body.summary.rejected, error: res.body.summary.error },
    { working: 1, rateLimited: 1, rejected: 1, error: 0 },
  );
  assert.equal(res.body.working.length, 1);
  assert.equal(res.body.working[0].value, OPENAI_KEY);
  assert.equal(res.body.working[0].providerTested, "openai");
  assert.ok(res.body.working[0].sources.some((s) => s.endsWith("notes.txt")));
  assert.ok(!res.text.includes(GROQ_KEY), "rejected key must not come back");
  assert.ok(!res.text.includes(GOOGLE_KEY), "rate-limited key must not come back");
  assert.ok(check.hits.some((h) => h.url === "/ok" && h.auth === `Bearer ${OPENAI_KEY}`), "working key went in the bearer header");
  const googleHit = check.hits.find((h) => h.pathname === "/limit");
  assert.ok(googleHit && googleHit.url.includes("key="), "query-style key went in the URL query");
});

test("scanner route: test off returns counts only, no key values", async (t) => {
  const { url } = await startService(t);
  const dir = makeScanDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const res = await post(url, "/scanner/run", { roots: [dir], test: false });
  assert.equal(res.status, 200);
  assert.equal(res.body.tested, false);
  assert.equal(res.body.scanned, 3);
  assert.deepEqual(res.body.working, []);
  assert.deepEqual(res.body.candidates, []);
  assert.ok(!res.text.includes(OPENAI_KEY) && !res.text.includes(GROQ_KEY) && !res.text.includes(GOOGLE_KEY));
  assert.match(res.body.note, /not tested/i);
});

test("scanner route: remote targets merge results, keep going, strip passwords", async (t) => {
  const remoteKey = "sk-proj-remoteeeeeeeeeeeeeeeeeeeeeeee4444";
  const check = await startCheckServer(t, [OPENAI_KEY, remoteKey]);
  const seenTargets = [];
  const scannerDeps = {
    endpoints: check.endpoints,
    runRemote: async (target, opts) => {
      seenTargets.push({ host: target.host, user: target.user, sshBin: opts.sshBin });
      if (target.host === "bad.local") throw new Error(`ssh failed for bob using pw-bad-secret-999`);
      return {
        ok: true,
        filesRead: 1,
        candidates: [
          {
            value: remoteKey,
            providers: ["openai"],
            varNames: ["OPENAI_API_KEY"],
            hits: 1,
            sources: [`${target.user}@${target.host}:/home/alice/docs/keys.txt`],
          },
        ],
      };
    },
  };
  const { url } = await startService(t, { scannerDeps });
  const res = await post(url, "/scanner/run", {
    targets: [
      { host: "good.local", user: "alice", password: "pw-good-secret-111", paths: ["/home/alice/docs"] },
      { host: "bad.local", user: "bob", password: "pw-bad-secret-999", paths: ["/home/bob/docs"] },
    ],
    test: true,
    delayMs: 0,
  });
  assert.equal(res.status, 200);
  assert.equal(seenTargets.length, 2);
  assert.equal(seenTargets[0].sshBin, "ssh");
  assert.equal(res.body.working.length, 1);
  assert.equal(res.body.working[0].value, remoteKey);
  assert.ok(res.body.working[0].sources[0].includes("alice@good.local:/home/alice/docs/keys.txt"));
  assert.equal(res.body.remoteErrors.length, 1);
  assert.equal(res.body.remoteErrors[0].target, "bob@bad.local");
  assert.match(res.body.remoteErrors[0].error, /\[password\]/);
  assert.ok(!res.text.includes("pw-bad-secret-999"), "bad target password must not leak");
  assert.ok(!res.text.includes("pw-good-secret-111"), "good target password must not leak");
});

test("scanner route: scanner failure becomes a clean 500 without raw details", async (t) => {
  // Force a 500 with a failing local scan. A remote failure is reported per
  // target instead, so it never becomes a 500.
  const dataDir = tmpDir();
  const app = createService({
    dataDir,
    token: "test-token",
    scannerDeps: { scanLocal: async () => { throw new Error("disk exploded: pw-should-not-leak"); } },
    quiet: true,
  });
  const info = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const dir = makeScanDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const res = await post(info.url, "/scanner/run", { roots: [dir] });
  assert.equal(res.status, 500);
  assert.equal(res.body.error.code, "scan_failed");
  assert.ok(!res.text.includes("pw-should-not-leak"));
  assert.ok(!res.text.includes("disk exploded"));
});

test("network discovery finds only SSH hosts and limits the list", async () => {
  const seenPorts = [];
  const targets = await detectNetworkTargets({
    subnets: ["192.168.1.0/30"],
    userName: "alice",
    expand: () => ["192.168.1.1", "192.168.1.2", "192.168.1.3"],
    sweep: async (_ips, opts) => {
      seenPorts.push(opts.ports);
      assert.equal(opts.banner, false);
      return [
        { ip: "192.168.1.1", ports: [22] },
        { ip: "192.168.1.2", ports: [80] },
        { ip: "192.168.1.3", ports: [22, 80] },
      ];
    },
  });
  assert.deepEqual(seenPorts, [[22]]);
  assert.deepEqual(targets.map((t) => [t.host, t.user, t.port]), [
    ["192.168.1.1", "alice", 22],
    ["192.168.1.3", "alice", 22],
  ]);
  assert.deepEqual(targets[0].paths, ["$HOME"]);
  assert.equal(targets[0].password, "", "network discovery never invents a password");

  const capped = await detectNetworkTargets({
    subnets: ["10.0.0.0/24"],
    userName: "bob",
    expand: () => ["10.0.0.1", "10.0.0.2", "10.0.0.3"],
    maxHosts: 2,
    sweep: async () => [
      { ip: "10.0.0.1", ports: [22] },
      { ip: "10.0.0.2", ports: [22] },
      { ip: "10.0.0.3", ports: [22] },
    ],
  });
  assert.equal(capped.length, 2);
});

test("scanner route: autoNetwork discovers SSH servers and scans them without extra input", async (t) => {
  const remoteKey = "sk-proj-networkscaneeeeeeeeeeeeeeeeeeee5555";
  const check = await startCheckServer(t, [OPENAI_KEY, remoteKey]);
  const seen = [];
  const discovered = [];
  const scannerDeps = {
    scannerEndpoints: check.endpoints,
    discoverNetwork: async (opts) => {
      discovered.push(opts);
      return [{ name: "auto.local", host: "auto.local", user: "alice", port: 22, keyPath: "", password: "", paths: ["$HOME"], shell: "posix" }];
    },
    runRemote: async (target) => {
      seen.push({ host: target.host, user: target.user, paths: target.paths });
      return {
        ok: true,
        filesRead: 1,
        candidates: [{ value: remoteKey, providers: ["openai"], varNames: ["OPENAI_API_KEY"], hits: 1, sources: [`${target.user}@${target.host}:/home/alice/.env`] }],
      };
    },
  };
  const { url } = await startService(t, { scannerEndpoints: check.endpoints, scannerDeps });
  const res = await post(url, "/scanner/run", { autoNetwork: true, test: true, delayMs: 0 });
  assert.equal(res.status, 200);
  assert.equal(res.body.autoNetwork, true);
  assert.deepEqual(res.body.networkHosts, ["alice@auto.local"]);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], { host: "auto.local", user: "alice", paths: ["$HOME"] });
  assert.equal(res.body.working.length, 1);
  assert.equal(res.body.working[0].value, remoteKey);
  assert.ok(res.body.working[0].sources[0].includes("alice@auto.local"));
  assert.deepEqual(discovered[0].extraCidrs, [], "no extra ranges by default");

  // No servers found is a warning, not a failure.
  const quiet = await startService(t, { scannerEndpoints: check.endpoints, scannerDeps: { discoverNetwork: async () => [] } });
  const empty = await post(quiet.url, "/scanner/run", { autoNetwork: true, test: true, delayMs: 0 });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.networkHosts, []);
  assert.ok(empty.body.warnings.some((w) => /No SSH servers/i.test(w)));
});

test("scanner route: networkCidrs are passed to discovery and bad ranges are rejected", async (t) => {
  const seen = [];
  const { url } = await startService(t, {
    scannerDeps: {
      scanLocal: async () => ({ filesRead: 0, candidates: [], warnings: [] }),
      discoverNetwork: async (opts) => {
        seen.push(opts.extraCidrs);
        return [];
      },
    },
  });
  const res = await post(url, "/scanner/run", {
    autoNetwork: true,
    networkCidrs: ["192.168.1.0/24", "10.0.0.0/24", "192.168.1.0/24"],
    test: false,
    delayMs: 0,
  });
  assert.equal(res.status, 200);
  assert.deepEqual(seen, [["192.168.1.0/24", "10.0.0.0/24"]]);
  assert.deepEqual(res.body.networkCidrs, ["192.168.1.0/24", "10.0.0.0/24"]);

  const tooBig = await post(url, "/scanner/run", { autoNetwork: true, networkCidrs: ["10.0.0.0/8"], test: false });
  assert.equal(tooBig.status, 400);
  assert.ok(!tooBig.text.includes("10.0.0.0/8") || tooBig.body?.error?.code === "bad_request");

  const bad = await post(url, "/scanner/run", { autoNetwork: true, networkCidrs: ["not-a-range"], test: false });
  assert.equal(bad.status, 400);

  const tooMany = await post(url, "/scanner/run", {
    autoNetwork: true,
    networkCidrs: ["10.0.0.0/24", "10.0.1.0/24", "10.0.2.0/24", "10.0.3.0/24", "10.0.4.0/24", "10.0.5.0/24", "10.0.6.0/24", "10.0.7.0/24", "10.0.8.0/24"],
    test: false,
  });
  assert.equal(tooMany.status, 400);
});

test("network discovery adds extra ranges, dedupes them and caps found hosts at 25", async () => {
  const sweeps = [];
  const targets = await detectNetworkTargets({
    subnets: ["192.168.1.0/30"],
    extraCidrs: ["10.0.0.0/24", "192.168.1.0/30"],
    userName: "alice",
    expand: (cidr) => (cidr === "10.0.0.0/24" ? ["10.0.0.5"] : ["192.168.1.1"]),
    sweep: async (ips) => {
      sweeps.push(ips);
      return ips.map((ip) => ({ ip, ports: [22] }));
    },
  });
  assert.deepEqual(sweeps, [["192.168.1.1"], ["10.0.0.5"]], "extra range adds one sweep and the duplicate is skipped");
  assert.deepEqual(targets.map((t) => t.host), ["192.168.1.1", "10.0.0.5"]);

  const many = await detectNetworkTargets({
    subnets: ["10.1.0.0/24"],
    userName: "bob",
    expand: () => Array.from({ length: 30 }, (_, i) => `10.1.0.${i + 1}`),
    sweep: async (ips) => ips.map((ip) => ({ ip, ports: [22] })),
  });
  assert.equal(many.length, 25, "the default host cap is 25");
});
