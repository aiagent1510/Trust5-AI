import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { openVault } from "../../vault/src/vault.mjs";
import { vaultPaths } from "../../vault/src/paths.mjs";
import { startScannerServer } from "../src/server.js";
import { FAKE_OPENAI, FAKE_ANTHROPIC } from "./helpers.mjs";

async function post(base, path, body) {
  const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  return { status: res.status, body: await res.json() };
}

test("HTTP scanner API: consent, scan, masked providers, status, reset", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tf-server-data-"));
  const root = mkdtempSync(join(tmpdir(), "tf-server-root-"));
  writeFileSync(join(root, ".env"), `OPENAI_API_KEY=${FAKE_OPENAI}\nANTHROPIC_API_KEY=${FAKE_ANTHROPIC}\n`);
  const started = await startScannerServer({ port: 0, dataDir });
  try {
    const health = await (await fetch(`${started.url}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.service, "trustfive-scanner");

    const denied = await post(started.url, "/scan", { roots: [root] });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, "consent_required");

    const consent = await post(started.url, "/consent", { roots: [{ root, granted: true }] });
    assert.equal(consent.status, 200);
    const state = await (await fetch(`${started.url}/consent`)).json();
    const entry = state.roots.find((r) => r.root === root);
    assert.ok(entry);
    assert.equal(entry.granted, true);
    assert.equal(state.maxFileBytes, 2 * 1024 * 1024);
    assert.ok(state.fileTypes.includes(".env"));

    const scan = await post(started.url, "/scan", { roots: [root], validate: false });
    assert.equal(scan.status, 200);
    assert.equal(scan.body.ok, true);
    assert.equal(scan.body.scanned, 2);
    assert.ok(!JSON.stringify(scan.body).includes(FAKE_OPENAI));
    assert.ok(scan.body.warnings.includes("kunji_unavailable"));

    const providers = await (await fetch(`${started.url}/providers`)).json();
    assert.equal(providers.ok, true);
    assert.equal(providers.providers.length, 2);
    assert.ok(providers.providers.every((p) => !("apiKey" in p) && !("value" in p)));

    const status = await (await fetch(`${started.url}/status`)).json();
    assert.equal(status.ok, true);
    assert.equal(status.vault.exists, true);
    assert.equal(status.vault.providers, 2);

    const vault = openVault({ dataDir });
    assert.equal(vault.getProviders().find((p) => p.provider === "openai").apiKey, FAKE_OPENAI);
    vault.close();

    const badHost = await new Promise((resolvePromise) => {
      import("node:http").then(({ request }) => {
        const req = request({ host: "127.0.0.1", port: started.port, path: "/health", headers: { host: "evil.example" } }, (res) => {
          res.resume();
          res.on("end", () => resolvePromise(res.statusCode));
        });
        req.end();
      });
    });
    assert.equal(badHost, 403);

    const reset = await post(started.url, "/reset-vault", { keepKey: true });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.ok, true);
  } finally {
    await started.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("sidecar entry prints READY <port> on stdout and exits when stdin closes", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tf-ready-data-"));
  try {
    const child = spawn(process.execPath, [resolve("packages/scanner/src/index.js"), "--port", "0", "--data-dir", dataDir], {
      cwd: resolve("."),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += d; });
    const ready = await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error(`READY timeout. stderr=${stderr}`)), 8000);
      child.stdout.on("data", (d) => {
        stdout += d;
        const m = /^READY (\d+)\n/.exec(stdout);
        if (m) {
          clearTimeout(timer);
          resolvePromise(Number(m[1]));
        }
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        if (!/^READY \d+/.test(stdout)) reject(new Error(`scanner exited code=${code} stderr=${stderr}`));
      });
    });
    const health = await (await fetch(`http://127.0.0.1:${ready}/health`)).json();
    assert.equal(health.ok, true);
    const exited = new Promise((resolvePromise) => child.on("exit", (code) => resolvePromise(code)));
    child.stdin.end();
    const code = await exited;
    assert.equal(code, 0);
    assert.equal(vaultPaths({ dataDir }).dataDir, dataDir);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
