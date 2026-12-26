// Benchmark maths: the fixed 20-task list, run matching, the four measures
// (success, steps, seconds, tokens) and the baseline comparison. Pure Node.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  compareBenchmark,
  formatReport,
  matchRuns,
  median,
  runSeconds,
  runVerdict,
  summarizeBenchmark,
} from "../src/common/bench-metrics.js";

const TASKS = JSON.parse(readFileSync(new URL("../bench/tasks.json", import.meta.url), "utf8")).tasks;

function runFor(task, over = {}) {
  return {
    id: `run_${task.id.replace(/-/g, "_")}`,
    task: task.prompt,
    status: "done",
    step: 4,
    createdAt: 1_800_000_000_000,
    finishedAt: 1_800_000_000_000 + 12_000,
    budget: { steps: 4, ms: 12_000, tokens: 500, costUsd: 0 },
    outcome: { success: true, check: "ok", thumbs: null },
    ...over,
  };
}

test("bench tasks: 20 fixed tasks with the four asked-for kinds", () => {
  assert.equal(TASKS.length, 20);
  assert.equal(new Set(TASKS.map((x) => x.id)).size, 20);
  for (const task of TASKS) {
    assert.ok(task.id && task.name && task.prompt && task.startUrl, `${task.id} is complete`);
    assert.ok(task.doneWhen, `${task.id} has a check`);
    assert.match(task.startUrl, /^https:\/\//);
  }
  const kinds = new Set(TASKS.map((x) => x.kind));
  for (const kind of ["fill a form", "compare prices", "book a slot", "find a key"]) assert.ok(kinds.has(kind), kind);
});

test("runVerdict: thumb wins over the agent check; undecided is null", () => {
  assert.equal(runVerdict({ outcome: { success: true, thumbs: null } }), true);
  assert.equal(runVerdict({ outcome: { success: true, thumbs: "down" } }), false);
  assert.equal(runVerdict({ outcome: { success: false, thumbs: "up" } }), true);
  assert.equal(runVerdict({ outcome: { success: null, thumbs: null } }), null);
  assert.equal(runVerdict({}), null);
  assert.equal(runVerdict(null), null);
});

test("runSeconds and steps and tokens read the helper run record", () => {
  const base = { createdAt: 1000, finishedAt: 13_400, step: 3, budget: { ms: 99_999, tokens: 1200 } };
  assert.equal(runSeconds(base), 12.4);
  // An unfinished run falls back to the saved budget time (0 end).
  assert.equal(runSeconds({ ...base, finishedAt: 0 }), 100);
  assert.equal(runSeconds({ createdAt: 0, finishedAt: 0, budget: { ms: 0 } }), 0);
  assert.equal(median([1, 5, 3, 9]), 4);
  assert.equal(median([7, 1, 3]), 3);
});

test("matchRuns pairs tasks by exact prompt and keeps the newest run", () => {
  const task = TASKS[0];
  const older = runFor(task, { id: "run_old", createdAt: 1000, finishedAt: 2000, outcome: { success: false } });
  const newer = runFor(task, { id: "run_new", createdAt: 5000, finishedAt: 6000, outcome: { success: true } });
  const other = runFor(TASKS[1], { id: "run_other" });
  const stray = { id: "run_stray", task: "Something else entirely", createdAt: 1 };
  const { matched, unmatched } = matchRuns(TASKS, [older, newer, other, stray]);
  assert.equal(matched.get(task.id).id, "run_new");
  assert.equal(matched.get(TASKS[1].id).id, "run_other");
  assert.equal(unmatched.length, 1);
  assert.equal(unmatched[0].id, "run_stray");
  // Accepts the fetch wrapper shape too.
  assert.equal(matchRuns(TASKS, { runs: [newer] }).matched.get(task.id).id, "run_new");
});

test("summarizeBenchmark: missing runs count as failures and coverage is reported", () => {
  const runs = [runFor(TASKS[0], { step: 2, finishedAt: 1_800_000_000_000 + 5000, budget: { ms: 5000, tokens: 300 }, outcome: { success: true, thumbs: null } })];
  const summary = summarizeBenchmark(TASKS, runs);
  assert.equal(summary.total, 20);
  assert.equal(summary.measured, 1);
  assert.equal(summary.coverage, 0.05);
  assert.equal(summary.successRate, 0.05, "1 of 20");
  assert.equal(summary.decidedSuccessRate, 1, "1 of 1 decided");
  assert.equal(summary.steps.mean, 2);
  assert.equal(summary.steps.median, 2);
  assert.equal(summary.seconds.mean, 5);
  assert.equal(summary.tokens.total, 300);
  assert.equal(summary.missing.length, 19);
  assert.equal(summary.perTask[0].success, true);
  assert.equal(summary.perTask[1].status, "missing");
  assert.equal(summary.perTask[1].success, null);
});

test("summarizeBenchmark: a thumb down overrides the agent's success", () => {
  const runs = [
    runFor(TASKS[0], { outcome: { success: true, thumbs: "down" } }),
    runFor(TASKS[1], { outcome: { success: false, thumbs: "up" } }),
  ];
  const summary = summarizeBenchmark(TASKS, runs);
  assert.equal(summary.measured, 2);
  assert.equal(summary.successRate, 0.05, "only the thumb-up task counts as a success");
  assert.deepEqual(summary.thumbs, { up: 1, down: 1 });
  assert.equal(summary.perTask[0].success, false);
  assert.equal(summary.perTask[1].success, true);
});

test("compareBenchmark reports points and percent changes without guessing", () => {
  const base = { successRate: 0.5, steps: { median: 10 }, seconds: { median: 40 }, tokens: { total: 1000 } };
  const current = { successRate: 0.6, steps: { median: 8 }, seconds: { median: 30 }, tokens: { total: 800 } };
  const cmp = compareBenchmark({ summary: base }, current);
  assert.deepEqual(cmp, {
    successPts: 10,
    stepsPct: -20,
    secondsPct: -25,
    tokensPct: -20,
    baselineSuccessRate: 0.5,
    currentSuccessRate: 0.6,
  });
  assert.equal(compareBenchmark(null, current), null);
  // A zero baseline cannot give a percentage, so it says n/a (null), never a fake number.
  const zero = compareBenchmark({ summary: { successRate: 0, steps: { median: 0 }, seconds: { median: 0 }, tokens: { total: 0 } } }, current);
  assert.equal(zero.stepsPct, null);
  assert.equal(zero.secondsPct, null);
});

test("formatReport prints the numbers and the baseline delta", () => {
  const summary = summarizeBenchmark(TASKS, [runFor(TASKS[0], { outcome: { success: true, thumbs: "up" } })]);
  const text = formatReport(summary, { successPts: 5, stepsPct: -10, secondsPct: null, tokensPct: 0 });
  assert.match(text, /1\/20 tasks measured/);
  assert.match(text, /Success: 5%/);
  assert.match(text, /thumbs up 1, down 0/);
  assert.match(text, /Against baseline: success \+5 points, steps -10%, seconds n\/a, tokens 0%/);
  assert.match(text, /No run yet:/);
});

test("CLI report reads a runs file and saves a baseline", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-bench-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runsFile = join(dir, "runs.json");
  const baseFile = join(dir, "baseline.json");
  writeFileSync(runsFile, JSON.stringify({ runs: [runFor(TASKS[0])] }));
  const cli = new URL("../tools/bench.mjs", import.meta.url).pathname;
  const first = execFileSync(process.execPath, [cli, "report", "--runs", runsFile, "--save-baseline", baseFile], { encoding: "utf8" });
  assert.match(first, /1\/20 tasks measured/);
  assert.match(first, /Baseline saved/);
  const second = execFileSync(process.execPath, [cli, "report", "--runs", runsFile, "--baseline", baseFile, "--json"], { encoding: "utf8" });
  const parsed = JSON.parse(second);
  assert.equal(parsed.summary.measured, 1);
  assert.equal(parsed.comparison.successPts, 0);
});
