#!/usr/bin/env node
// Trust5 doctor — fast checks of this install, with safe optional repairs.
//
//   node tools/doctor.mjs                 # checks only
//   node tools/doctor.mjs --fix           # also creates logs/ and removes stale temp files in logs/
//   node tools/doctor.mjs --json          # machine-readable result
//   node tools/doctor.mjs --no-network    # skip the local service health probe
//   node tools/doctor.mjs --root PATH --service-url URL
//
// The doctor never edits source code, never deletes user data and never prints
// environment values. It checks the working tree, the extension manifest,
// version numbers, JavaScript syntax, the logs folder and (optionally) the
// local Trust5 service health endpoint.

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const REQUIRED_FILES = [
  "manifest.json",
  "package.json",
  "src/background/service-worker.js",
  "src/background/agent.js",
  "src/background/providers.js",
  "src/options/options.js",
  "src/options/options.html",
  "src/sidepanel/sidepanel.js",
  "src/content/content-script.js",
  "service/server.mjs",
  "service/scanner.mjs",
  "agent/trust5-scan.mjs",
  "agent/trust5-keycheck.mjs",
  "tools/trust5-companion/src/server.js",
  "docs/SCANNER.md",
  "docs/DUAL_MODE.md",
];

export const SYNTAX_FILES = [
  "src/background/service-worker.js",
  "src/background/agent.js",
  "src/background/providers.js",
  "src/background/features.js",
  "src/options/options.js",
  "src/sidepanel/sidepanel.js",
  "src/content/content-script.js",
  "service/server.mjs",
  "service/scanner.mjs",
  "service/provider-discovery.mjs",
  "agent/trust5-scan.mjs",
  "agent/trust5-keycheck.mjs",
  "tools/trust5-companion/src/server.js",
  "tools/doctor.mjs",
];

const STALE_TMP_RE = /^trust5-.*\.tmp$/;
const STALE_AGE_MS = 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 1500;

function exists(root, rel) {
  try {
    return fs.statSync(path.join(root, rel)).isFile();
  } catch {
    return false;
  }
}

function readJsonFile(root, rel) {
  const raw = fs.readFileSync(path.join(root, rel), "utf8");
  return JSON.parse(raw);
}

// Every file path the manifest points at, so a broken package is caught before
// Chrome refuses to load it.
export function manifestPaths(manifest) {
  const out = [];
  const add = (value) => {
    if (typeof value === "string" && value.trim() && !out.includes(value)) out.push(value);
  };
  const addMap = (obj) => {
    if (obj && typeof obj === "object") for (const v of Object.values(obj)) add(v);
  };
  addMap(manifest.icons);
  if (manifest.action && typeof manifest.action === "object") {
    addMap(manifest.action.default_icon);
    add(manifest.action.default_popup);
  }
  if (manifest.background && typeof manifest.background === "object") add(manifest.background.service_worker);
  if (manifest.side_panel && typeof manifest.side_panel === "object") add(manifest.side_panel.default_path);
  add(manifest.options_page);
  if (manifest.options_ui && typeof manifest.options_ui === "object") add(manifest.options_ui.page);
  for (const cs of Array.isArray(manifest.content_scripts) ? manifest.content_scripts : []) {
    for (const js of Array.isArray(cs?.js) ? cs.js : []) add(js);
    for (const css of Array.isArray(cs?.css) ? cs.css : []) add(css);
  }
  return out;
}

function defaultRunNodeCheck(file) {
  const res = spawnSync(process.execPath, ["--check", file], { encoding: "utf8", timeout: 30000 });
  if (res.status === 0) return { ok: true, error: "" };
  const text = String(res.stderr || res.stdout || res.error?.message || "syntax check failed").trim();
  return { ok: false, error: text.split("\n").slice(0, 3).join(" ").slice(0, 300) };
}

