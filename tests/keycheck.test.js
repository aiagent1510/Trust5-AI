// Key checker tests — local HTTP server only, no external network.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

import {
  KEY_ENDPOINTS,
  classifyKeyStatus,
  buildProbeRequest,
  testKeyCandidate,
  testCandidates,
  summarizeTested,
  buildLiveScan,
  vaultKeyRows,
  writeVaultBackup,
} from "../agent/trust5-keycheck.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, "agent", "trust5-keycheck.mjs");

async function withServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

test("classifyKeyStatus maps HTTP codes to verdicts", () => {
  assert.equal(classifyKeyStatus(200), "working");
  assert.equal(classifyKeyStatus(204), "working");
  assert.equal(classifyKeyStatus(429), "rate_limited");
  assert.equal(classifyKeyStatus(401), "rejected");
  assert.equal(classifyKeyStatus(403), "rejected");
  assert.equal(classifyKeyStatus(500), "error");
  assert.equal(classifyKeyStatus(404), "error");
  assert.equal(classifyKeyStatus(0), "error");
});

test("KEY_ENDPOINTS has the main providers and buildProbeRequest puts the key in the right place", () => {
  for (const id of ["openai", "anthropic", "openrouter", "groq", "google", "huggingface", "github-models", "mistral"]) {
    assert.ok(KEY_ENDPOINTS[id] && KEY_ENDPOINTS[id].url, `missing endpoint ${id}`);
  }
  const openai = buildProbeRequest({ value: "sk-test-abcdef" }, "openai", KEY_ENDPOINTS.openai);
  assert.equal(openai.url, "https://api.openai.com/v1/models");
  assert.equal(openai.headers.Authorization, "Bearer sk-test-abcdef");
  assert.equal(openai.headers.Accept, "application/json");
  assert.ok(!JSON.stringify(openai.url).includes("sk-test-abcdef"));

  const anthropic = buildProbeRequest({ value: "sk-ant-test" }, "anthropic", KEY_ENDPOINTS.anthropic);
  assert.equal(anthropic.headers["x-api-key"], "sk-ant-test");
  assert.equal(anthropic.headers["anthropic-version"], "2023-06-01");
  assert.ok(!anthropic.headers.Authorization, "Anthropic key must not go in Authorization");

  const google = buildProbeRequest({ value: "AIzaTest+Key" }, "google", KEY_ENDPOINTS.google);
  assert.ok(google.url.includes("?key=AIzaTest%2BKey"));
  assert.ok(!google.headers.Authorization && !google.headers["x-api-key"]);
  assert.equal(google.headers.Accept, "application/json");

  const queryAnd = buildProbeRequest({ value: "k" }, "custom", { url: "https://example.test/models?x=1", header: "query" });
  assert.equal(queryAnd.url, "https://example.test/models?x=1&key=k");
});

test("testKeyCandidate: working, rejected, rate limited, network error", async () => {
  const seenAuth = [];
  const server = await withServer((req, res) => {
    seenAuth.push(req.headers.authorization || "");
    if (req.url === "/ok") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "m1" }, { id: "m2" }] }));
      return;
    }
    if (req.url === "/no") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "bad key" }));
      return;
    }
    if (req.url === "/slow") {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "rate limited" }));
      return;
    }
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "boom" }));
  });
  try {
    const secret = "sk-secret-abcdefghijklmnop123456";
    const endpoints = {
      openai: { url: `${server.base}/ok`, header: "bearer", method: "GET" },
      groq: { url: `${server.base}/no`, header: "bearer", method: "GET" },
      mistral: { url: `${server.base}/slow`, header: "bearer", method: "GET" },
      cohere: { url: `${server.base}/err`, header: "bearer", method: "GET" },
      xai: { url: "http://127.0.0.1:1/nope", header: "bearer", method: "GET" },
    };
    const ok = await testKeyCandidate({ value: secret, providers: ["openai"], sources: ["/a.txt"] }, { endpoints });
    assert.equal(ok.status, "working");
    assert.equal(ok.live, true);
    assert.equal(ok.httpStatus, 200);
    assert.equal(ok.providerTested, "openai");
    assert.match(ok.detail, /200 OK/i);
    assert.match(ok.detail, /2 models/);
    assert.ok(!ok.detail.includes(secret), "detail must not contain the key");
    assert.equal(ok.sources[0], "/a.txt");
    assert.ok(seenAuth.includes(`Bearer ${secret}`));

    const no = await testKeyCandidate({ value: secret, providers: ["groq"] }, { endpoints });
    assert.equal(no.status, "rejected");
    assert.equal(no.live, false);
    assert.equal(no.httpStatus, 401);
    assert.ok(!no.detail.includes(secret));

    const limited = await testKeyCandidate({ value: secret, providers: ["mistral"] }, { endpoints });
    assert.equal(limited.status, "rate_limited");
    assert.equal(limited.live, false);
    assert.equal(limited.httpStatus, 429);

    const err = await testKeyCandidate({ value: secret, providers: ["cohere"] }, { endpoints });
    assert.equal(err.status, "error");
    assert.equal(err.live, false);
    assert.equal(err.httpStatus, 500);

    const down = await testKeyCandidate({ value: secret, providers: ["xai"] }, { endpoints, timeoutMs: 3000 });
    assert.equal(down.status, "error");
    assert.equal(down.httpStatus, 0);
    assert.ok(!down.detail.includes(secret), "network error detail must redact the key");
  } finally {
    await server.close();
  }
});

