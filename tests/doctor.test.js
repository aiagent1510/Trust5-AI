// Doctor / self-check CLI tests. Temp fixtures use only safe test folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../tools/doctor.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOCTOR = path.join(ROOT, "tools", "doctor.mjs");

const FIXTURE_REQUIRED = [
  "manifest.json",
  "package.json",
  "src/background/service-worker.js",
  "src/sidepanel/sidepanel.html",
  "src/options/options.html",
  "src/content/content-script.js",
  "tools/trust5-companion/src/server.js",
  "tools/trust5-companion/src/desktopExecutor.js",
];

function write(root, rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function makeFixture({ version = "1.0.0", pkgVersion = version, logs = true, companionScript = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trust5-doctor-"));
  const manifest = {
    manifest_version: 3,
    name: "Trust5 test fixture",
    version,
    background: { service_worker: "src/background/service-worker.js", type: "module" },
    side_panel: { default_path: "src/sidepanel/sidepanel.html" },
    options_page: "src/options/options.html",
    icons: { 16: "icons/icon16.png" },
    action: { default_icon: { 16: "icons/icon16.png" } },
    content_scripts: [{ matches: ["<all_urls>"], js: ["src/content/content-script.js"] }],
  };
  write(root, "manifest.json", JSON.stringify(manifest, null, 2));
  write(root, "package.json", JSON.stringify({ name: "trust5-doctor-fixture", version: pkgVersion, ...(companionScript ? { scripts: { companion: "node companion.js" } } : {}) }, null, 2));
  write(root, "package-lock.json", JSON.stringify({ name: "trust5-doctor-fixture", version: pkgVersion, lockfileVersion: 3 }, null, 2));
  write(root, "icons/icon16.png", "png");
  write(root, "src/background/service-worker.js", "// fixture\n");
  write(root, "src/sidepanel/sidepanel.html", "<!doctype html><title>fixture</title>\n");
  write(root, "src/options/options.html", "<!doctype html><title>fixture</title>\n");
  write(root, "src/content/content-script.js", "// fixture\n");
  write(root, "tools/trust5-companion/src/server.js", "// fixture\n");
  write(root, "tools/trust5-companion/src/desktopExecutor.js", "// fixture\n");
  write(root, "docs/SCANNER.md", "# fixture\n");
  write(root, "docs/DUAL_MODE.md", "# fixture\n");
  write(root, "service/server.mjs", "// fixture\n");
  write(root, "service/scanner.mjs", "// fixture\n");
  write(root, "agent/trust5-scan.mjs", "// fixture\n");
  write(root, "agent/trust5-keycheck.mjs", "// fixture\n");
  if (logs) fs.mkdirSync(path.join(root, "logs"), { recursive: true });
  return root;
}

function fixtureOptions(root, extra = {}) {
  return {
    root,
    requiredFiles: FIXTURE_REQUIRED,
    syntaxFiles: [],
    runNodeCheck: () => ({ ok: true, error: "" }),
    skipNetwork: true,
    ...extra,
  };
}

function check(result, id) {
  return result.checks.find((c) => c.id === id);
}

test("doctor CLI passes on the real repository and prints valid JSON", () => {
  const out = execFileSync(process.execPath, [DOCTOR, "--json", "--no-network"], { cwd: ROOT, encoding: "utf8" });
  const result = JSON.parse(out);
  assert.equal(result.ok, true, JSON.stringify(result.checks.filter((c) => c.status === "fail")));
  assert.ok(result.checks.some((c) => c.id === "manifest" && c.status === "ok"));
  assert.ok(result.checks.some((c) => c.id === "syntax" && c.status === "ok"));
  assert.match(result.summary, /0 failed/);
});

test("runDoctor on the real repository has no failed checks", async () => {
  const result = await runDoctor({ root: ROOT, skipNetwork: true });
  assert.equal(result.ok, true, JSON.stringify(result.checks.filter((c) => c.status === "fail")));
  assert.equal(check(result, "files").status, "ok");
  assert.equal(check(result, "versions").status, "ok");
});

test("missing required files are reported as a failure", async () => {
  const root = makeFixture();
  fs.rmSync(path.join(root, "src/options/options.html"));
  try {
    const result = await runDoctor(fixtureOptions(root));
    assert.equal(result.ok, false);
    const files = check(result, "files");
    assert.equal(files.status, "fail");
    assert.match(files.detail, /src\/options\/options\.html/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a manifest path that does not exist fails the manifest check", async () => {
  const root = makeFixture();
  fs.rmSync(path.join(root, "icons/icon16.png"));
  try {
    const result = await runDoctor(fixtureOptions(root));
    assert.equal(result.ok, false);
    const manifest = check(result, "manifest");
    assert.equal(manifest.status, "fail");
    assert.match(manifest.detail, /icons\/icon16\.png/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("version mismatch is a warning, not a failure", async () => {
  const root = makeFixture({ version: "1.0.0", pkgVersion: "1.2.0" });
  try {
    const result = await runDoctor(fixtureOptions(root));
    const versions = check(result, "versions");
    assert.equal(versions.status, "warn");
    assert.match(versions.detail, /1\.0\.0/);
    assert.match(versions.detail, /1\.2\.0/);
    assert.equal(check(result, "files").status, "ok");
    assert.equal(result.ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("logs folder: warning without --fix, created with --fix", async () => {
  const root = makeFixture({ logs: false });
  try {
    const before = await runDoctor(fixtureOptions(root));
    assert.equal(check(before, "logs").status, "warn");
    assert.equal(fs.existsSync(path.join(root, "logs")), false);

    const fixed = await runDoctor(fixtureOptions(root, { fix: true }));
    assert.equal(check(fixed, "logs").status, "fixed");
    assert.equal(fs.existsSync(path.join(root, "logs")), true);
    assert.equal(fixed.fixed, 1);
    assert.equal(fixed.ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("stale trust5-*.tmp files in logs are removed only with --fix", async () => {
  const root = makeFixture();
  const oldTmp = path.join(root, "logs", "trust5-old.tmp");
  const freshTmp = path.join(root, "logs", "trust5-fresh.tmp");
  const oldLog = path.join(root, "logs", "keep.log");
  fs.writeFileSync(oldTmp, "old");
  fs.writeFileSync(freshTmp, "fresh");
  fs.writeFileSync(oldLog, "keep");
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldTmp, old, old);
  fs.utimesSync(oldLog, old, old);
  try {
    const before = await runDoctor(fixtureOptions(root));
    const stale = check(before, "stale-temp");
    assert.equal(stale.status, "warn");
    assert.match(stale.detail, /trust5-old\.tmp/);
    assert.equal(fs.existsSync(oldTmp), true, "check-only run must not delete");

    const fixed = await runDoctor(fixtureOptions(root, { fix: true }));
    assert.equal(check(fixed, "stale-temp").status, "fixed");
    assert.equal(fs.existsSync(oldTmp), false, "stale temp file removed");
    assert.equal(fs.existsSync(freshTmp), true, "fresh temp file kept");
    assert.equal(fs.existsSync(oldLog), true, "normal logs are never touched");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("local service health reports OK when /health answers, warning when closed", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, version: "9.9.9", scanner: true, providerDiscovery: true }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const okResult = await runDoctor({ root: ROOT, serviceUrl: url, skipNetwork: false, runNodeCheck: () => ({ ok: true, error: "" }) });
    const service = check(okResult, "service");
    assert.equal(service.status, "ok");
    assert.match(service.detail, /9\.9\.9/);
    assert.match(service.detail, /scanner on/);
    assert.match(service.detail, /provider discovery on/);
  } finally {
    await new Promise((r) => server.close(r));
  }

  // The closed port now refuses connections: health is a warning only.
  const closed = await runDoctor({ root: ROOT, serviceUrl: url, skipNetwork: false, runNodeCheck: () => ({ ok: true, error: "" }) });
  const service = check(closed, "service");
  assert.equal(service.status, "warn");
  assert.match(service.detail, /not running/);
  assert.equal(closed.ok, true, "a stopped optional service must not fail the doctor");
});