export async function runDoctor(options = {}) {
  const root = path.resolve(options.root || process.cwd());
  const fix = !!options.fix;
  const skipNetwork = !!options.skipNetwork;
  const serviceUrl = String(options.serviceUrl || "http://127.0.0.1:47800").replace(/\/+$/, "");
  const nodeVersion = String(options.nodeVersion || process.version);
  const requiredFiles = Array.isArray(options.requiredFiles) ? options.requiredFiles : REQUIRED_FILES;
  const syntaxFiles = Array.isArray(options.syntaxFiles) ? options.syntaxFiles : SYNTAX_FILES;
  const runNodeCheck = typeof options.runNodeCheck === "function" ? options.runNodeCheck : defaultRunNodeCheck;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = typeof options.now === "number" ? options.now : Date.now();

  const checks = [];
  const add = (id, title, status, detail) => {
    checks.push({ id, title, status, detail });
    return status;
  };

  // 1. Node version
  {
    const m = /^v?(\d+)/.exec(nodeVersion);
    const major = m ? Number(m[1]) : 0;
    if (major >= 18) add("node", "Node.js version", "ok", `Node ${nodeVersion} (18 or newer)`);
    else add("node", "Node.js version", "fail", `Node ${nodeVersion} is too old. Install Node 18 or newer.`);
  }

  // 2. Required files
  {
    const missing = requiredFiles.filter((rel) => !exists(root, rel));
    if (!missing.length) add("files", "Required project files", "ok", `${requiredFiles.length} files present`);
    else add("files", "Required project files", "fail", `Missing: ${missing.join(", ")}`);
  }

  // 3. Manifest and all paths it points at
  let manifest = null;
  try {
    manifest = readJsonFile(root, "manifest.json");
    const problems = [];
    if (manifest.manifest_version !== 3) problems.push(`manifest_version is ${JSON.stringify(manifest.manifest_version)}, expected 3`);
    if (!manifest.background || typeof manifest.background.service_worker !== "string") problems.push("background.service_worker is missing");
    if (!manifest.side_panel || typeof manifest.side_panel.default_path !== "string") problems.push("side_panel.default_path is missing");
    const files = manifestPaths(manifest);
    const missing = files.filter((rel) => !exists(root, rel));
    if (missing.length) problems.push(`missing paths: ${missing.join(", ")}`);
    if (!problems.length) add("manifest", "Extension manifest", "ok", `Manifest V3; ${files.length} referenced paths exist`);
    else add("manifest", "Extension manifest", "fail", problems.join("; "));
  } catch (e) {
    add("manifest", "Extension manifest", "fail", `Could not read manifest.json: ${e.message}`);
  }

  // 4. Version match
  try {
    const pkg = readJsonFile(root, "package.json");
    let lockVersion = null;
    try {
      lockVersion = readJsonFile(root, "package-lock.json").version || null;
    } catch {
      lockVersion = null;
    }
    const versions = {
      "manifest.json": manifest && manifest.version,
      "package.json": pkg.version,
      "package-lock.json": lockVersion,
    };
    const values = Object.values(versions).filter(Boolean);
    if (!values.length || values.some((v) => !v)) {
      add("versions", "Version numbers match", "warn", `Version missing in one file: ${JSON.stringify(versions)}`);
    } else if (new Set(values).size === 1) {
      add("versions", "Version numbers match", "ok", `All files at v${values[0]}`);
    } else {
      add("versions", "Version numbers match", "warn", `Versions differ: ${JSON.stringify(versions)}`);
    }
  } catch (e) {
    add("versions", "Version numbers match", "warn", `Could not read versions: ${e.message}`);
  }

  // 5. JavaScript syntax
  {
    const failures = [];
    let checked = 0;
    for (const rel of syntaxFiles) {
      const file = path.join(root, rel);
      if (!fs.existsSync(file)) {
        failures.push(`${rel} (missing)`);
        continue;
      }
      checked++;
      const res = runNodeCheck(file, rel);
      if (!res || !res.ok) failures.push(`${rel}${res && res.error ? ` (${res.error})` : ""}`);
    }
    if (!failures.length) add("syntax", "JavaScript syntax", "ok", `${checked} files pass node --check`);
    else add("syntax", "JavaScript syntax", "fail", `Syntax problems: ${failures.slice(0, 4).join(" | ")}${failures.length > 4 ? ` (+${failures.length - 4} more)` : ""}`);
  }

  // 6. Logs folder
  const logsDir = path.join(root, "logs");
  let logsUsable = false;
  {
    let stat = null;
    try {
      stat = fs.statSync(logsDir);
    } catch {
      stat = null;
    }
    if (stat && stat.isDirectory()) {
      try {
        fs.accessSync(logsDir, fs.constants.W_OK);
        logsUsable = true;
        add("logs", "Logs folder", "ok", "logs/ exists and is writable");
      } catch {
        add("logs", "Logs folder", "warn", "logs/ exists but is not writable");
      }
    } else if (fix) {
      try {
        fs.mkdirSync(logsDir, { recursive: true });
        logsUsable = true;
        add("logs", "Logs folder", "fixed", "Created logs/");
      } catch (e) {
        add("logs", "Logs folder", "fail", `Could not create logs/: ${e.message}`);
      }
    } else {
      add("logs", "Logs folder", "warn", "logs/ is missing — run with --fix to create it");
    }
  }

  // 7. Stale temp files in logs/ (only logs/, never anything else)
  {
    if (!logsUsable) {
      add("stale-temp", "Stale temp files in logs/", "ok", "Nothing to check (logs/ not available)");
    } else {
      let names = [];
      try {
        names = fs.readdirSync(logsDir);
      } catch {
        names = [];
      }
      const stale = [];
      for (const name of names) {
        if (!STALE_TMP_RE.test(name)) continue;
        try {
          const st = fs.statSync(path.join(logsDir, name));
          if (st.isFile() && now - st.mtimeMs > STALE_AGE_MS) stale.push(name);
        } catch {
          /* skip */
        }
      }
      if (!stale.length) {
        add("stale-temp", "Stale temp files in logs/", "ok", "No stale trust5-*.tmp files");
      } else if (fix) {
        let removed = 0;
        for (const name of stale) {
          try {
            fs.rmSync(path.join(logsDir, name), { force: true });
            removed++;
          } catch {
            /* keep going */
          }
        }
        add("stale-temp", "Stale temp files in logs/", removed ? "fixed" : "warn", `Removed ${removed} stale temp file(s) from logs/`);
      } else {
        add("stale-temp", "Stale temp files in logs/", "warn", `${stale.length} stale temp file(s) in logs/: ${stale.slice(0, 5).join(", ")} — run with --fix to remove them`);
      }
    }
  }

  // 8. Local service health (optional; a stopped service is only a warning)
  if (!skipNetwork) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        try { controller.abort(); } catch { /* ignore */ }
      }, CHECK_TIMEOUT_MS);
      let res;
      try {
        res = await fetchImpl(`${serviceUrl}/health`, { signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      let body = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      if (res.ok && body && body.ok === true) {
        const bits = [`service v${body.version || "?"}`];
        if (body.scanner) bits.push("scanner on");
        if (body.providerDiscovery) bits.push("provider discovery on");
        add("service", "Local service health", "ok", `${serviceUrl}/health OK (${bits.join(", ")})`);
      } else {
        add("service", "Local service health", "warn", `${serviceUrl}/health did not return OK (HTTP ${res.status}). Start it with npm run service`);
      }
    } catch {
      add("service", "Local service health", "warn", `Local service not running at ${serviceUrl} — start with npm run service (optional)`);
    }
  }

  // 9. Companion files and script
  {
    const missing = ["tools/trust5-companion/src/server.js", "tools/trust5-companion/src/desktopExecutor.js"].filter((rel) => !exists(root, rel));
    let hasScript = false;
    try {
      const pkg = readJsonFile(root, "package.json");
      hasScript = !!(pkg.scripts && pkg.scripts.companion);
    } catch {
      hasScript = false;
    }
    if (missing.length) add("companion", "Windows Companion files", "fail", `Missing: ${missing.join(", ")}`);
    else if (!hasScript) add("companion", "Windows Companion files", "warn", "Companion files exist but package.json has no companion script");
    else add("companion", "Windows Companion files", "ok", "Companion server and desktop executor present; npm run companion configured");
  }

  const count = (status) => checks.filter((c) => c.status === status).length;
  const passed = count("ok") + count("fixed");
  const warnings = count("warn");
  const failed = count("fail");
  const fixed = count("fixed");
  return {
    ok: failed === 0,
    fixed,
    checks,
    summary: `${passed} passed, ${warnings} warnings, ${failed} failed, ${fixed} fixed`,
    generatedAt: new Date(now).toISOString(),
  };
}