test("testKeyCandidate tries the next declared provider after 401 and falls back to openai", async () => {
  const server = await withServer((req, res) => {
    if (req.url === "/ok") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "m" }] }));
    } else {
      res.writeHead(401, { "content-type": "application/json" });
      res.end("{}");
    }
  });
  try {
    const endpoints = {
      groq: { url: `${server.base}/no`, header: "bearer", method: "GET" },
      openai: { url: `${server.base}/ok`, header: "bearer", method: "GET" },
    };
    const second = await testKeyCandidate({ value: "sk-abcdefghijklmnopqrstuvwx", providers: ["groq", "openai"] }, { endpoints });
    assert.equal(second.status, "working");
    assert.equal(second.providerTested, "openai");

    const generic = await testKeyCandidate({ value: "sk-generic-abcdefghijklmnop", providers: [] }, { endpoints });
    assert.equal(generic.status, "working");
    assert.equal(generic.providerTested, "openai", "an unknown shape falls back to the openai probe");

    const skipped = await testKeyCandidate({ value: "abc", providers: ["unknown-provider"] }, { fallbackProvider: null });
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.live, false);
    assert.equal(skipped.providerTested, null);
  } finally {
    await server.close();
  }
});

test("testCandidates runs in order, reports progress and waits between items", async () => {
  const server = await withServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  try {
    const endpoints = { openai: { url: `${server.base}/ok`, header: "bearer", method: "GET" } };
    const waits = [];
    const progress = [];
    const out = await testCandidates(
      [{ value: "sk-first-abcdefghijklmnop" }, { value: "sk-second-abcdefghijklmno" }, { value: "sk-third-abcdefghijklmnop" }],
      {
        endpoints,
        delayMs: 25,
        sleep: async (ms) => { waits.push(ms); },
        onProgress: (r, n, total) => progress.push([r.status, n, total]),
      },
    );
    assert.equal(out.length, 3);
    assert.deepEqual(waits, [25, 25], "one wait between items, none after the last");
    assert.deepEqual(progress, [["working", 1, 3], ["working", 2, 3], ["working", 3, 3]]);
  } finally {
    await server.close();
  }
});

test("summarizeTested, buildLiveScan and vaultKeyRows", () => {
  const tested = [
    { value: "k1", status: "working", httpStatus: 200, providerTested: "openai", sources: ["/a.txt"], providers: ["openai"] },
    { value: "k2", status: "rate_limited", httpStatus: 429, providerTested: "groq", sources: [] },
    { value: "k3", status: "rejected", httpStatus: 401, providerTested: "mistral" },
    { value: "k4", status: "error", httpStatus: 0, providerTested: "xai" },
    { value: "k5", status: "skipped", httpStatus: 0, providerTested: null },
  ];
  assert.deepEqual(summarizeTested(tested), { total: 5, working: 1, rateLimited: 1, rejected: 1, error: 1, skipped: 1 });
  const scan = { tool: "trust5-scan", version: 1, roots: ["/"], filesRead: 3, candidates: tested };
  const live = buildLiveScan(scan, tested, { now: new Date("2026-01-02T03:04:05Z") });
  assert.equal(live.testedAt, "2026-01-02T03:04:05.000Z");
  assert.equal(live.candidates.length, 1);
  assert.equal(live.candidates[0].value, "k1");
  assert.equal(live.summary.working, 1);
  assert.equal(scan.candidates.length, 5, "input scan must not be mutated");

  const rows = vaultKeyRows(tested, { now: () => 1234, randomUUID: () => "id-1" });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    id: "id-1",
    value: "k1",
    providerId: "openai",
    sources: ["/a.txt"],
    addedAt: 1234,
    lastTest: { catId: "openai", result: { ok: true, status: 200, models: [] } },
  });
});

