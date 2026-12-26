#!/usr/bin/env node
// Trust5 self-check: runs the local checks and writes one log file.
// This script only checks the working tree. It does not edit code or call
// any model. Schedule it with cron or Windows Task Scheduler if you want
// regular check reports.

import { spawnSync } from "node:child_process";
import { mkdirSync, appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const logDir = join(root, "logs");
mkdirSync(logDir, { recursive: true });
const logFile = join(logDir, "self-check.log");

function run(label, command, args, cwd) {
  const started = Date.now();
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32",
    timeout: 240000,
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const ok = result.status === 0;
  const tail = `${result.stdout || ""}\n${result.stderr || ""}`
    .trim()
    .split("\n")
    .slice(-6)
    .join("\n");
  return { label, ok, seconds, tail };
}

function line(text) {
  const stamp = new Date().toISOString();
  const out = `[${stamp}] ${text}`;
  console.log(out);
  appendFileSync(logFile, out + "\n");
}

const checks = [
  ["main unit tests", "npm", ["test"], root],
  [
    "Free-LLM Router tests",
    "node",
    [
      "--test",
      "test/filters.test.js",
      "test/router.test.js",
      "test/features.test.js",
      "test/completion.test.js",
      "test/limits.test.js",
    ],
    join(root, "tools", "free-llm-router"),
  ],
  [
    "Companion tests",
    "node",
    [
      "--test",
      "src/server.test.cjs",
      "src/server.network.test.cjs",
      "src/server.integration.test.cjs",
      "src/store.test.cjs",
      "src/networkScanner.test.cjs",
      "src/updateManager.test.cjs",
    ],
    join(root, "tools", "trust5-companion"),
  ],
];

line("self-check start");
let failed = 0;
for (const [label, command, args, cwd] of checks) {
  const r = run(label, command, args, cwd);
  line(`${r.ok ? "PASS" : "FAIL"} ${label} (${r.seconds}s)`);
  if (!r.ok) {
    failed += 1;
    line(`--- ${label} output tail ---\n${r.tail}\n--- end ---`);
  }
}
line(failed === 0 ? "self-check done: all checks passed" : `self-check done: ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
