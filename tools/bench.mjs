#!/usr/bin/env node
// Trust5 benchmark: score the fixed 20 tasks in bench/tasks.json against the
// helper's run records (service/run-store.mjs) and compare with a baseline.
//
//   node tools/bench.mjs fetch [--out bench/runs.json] [--helper http://127.0.0.1:47800]
//   node tools/bench.mjs report --runs bench/runs.json [--baseline bench/baseline.json]
//   node tools/bench.mjs report --runs bench/runs.json --save-baseline bench/baseline.json
//
// The fixed list is never edited between runs. Some real sites block bots or
// ask for login: a blocked task is a failure, not a reason to drop the task.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compareBenchmark,
  formatReport,
  summarizeBenchmark,
} from "../src/common/bench-metrics.js";
import { defaultDataDir } from "../service/data-dir.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TASKS_FILE = join(ROOT, "bench", "tasks.json");

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        out[key] = next;
        i += 1;
      } else out[key] = true;
    } else out._.push(a);
  }
  return out;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function loadTasks() {
  const data = readJson(TASKS_FILE);
  if (!data || !Array.isArray(data.tasks) || !data.tasks.length) throw new Error("bench/tasks.json has no tasks");
  return data.tasks;
}

// The local helper keeps its bearer token in the same folder as the vault.
function defaultTokenFile() {
  return join(defaultDataDir(), "token.txt");
}

async function fetchRuns(args) {
  const base = String(args.helper || process.env.TRUST5_HELPER_URL || "http://127.0.0.1:47800").replace(/\/$/, "");
  let token = process.env.TRUST5_TOKEN || "";
  const tokenFile = String(args["token-file"] || defaultTokenFile());
  if (!token && existsSync(tokenFile)) token = readFileSync(tokenFile, "utf8").trim();
  if (!token) throw new Error(`No helper token. Pass --token-file, or set TRUST5_TOKEN. Tried ${tokenFile}`);
  const res = await fetch(`${base}/runs`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!res.ok) throw new Error(`The helper answered HTTP ${res.status}. Is Trust5 running on this PC?`);
  const body = await res.json();
  const runs = Array.isArray(body.runs) ? body.runs : [];
  const outFile = args.out ? resolve(String(args.out)) : "";
  if (outFile) {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify({ fetchedAt: Date.now(), runs }, null, 2));
    console.log(`Saved ${runs.length} run records to ${outFile}`);
  } else console.log(JSON.stringify({ runs }, null, 2));
}

function report(args) {
  const tasks = loadTasks();
  let runs;
  if (args.runs && args.runs !== true) runs = readJson(resolve(String(args.runs)));
  else {
    const fallback = join(ROOT, "bench", "runs.json");
    if (!existsSync(fallback)) throw new Error("Pass --runs <file.json> (make one with: node tools/bench.mjs fetch --out bench/runs.json)");
    runs = readJson(fallback);
  }
  const summary = summarizeBenchmark(tasks, runs);
  let comparison = null;
  if (args.baseline && args.baseline !== true && existsSync(resolve(String(args.baseline)))) {
    comparison = compareBenchmark(readJson(resolve(String(args.baseline))), summary);
  }
  if (args.json) {
    console.log(JSON.stringify({ summary, comparison }, null, 2));
  } else {
    console.log(formatReport(summary, comparison));
  }
  if (args["save-baseline"] && args["save-baseline"] !== true) {
    const file = resolve(String(args["save-baseline"]));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ savedAt: Date.now(), version: readJson(join(ROOT, "manifest.json")).version || "", summary }, null, 2),
    );
    console.log(`\nBaseline saved to ${file}`);
  } else if (args["save-baseline"] === true) {
    console.log("\nPass a file name: --save-baseline bench/baseline.json");
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || "report";
  if (cmd === "fetch") return fetchRuns(args);
  if (cmd === "report") return report(args);
  if (cmd === "tasks") {
    for (const t of loadTasks()) console.log(`${t.id}\t${t.startUrl}\t${t.prompt}`);
    return;
  }
  console.log("Usage: node tools/bench.mjs fetch [--out file] | report --runs file [--baseline file] [--save-baseline file] | tasks");
  process.exitCode = 2;
}

main().catch((e) => {
  console.error(String((e && e.message) || e));
  process.exitCode = 1;
});