function parseArgs(argv) {
  const out = { fix: false, json: false, skipNetwork: false, root: "", serviceUrl: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fix") out.fix = true;
    else if (a === "--json") out.json = true;
    else if (a === "--no-network") out.skipNetwork = true;
    else if (a === "--root") out.root = argv[++i] || "";
    else if (a === "--service-url") out.serviceUrl = argv[++i] || "";
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const HELP = `Trust5 doctor

Usage: node tools/doctor.mjs [options]

  --fix               Create logs/ if missing and remove stale trust5-*.tmp files in logs/
  --json              Print the full result as JSON
  --no-network        Skip the local service health probe
  --root PATH         Project folder to check (default: current folder)
  --service-url URL   Local service URL (default: http://127.0.0.1:47800)

Exit code is 1 when any check fails; warnings do not fail the run.`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  const result = await runDoctor({
    root: args.root || process.cwd(),
    fix: args.fix,
    skipNetwork: args.skipNetwork,
    serviceUrl: args.serviceUrl || "http://127.0.0.1:47800",
  });
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const c of result.checks) {
      const tag = c.status === "fail" ? "[FAIL]" : c.status === "ok" ? "[ok]" : c.status === "fixed" ? "[fixed]" : "[warn]";
      console.log(`${tag} ${c.title}: ${c.detail}`);
    }
    console.log(`\n${result.summary}`);
    const next = [];
    if (result.checks.some((c) => c.status === "fail" && c.id === "files")) next.push("restore the missing files from git or the release ZIP");
    if (result.checks.some((c) => c.status === "fail" && c.id === "syntax")) next.push("fix the syntax error, then run npm test");
    if (result.checks.some((c) => c.status === "warn" && (c.id === "logs" || c.id === "stale-temp"))) next.push("run: node tools/doctor.mjs --fix");
    if (result.checks.some((c) => c.status === "warn" && c.id === "service")) next.push("optional: start the local service with npm run service");
    if (result.checks.some((c) => c.status === "warn" && c.id === "versions")) next.push("set the same version in manifest.json, package.json and package-lock.json");
    if (next.length) console.log("Next steps: " + next.join("; ") + ".");
  }
  process.exitCode = result.ok ? 0 : 1;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  main().catch((e) => {
    console.error(`doctor failed: ${e && e.message ? e.message : e}`);
    process.exit(1);
  });
}