test("writeVaultBackup creates, merges without duplicates, and rejects a garbage file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-vault-"));
  try {
    const vaultPath = join(dir, "vault.json");
    const tested = [
      { value: "sk-live-one-abcdefghijklmnop", status: "working", httpStatus: 200, providerTested: "openai", sources: ["/a.txt"] },
      { value: "sk-dead-one-abcdefghijklmnop", status: "rejected", httpStatus: 401, providerTested: "openai", sources: ["/b.txt"] },
    ];
    const first = await writeVaultBackup(vaultPath, tested);
    assert.equal(first.added, 1);
    assert.equal(first.total, 1);
    let saved = JSON.parse(readFileSync(vaultPath, "utf8"));
    assert.equal(saved.tool, "trust5-vault");
    assert.equal(saved.version, 1);
    assert.equal(saved.keys.length, 1);
    assert.equal(saved.keys[0].value, "sk-live-one-abcdefghijklmnop");
    assert.equal(saved.keys[0].lastTest.result.ok, true);

    const second = await writeVaultBackup(vaultPath, [
      ...tested,
      { value: "gsk_live_two_abcdefghijklmnopqrstuv", status: "working", httpStatus: 200, providerTested: "groq", sources: ["/c.txt"] },
    ]);
    assert.equal(second.added, 1, "duplicate skipped, new key added");
    assert.equal(second.total, 2);
    saved = JSON.parse(readFileSync(vaultPath, "utf8"));
    assert.equal(saved.keys.length, 2);
    assert.equal(saved.keys[1].providerId, "groq");

    const plainArray = join(dir, "plain.json");
    writeFileSync(plainArray, JSON.stringify([{ id: "old", value: "sk-live-one-abcdefghijklmnop", providerId: "openai" }]));
    const merged = await writeVaultBackup(plainArray, tested);
    assert.equal(merged.added, 0, "existing plain-array row with the same value is kept once");
    assert.equal(merged.total, 1);
    assert.equal(JSON.parse(readFileSync(plainArray, "utf8")).keys[0].value, "sk-live-one-abcdefghijklmnop");

    const garbage = join(dir, "garbage.json");
    writeFileSync(garbage, "not json");
    await assert.rejects(() => writeVaultBackup(garbage, tested), /not a Trust5 vault backup/);
    writeFileSync(garbage, JSON.stringify({ hello: "world" }));
    await assert.rejects(() => writeVaultBackup(garbage, tested), /not a Trust5 vault backup/);
    // The written vault file is readable and has owner-only permissions where supported.
    const mode = statSync(vaultPath).mode & 0o777;
    assert.ok([0o600, 0o644].includes(mode), `unexpected vault mode ${mode.toString(8)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI tests a scan file, writes live keys and a vault, and never prints a full key", async () => {
  const good = "sk-cli-working-1234567890abcdef";
  const bad = "sk-cli-dead-1234567890abcdefghij";
  const routing = await withServer((req, res) => {
    const auth = req.headers.authorization || "";
    if (auth === `Bearer ${good}`) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "m" }] }));
    } else {
      res.writeHead(401, { "content-type": "application/json" });
      res.end("{}");
    }
  });
  const dir = mkdtempSync(join(tmpdir(), "trust5-keycheck-cli-"));
  try {
    const scanPath = join(dir, "scan.json");
    const endpointsPath = join(dir, "endpoints.json");
    const livePath = join(dir, "live.json");
    const vaultPath = join(dir, "vault.json");
    writeFileSync(
      scanPath,
      JSON.stringify({
        tool: "trust5-scan",
        version: 1,
        roots: ["/fixture"],
        filesRead: 2,
        candidates: [
          { value: good, providers: ["openai"], varNames: ["OPENAI_API_KEY"], hits: 1, sources: ["/fixture/a.txt"] },
          { value: bad, providers: ["openai"], varNames: [], hits: 1, sources: ["/fixture/b.txt"] },
        ],
      }),
    );
    writeFileSync(
      endpointsPath,
      JSON.stringify({ openai: { url: `${routing.base}/cli-route`, header: "bearer", method: "GET" } }),
    );
    const { stdout } = await execFileP(
      "node",
      [CLI, scanPath, "--out", livePath, "--vault", vaultPath, "--endpoints", endpointsPath, "--delay", "0"],
      { encoding: "utf8" },
    );
    assert.match(stdout, /1 working/);
    assert.match(stdout, /1 rejected/);
    assert.ok(stdout.includes("sk-cl…cdef"), "masked key is shown");
    assert.ok(!stdout.includes(good), "full working key must not be printed");
    assert.ok(!stdout.includes(bad), "full rejected key must not be printed");
    const live = JSON.parse(readFileSync(livePath, "utf8"));
    assert.equal(live.candidates.length, 1);
    assert.equal(live.candidates[0].value, good);
    assert.equal(live.candidates[0].status, "working");
    assert.equal(live.summary.rejected, 1);
    const vault = JSON.parse(readFileSync(vaultPath, "utf8"));
    assert.equal(vault.keys.length, 1);
    assert.equal(vault.keys[0].value, good);
    let failed = false;
    try {
      execFileSync("node", [CLI, "--bad-flag"], { stdio: "pipe" });
    } catch (e) {
      failed = e.status === 1;
    }
    assert.ok(failed, "bad arguments must exit with code 1");
  } finally {
    await routing.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
