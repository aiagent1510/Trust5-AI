// Benchmark maths: score a fixed task list against the helper's run records.
// Pure module, no chrome.* or fs, so node --test covers it and tools/bench.mjs
// uses the same code. A run record comes from service/run-store.mjs:
//   { id, task, step, createdAt, updatedAt, finishedAt, outcome, budget }
//
// Rules:
//   - A task is matched to a run by exact trimmed task text (the prompt).
//   - The newest run per task counts.
//   - Success comes from the user's thumb when given, else the agent's
//     outcome.success. A missing or undecided run counts as not successful.
//   - Success rate is over the whole task list (missing = fail), and the
//     coverage count says how many tasks actually have a run.

export const BENCH_TASKS_COUNT = 20;

function mean(nums) {
  if (!nums.length) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

export function median(nums) {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function runVerdict(run) {
  const o = (run && run.outcome) || {};
  if (o.thumbs === "up") return true;
  if (o.thumbs === "down") return false;
  if (typeof o.success === "boolean") return o.success;
  return null;
}

export function runSeconds(run) {
  const start = Number(run && run.createdAt) || 0;
  const end = Number(run && run.finishedAt) || 0;
  const ms = end > start ? end - start : Number(run && run.budget && run.budget.ms) || 0;
  return Math.round(ms / 100) / 10; // one decimal place
}

export function runTokens(run) {
  return Math.max(0, Math.round(Number(run && run.budget && run.budget.tokens) || 0));
}

export function runSteps(run) {
  return Math.max(0, Number(run && run.step) || 0);
}

// Newest run per task, matched on the exact prompt text.
export function matchRuns(tasks, runs) {
  const list = Array.isArray(runs)
    ? runs
    : runs && Array.isArray(runs.runs)
      ? runs.runs
      : [];
  const byPrompt = new Map();
  for (const run of list) {
    if (!run || typeof run.task !== "string") continue;
    const key = run.task.trim();
    const prev = byPrompt.get(key);
    if (!prev || (Number(run.createdAt) || 0) >= (Number(prev.createdAt) || 0)) byPrompt.set(key, run);
  }
  const matched = new Map();
  const prompts = new Set();
  for (const task of tasks) {
    const key = String(task.prompt || "").trim();
    prompts.add(key);
    const run = byPrompt.get(key);
    if (run) matched.set(task.id, run);
  }
  // Older runs of a benchmark task are superseded, not stray.
  const unmatched = list.filter((r) => !prompts.has(String((r && r.task) || "").trim()));
  return { matched, unmatched };
}

function stats(values) {
  return { mean: Math.round(mean(values) * 10) / 10, median: Math.round(median(values) * 10) / 10, total: Math.round(values.reduce((a, b) => a + b, 0)) };
}

export function summarizeBenchmark(tasks, runs) {
  const allTasks = Array.isArray(tasks) ? tasks : [];
  const { matched, unmatched } = matchRuns(allTasks, runs);
  const perTask = allTasks.map((task) => {
    const run = matched.get(task.id) || null;
    const verdict = run ? runVerdict(run) : null;
    return {
      id: task.id,
      kind: task.kind || "",
      name: task.name || task.id,
      runId: run ? run.id : null,
      status: run ? run.status : "missing",
      success: verdict,
      steps: run ? runSteps(run) : null,
      seconds: run ? runSeconds(run) : null,
      tokens: run ? runTokens(run) : null,
    };
  });
  const measured = perTask.filter((t) => t.runId);
  const successes = measured.filter((t) => t.success === true).length;
  const decided = measured.filter((t) => t.success === true || t.success === false).length;
  const thumbs = { up: 0, down: 0 };
  for (const run of matched.values()) {
    const o = (run && run.outcome) || {};
    if (o.thumbs === "up") thumbs.up += 1;
    else if (o.thumbs === "down") thumbs.down += 1;
  }
  const steps = measured.map((t) => t.steps);
  const seconds = measured.map((t) => t.seconds);
  const tokens = measured.map((t) => t.tokens);
  return {
    total: allTasks.length,
    measured: measured.length,
    coverage: allTasks.length ? Math.round((measured.length / allTasks.length) * 1000) / 1000 : 0,
    successRate: allTasks.length ? Math.round((successes / allTasks.length) * 1000) / 1000 : 0,
    decidedSuccessRate: decided ? Math.round((successes / decided) * 1000) / 1000 : 0,
    steps: stats(steps),
    seconds: stats(seconds),
    tokens: stats(tokens),
    thumbs,
    perTask,
    missing: perTask.filter((t) => !t.runId).map((t) => t.id),
    unmatchedRuns: unmatched.length,
  };
}

function pctChange(base, next) {
  if (!Number.isFinite(base) || !Number.isFinite(next) || base === 0) return next === base ? 0 : null;
  return Math.round(((next - base) / base) * 1000) / 10;
}

// Compare a fresh result with a saved baseline snapshot (from summarizeBenchmark).
export function compareBenchmark(baseline, current) {
  if (!baseline || typeof baseline !== "object") return null;
  const b = baseline.summary || baseline;
  if (!current || typeof current !== "object") return null;
  const basePoints = Math.round((Number(b.successRate) || 0) * 1000) / 10;
  const curPoints = Math.round((Number(current.successRate) || 0) * 1000) / 10;
  const baseSec = Number(b.seconds && b.seconds.median) || 0;
  const curSec = Number(current.seconds && current.seconds.median) || 0;
  const baseSteps = Number(b.steps && b.steps.median) || 0;
  const curSteps = Number(current.steps && current.steps.median) || 0;
  const baseTok = Number(b.tokens && b.tokens.total) || 0;
  const curTok = Number(current.tokens && current.tokens.total) || 0;
  return {
    successPts: Math.round((curPoints - basePoints) * 10) / 10,
    stepsPct: pctChange(baseSteps, curSteps),
    secondsPct: pctChange(baseSec, curSec),
    tokensPct: pctChange(baseTok, curTok),
    baselineSuccessRate: basePoints / 100,
    currentSuccessRate: curPoints / 100,
  };
}

function fmtDeltaPct(v) {
  if (v == null) return "n/a";
  return `${v > 0 ? "+" : ""}${v}%`;
}

function pad(v, n) {
  const s = String(v == null ? "-" : v);
  return s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length);
}

// Plain-text report for the terminal. No claims: it prints only measured numbers.
export function formatReport(summary, comparison = null) {
  const s = summary;
  const lines = [];
  lines.push(`Trust5 benchmark: ${s.measured}/${s.total} tasks measured (${Math.round(s.coverage * 100)}%)`);
  lines.push(
    `Success: ${Math.round(s.successRate * 1000) / 10}% of all ${s.total} tasks` +
      (s.measured ? ` (${Math.round(s.decidedSuccessRate * 1000) / 10}% of decided runs; thumbs up ${s.thumbs.up}, down ${s.thumbs.down})` : ""),
  );
  lines.push(
    `Steps: mean ${s.steps.mean}, median ${s.steps.median} | Seconds: mean ${s.seconds.mean}, median ${s.seconds.median} | Tokens: mean ${s.tokens.mean}, median ${s.tokens.median}, total ${s.tokens.total}`,
  );
  lines.push("");
  lines.push(`${pad("task", 26)} ${pad("kind", 16)} ${pad("ok", 5)} ${pad("steps", 6)} ${pad("sec", 7)} ${pad("tokens", 7)} status`);
  for (const t of s.perTask) {
    const ok = t.success === true ? "yes" : t.success === false ? "no" : "-";
    lines.push(`${pad(t.id, 26)} ${pad(t.kind, 16)} ${pad(ok, 5)} ${pad(t.steps, 6)} ${pad(t.seconds, 7)} ${pad(t.tokens, 7)} ${t.status}`);
  }
  if (s.missing.length) lines.push(`\nNo run yet: ${s.missing.join(", ")}`);
  if (s.unmatchedRuns) lines.push(`Runs that do not match a benchmark prompt: ${s.unmatchedRuns}`);
  if (comparison) {
    lines.push("");
    lines.push(
      `Against baseline: success ${comparison.successPts > 0 ? "+" : ""}${comparison.successPts} points, ` +
        `steps ${fmtDeltaPct(comparison.stepsPct)}, seconds ${fmtDeltaPct(comparison.secondsPct)}, tokens ${fmtDeltaPct(comparison.tokensPct)}`,
    );
  }
  return lines.join("\n");
}
