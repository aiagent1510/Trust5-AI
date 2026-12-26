// Provider credential discovery and the /providers/discover service route.
// All provider checks use a local HTTP server; no external network calls.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeKeyCandidate } from "../agent/trust5-keycheck.mjs";
import { runProviderDiscovery, ProviderDiscoveryError, maskCredential } from "../service/provider-discovery.mjs";
import { createService } from "../service/server.mjs";

function makeProviderServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const send = (status, body) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const pathname = new URL(req.url, "http://127.0.0.1").pathname;
      if (pathname === "/openai") return send(200, { data: [{ id: "m1" }, { id: "m2" }] });
      if (pathname === "/google") return send(200, { models: [{ name: "models/gemini-x" }, { name: "models/gemini-y" }] });
      if (pathname === "/groq") return send(401, { error: "bad key" });
      if (pathname === "/limit") return send(429, { error: "rate limited" });
      return send(404, { error: "not found" });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

test("probeKeyCandidate returns models, latency and auth, and never leaks the key", async (t) => {
  const { server, base } = await makeProviderServer();
  t.after(() => server.close());
  const secret = "sk-proj-probeSecretKey1234567890abcdef";
  const endpoints = {
    openai: { url: `${base}/openai` },
    google: { url: `${base}/google`, header: "query" },
    groq: { url: `${base}/groq` },
    openaiLimit: { url: `${base}/limit` },
  };

  const ok = await probeKeyCandidate({ value: secret, providers: ["openai"], sources: ["env:OPENAI_API_KEY"] }, { endpoints });
  assert.equal(ok.status, "working");
  assert.equal(ok.live, true);
  assert.equal(ok.auth, "Bearer");
  assert.deepEqual(ok.models, ["m1", "m2"]);
  assert.ok(ok.latencyMs >= 0);
  assert.ok(!ok.detail.includes(secret), "detail must not contain the key");
  assert.equal(ok.sources[0], "env:OPENAI_API_KEY");

  const google = await probeKeyCandidate({ value: "AIzaProbeKey1234567890abcdefghijklmnopqrstuv", providers: ["google"] }, { endpoints });
  assert.equal(google.status, "working");
  assert.equal(google.auth, "API key query");
  assert.deepEqual(google.models, ["gemini-x", "gemini-y"]);

  const bad = await probeKeyCandidate({ value: secret, providers: ["groq"] }, { endpoints });
  assert.equal(bad.status, "rejected");
  assert.equal(bad.httpStatus, 401);
  assert.ok(!bad.detail.includes(secret));

  const limited = await probeKeyCandidate({ value: secret, providers: ["openai"] }, { endpoints: { openai: endpoints.openaiLimit } });
  assert.equal(limited.status, "rate_limited");
  assert.deepEqual(limited.models, []);
  assert.equal(limited.auth, "Bearer");
});

test("runProviderDiscovery validates paths and masks credentials", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-discovery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const envKey = "sk-proj-envOnlySecret1234567890abcdef";
  const env = { OPENAI_API_KEY: envKey, PATH: "/usr/bin" };
  let seen = 0;
  const result = await runProviderDiscovery(
    { includeEnv: true, delayMs: 0 },
    {
      env,
      testProbe: async (candidate, opts) => {
        seen++;
        assert.equal(opts.timeoutMs, 12000);
        return { ...candidate, status: "working", live: true, httpStatus: 200, providerTested: "openai", detail: "200 OK", latencyMs: 3, models: ["m1", "m2"], auth: "Bearer" };
      },
    },
  );
  assert.equal(seen, 1);
  assert.equal(result.envCount, 1);
  assert.equal(result.summary.working, 1);
  assert.equal(result.inventory.length, 1);
  assert.equal(result.inventory[0].provider, "openai");
  assert.equal(result.inventory[0].credential, "sk-p…cdef");
  assert.ok(!result.inventory[0].credential.includes(envKey));
  assert.deepEqual(result.inventory[0].sources, ["env:OPENAI_API_KEY"]);
  assert.deepEqual(result.inventory[0].models, ["m1", "m2"]);
  assert.equal(result.inventory[0].modelCount, 2);
  assert.equal(result.working[0].value, envKey);

  for (const bad of [
    { paths: "not-an-array" },
    { paths: Array.from({ length: 21 }, (_, i) => join(dir, `p${i}`)) },
  ]) {
    await assert.rejects(() => runProviderDiscovery(bad, { env }), (e) => e instanceof ProviderDiscoveryError && e.status === 400);
  }

  // A missing folder is a warning, not a failed run: env results still come back.
  const missing = join(dir, "missing-folder");
  const withMissing = await runProviderDiscovery(
    { includeEnv: true, paths: [missing], delayMs: 0 },
    { env, testProbe: async (candidate) => ({ ...candidate, status: "working", live: true, httpStatus: 200, providerTested: "openai", detail: "200 OK", latencyMs: 1, models: [], auth: "Bearer" }) },
  );
  assert.equal(withMissing.summary.working, 1);
  assert.equal(withMissing.warnings.length, 1);
  assert.match(withMissing.warnings[0], /not found/i);
  assert.equal(withMissing.pathResults[0].kind, "missing");
  assert.ok(!JSON.stringify(withMissing.warnings).includes(envKey));

  // A short folder name is read inside the home folder; quoted paths work too.
  const home = mkdtempSync(join(tmpdir(), "trust5-discovery-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cfg = join(home, "configs");
  mkdirSync(join(cfg, "nested"), { recursive: true });
  const shortKey = "sk-proj-shortFolderKey1234567890abcdef";
  writeFileSync(join(cfg, "nested", "app.env"), `OPENAI_API_KEY=${shortKey}\n`);
  for (const input of ["configs", `"${cfg}"`]) {
    const got = await runProviderDiscovery(
      { includeEnv: false, paths: [input], delayMs: 0 },
      {
        env: {},
        homeDir: home,
        testProbe: async (candidate) => ({ ...candidate, status: "working", live: true, httpStatus: 200, providerTested: "openai", detail: "200 OK", latencyMs: 1, models: [], auth: "Bearer" }),
      },
    );
    assert.equal(got.summary.working, 1, `folder input should find the key: ${input}`);
    assert.equal(got.working[0].value, shortKey);
    assert.equal(got.pathResults[0].kind, "folder");
    assert.ok(got.pathResults[0].filesRead >= 1);
    assert.deepEqual(got.warnings, []);
  }
  assert.equal(maskCredential("short"), "••••");
  assert.equal(maskCredential(""), "••••");
});

test("runProviderDiscovery scanPc searches resolved PC roots and reports files", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "trust5-pc-scan-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const deep = join(root, "Users", "me", "Documents");
  mkdirSync(deep, { recursive: true });
  const diskKey = "sk-proj-diskKey1234567890abcdefghijkl";
  writeFileSync(join(deep, "backup.txt"), `OPENAI_API_KEY=${diskKey}\n`);
  const cache = join(root, ".cache");
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, "ignored.txt"), "OPENAI_API_KEY=sk-proj-cacheKey1234567890abcdefghij\n");
  const seen = [];
  const result = await runProviderDiscovery(
    { includeEnv: false, scanPc: true, delayMs: 0 },
    {
      env: {},
      pcRoots: [root],
      maxPcFiles: 500,
      maxPcMs: 5000,
      testProbe: async (candidate) => {
        seen.push(candidate.value);
        return { ...candidate, status: "working", live: true, httpStatus: 200, providerTested: "openai", detail: "200 OK", latencyMs: 1, models: ["m1"], auth: "Bearer" };
      },
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.scanPc, true);
  assert.equal(result.pcRoots.length, 1);
  assert.equal(result.pcRoots[0].path, root);
  assert.ok(result.filesRead >= 1);
  assert.ok(result.dirsScanned >= 1);
  assert.deepEqual(seen, [diskKey], "the .cache folder is skipped during a PC scan");
  assert.equal(result.summary.working, 1);
  assert.ok(result.inventory[0].sources.some((src) => src.endsWith("backup.txt")));
  assert.deepEqual(result.warnings, []);
  assert.equal(result.truncated, false);

  // A tiny file limit marks the scan as partial instead of running away.
  const partial = await runProviderDiscovery(
    { includeEnv: false, scanPc: true, delayMs: 0 },
    {
      env: {},
      pcRoots: [root],
      maxPcFiles: 1,
      testProbe: async (candidate) => ({ ...candidate, status: "rejected", live: false, httpStatus: 401, providerTested: "openai", detail: "401", latencyMs: 1, models: [], auth: "Bearer" }),
    },
  );
  assert.equal(partial.truncated, true);
  assert.equal(partial.stopReason, "files");
});

test("service /providers/discover: auth, preflight, env + file inventory, only working keys returned", async (t) => {
  const { server: providerServer, base } = await makeProviderServer();
  const dir = mkdtempSync(join(tmpdir(), "trust5-discovery-svc-"));
  const dataDir = join(dir, "data");
  const token = "discovery-test-token";
  const env = {
    OPENAI_API_KEY: "sk-proj-envOpenAITestKey1234567890abcdef",
    GROQ_API_KEY: "gsk_envGroqTestKey1234567890abcdefghij",
    GOOGLE_API_KEY: "AIzaEnvGoogleTestKey1234567890abcdefghijk",
    PATH: "/usr/bin",
  };
  const app = createService({
    dataDir,
    token,
    providerEnv: env,
    discoveryEndpoints: {
      openai: { url: `${base}/openai` },
      groq: { url: `${base}/groq` },
      google: { url: `${base}/limit` },
    },
  });
  const info = await app.listen(0);
  t.after(async () => {
    await app.close();
    providerServer.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(`${info.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : null };
  };

  // Auth and preflight.
  const unauth = await call("POST", "/providers/discover", { includeEnv: true }, { authorization: "Bearer wrong" });
  assert.equal(unauth.status, 401);
  const pre = await call("OPTIONS", "/providers/discover", undefined, { origin: "chrome-extension://abcdefghijklmnop", authorization: "" });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "chrome-extension://abcdefghijklmnop");
  assert.match(pre.headers.get("access-control-allow-headers") || "", /authorization/);

  // Env discovery: 1 working, 1 rejected, 1 rate limited.
  const res = await call("POST", "/providers/discover", { includeEnv: true, delayMs: 0 });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.scanned, 3);
  assert.deepEqual(res.body.summary, { total: 3, working: 1, rateLimited: 1, rejected: 1, error: 0, skipped: 0 });
  assert.equal(res.body.inventory.length, 3);
  assert.equal(res.body.inventory[0].status, "working");
  assert.equal(res.body.inventory[0].provider, "openai");
  assert.equal(res.body.inventory[0].auth, "Bearer");
  assert.deepEqual(res.body.inventory[0].models, ["m1", "m2"]);
  assert.ok(res.body.inventory[0].latencyMs >= 0);
  assert.equal(res.body.inventory[0].credential, "sk-p…cdef");
  assert.deepEqual(res.body.inventory[0].sources, ["env:OPENAI_API_KEY"]);
  assert.equal(res.body.inventory[1].status, "rate_limited");
  assert.equal(res.body.inventory[2].status, "rejected");
  assert.equal(res.body.working.length, 1);
  assert.equal(res.body.working[0].value, env.OPENAI_API_KEY);
  assert.equal(res.body.working[0].providerTested, "openai");
  // No non-working full key and no raw working key in the inventory.
  const withoutWorking = JSON.stringify({ ...res.body, working: [] });
  for (const value of Object.values(env)) {
    if (value.length >= 16) assert.ok(!withoutWorking.includes(value), `secret leaked in response: ${value.slice(0, 6)}…`);
  }
  assert.ok(!JSON.stringify(res.body.inventory).includes(env.OPENAI_API_KEY));

  // File source: a text file the user listed.
  const file = join(dir, "notes.txt");
  const fileKey = "sk-proj-fileOnlyTestKey1234567890abcdefgh";
  writeFileSync(file, `OPENAI_API_KEY=${fileKey}\n`);
  const fileRes = await call("POST", "/providers/discover", { includeEnv: false, paths: [file], delayMs: 0 });
  assert.equal(fileRes.status, 200);
  assert.equal(fileRes.body.filesRead, 1);
  assert.equal(fileRes.body.summary.working, 1);
  assert.equal(fileRes.body.working[0].value, fileKey);
  assert.ok(fileRes.body.inventory[0].sources.includes(file));
  assert.equal(fileRes.body.inventory[0].credential, "sk-p…efgh");

  // Folder source via the scanner.
  const folder = join(dir, "configs");
  rmSync(folder, { recursive: true, force: true });
  writeFileSync(join(dir, "one.env"), `OPENAI_API_KEY=${fileKey}\n`);
  const folderRes = await call("POST", "/providers/discover", { includeEnv: false, paths: [dir], delayMs: 0 });
  assert.equal(folderRes.status, 200);
  assert.ok(folderRes.body.filesRead >= 1);
  assert.equal(folderRes.body.summary.working, 1);

  // A missing or short folder is a warning, not a failed run: env keys still
  // come back and no env secret appears in the warning text.
  const missingPath = await call("POST", "/providers/discover", { includeEnv: true, paths: [join(dir, "not-here")], delayMs: 0 });
  assert.equal(missingPath.status, 200);
  assert.equal(missingPath.body.summary.working, 1);
  assert.equal(missingPath.body.warnings.length, 1);
  assert.match(missingPath.body.warnings[0], /not found/i);
  assert.ok(!missingPath.text.includes(env.GROQ_API_KEY));
  assert.ok(!missingPath.text.includes(env.GOOGLE_API_KEY));
  const badStructure = await call("POST", "/providers/discover", { paths: "relative/path" });
  assert.equal(badStructure.status, 400);
  assert.ok(!badStructure.text.includes(env.OPENAI_API_KEY));

  // Empty sources are fine.
  const empty = await call("POST", "/providers/discover", { includeEnv: false, paths: [] });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.scanned, 0);
  assert.deepEqual(empty.body.inventory, []);
  assert.deepEqual(empty.body.working, []);
});

test("service /providers/discover scanPc finds keys on the PC roots and keeps folders working", async (t) => {
  const { server: providerServer, base } = await makeProviderServer();
  const dir = mkdtempSync(join(tmpdir(), "trust5-discovery-pc-svc-"));
  const pcDir = join(dir, "drive");
  mkdirSync(join(pcDir, "Users", "sam"), { recursive: true });
  const key = "sk-proj-pcServiceKey1234567890abcdefgh";
  writeFileSync(join(pcDir, "Users", "sam", "notes.txt"), `OPENAI_API_KEY=${key}\n`);
  const app = createService({
    dataDir: join(dir, "data"),
    token: "t",
    providerEnv: {},
    scannerEndpoints: { openai: { url: `${base}/openai` } },
    scannerDeps: { discoveryDeps: { pcRoots: [pcDir], maxPcFiles: 500, maxPcMs: 5000 } },
  });
  const info = await app.listen(0);
  t.after(async () => {
    await app.close();
    providerServer.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (body) => {
    const res = await fetch(`${info.url}/providers/discover`, {
      method: "POST",
      headers: { authorization: "Bearer t", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  const pc = await call({ includeEnv: false, scanPc: true, delayMs: 0 });
  assert.equal(pc.status, 200);
  assert.equal(pc.body.scanPc, true);
  assert.equal(pc.body.pcRoots[0].path, pcDir);
  assert.ok(pc.body.filesRead >= 1);
  assert.equal(pc.body.summary.working, 1);
  assert.equal(pc.body.working[0].value, key);
  assert.ok(pc.body.inventory[0].sources.some((src) => src.endsWith("notes.txt")));
  assert.equal(pc.body.inventory[0].credential, "sk-p…efgh");
  assert.ok(!JSON.stringify(pc.body.inventory).includes(key));

  // A bad folder path is a warning and does not stop the PC scan.
  const mixed = await call({ includeEnv: false, scanPc: true, paths: [join(dir, "does-not-exist")], delayMs: 0 });
  assert.equal(mixed.status, 200);
  assert.equal(mixed.body.summary.working, 1);
  assert.equal(mixed.body.warnings.length, 1);
  assert.match(mixed.body.warnings[0], /not found/i);
});

test("service /providers/discover with empty env returns zero rows", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-discovery-empty-"));
  const app = createService({ dataDir: join(dir, "data"), token: "t", providerEnv: {} });
  const info = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const res = await fetch(`${info.url}/providers/discover`, {
    method: "POST",
    headers: { authorization: "Bearer t", "content-type": "application/json" },
    body: JSON.stringify({ includeEnv: true }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.scanned, 0);
  assert.equal(body.envCount, 0);
  assert.equal(body.summary.total, 0);
  const health = await (await fetch(`${info.url}/health`)).json();
  assert.equal(health.providerDiscovery, true);
});
