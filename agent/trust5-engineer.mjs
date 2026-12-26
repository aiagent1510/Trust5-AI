#!/usr/bin/env node
// Trust5 Engineer — the backend AI agent that builds Trust5 itself.
//
// The frontend (the extension) is the face; this is the hands. It runs
// model-INDEPENDENT: Ollama or LM Studio on localhost, any free
// OpenAI-compatible gateway (Pollinations needs no key at all), or any
// provider with free quota — whatever is alive right now wins.
//
//   node trust5-engineer.mjs "add a dark-mode toggle to options" \
//        --repo /path/to/trust5 --base-url http://localhost:11434/v1
//
// Provider resolution (first hit wins):
//   1. --base-url / --api-key / --model flags
//   2. env: TRUST5_BASE_URL, TRUST5_API_KEY, TRUST5_MODEL
//      (also honours OPENAI_BASE_URL / OPENAI_API_KEY)
//   3. config file: ~/.trust5/engineer.json { baseUrl, apiKey, model }
//   4. Ollama at http://localhost:11434/v1, auto-picking its first
//      installed model
//
// Safety rails (the "never overwrite a working install" rule):
//   - file tools refuse to touch anything outside --repo
//   - commands are restricted to an allowlist of build tools
//   - git push is refused unless --allow-push, and even then only to
//     engineer/* branches — never main
//   - if the repo is clean at start, every change lands on an engineer/*
//     branch; if tests fail at the end, --auto-rollback restores the
//     original tree. Nothing reaches the working install untested.
//
// v0.1 is a supervised engineer: you hand it a task, it reads, writes,
// runs, tests, and reports. The 24/7 self-improving swarm is later work —
// this is the honest first floor of it, already useful today.

import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname, basename, isAbsolute, relative } from "node:path";
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import process from "node:process";

// ── exported pure pieces (tested in tests/engineer.test.js) ─────────────

export const ALLOWED_COMMANDS = new Set([
  "node", "npm", "npx", "git", "ls", "cat", "head", "tail", "rg", "grep",
  "find", "python3", "python", "pytest", "pip", "echo", "mkdir", "mv", "cp",
  "touch", "diff", "wc", "sort", "uniq", "sed", "awk", "which", "env",
]);

/** Is a shell command allowed? Splits the first word; also refuses
 *  shell metacharacters so nothing chains a forbidden binary in. */
export function isAllowedCommand(cmdLine) {
  const s = String(cmdLine || "").trim();
  if (!s) return false;
  if (/[;&|`$><]/.test(s)) return false; // no chaining/redirect tricks
  const first = s.split(/\s+/)[0];
  return ALLOWED_COMMANDS.has(first);
}

/** A path stays inside root? (resolve + relative-prefix check). */
export function isWithinRoot(rootPath, targetPath) {
  const root = resolve(rootPath);
  const target = resolve(rootPath, targetPath);
  const rel = relative(root, target);
  return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Read the flags + env + pre-parsed ~/.trust5/engineer.json into a
 *  provider descriptor. `fileConfig` is passed in so this stays pure and
 *  testable. Resolution: flags > TRUST5_* env > OPENAI_* env > file >
 *  Ollama default. */
export function resolveProvider(flags = {}, env = process.env, fileConfig = {}) {
  const baseUrl =
    flags.baseUrl || env.TRUST5_BASE_URL || env.OPENAI_BASE_URL || fileConfig.baseUrl || "";
  const apiKey =
    flags.apiKey || env.TRUST5_API_KEY || env.OPENAI_API_KEY || fileConfig.apiKey || "";
  const model = flags.model || env.TRUST5_MODEL || fileConfig.model || "";
  if (baseUrl) return { baseUrl: baseUrl.replace(/\/+$/, ""), apiKey, model, source: "config" };
  return { baseUrl: "http://localhost:11434/v1", apiKey, model, source: "ollama-default" };
}

/** Parse one engineer reply: the first balanced JSON object, tolerant of
 *  ``` fences and stray prose. Same contract as Scout's parser. */
export function parseEngineerReply(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const start = s.indexOf("{");
  if (start === -1) return null;
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (!depth) { end = i; break; } }
  }
  if (end === -1) return null;
  let obj;
  try { obj = JSON.parse(s.slice(start, end + 1)); } catch { return null; }
  if (!obj || typeof obj.action !== "string") return null;
  switch (obj.action) {
    case "final":
      return { action: "final", summary: String(obj.summary ?? "") };
    case "read_file":
    case "write_file":
      if (typeof obj.path !== "string") return null;
      return { action: obj.action, path: obj.path, content: typeof obj.content === "string" ? obj.content : "" };
    case "list_files":
      if (typeof obj.path !== "string") return null;
      return { action: "list_files", path: obj.path };
    case "run_command":
      if (typeof obj.command !== "string") return null;
      return { action: "run_command", command: obj.command };
    default:
      return null;
  }
}

export const ENGINEER_SYSTEM = `You are Trust5 Engineer, the backend coding agent that builds and maintains the Trust5 browser extension.
You work alone in a repository, driven by ONE task at a time. You are precise, minimal and test-first.

Every reply must be EXACTLY ONE JSON object and nothing else:
  {"action":"list_files","path":"src"}
  {"action":"read_file","path":"src/options/options.js"}
  {"action":"write_file","path":"src/...","content":"FULL new file content"}
  {"action":"run_command","command":"npm test"}
  {"action":"final","summary":"what you did and why it is correct"}

Rules:
- Explore before writing: list/read the files you will touch first.
- write_file replaces the WHOLE file: include complete content, never a diff.
- After any write, run the tests (node --test) before finishing.
- Keep changes minimal; never refactor unrelated code.
- When the task is done and tests pass, reply with final.
- If you cannot proceed safely, final with what blocked you.`;

// ── the CLI itself ───────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const flags = {};
  let task = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--repo") flags.repo = args[++i];
    else if (a === "--base-url") flags.baseUrl = args[++i];
    else if (a === "--api-key") flags.apiKey = args[++i];
    else if (a === "--model") flags.model = args[++i];
    else if (a === "--max-turns") flags.maxTurns = Number(args[++i]) || 12;
    else if (a === "--allow-push") flags.allowPush = true;
    else if (a === "--auto-rollback") flags.autoRollback = true;
    else if (a === "--dry-run") flags.dryRun = true;
    else if (a && !a.startsWith("--")) task = a;
  }
  if (!task) {
    console.log('Usage: node trust5-engineer.mjs "task description" [--repo DIR] [--base-url URL] [--api-key K] [--model M] [--max-turns N] [--auto-rollback] [--allow-push] [--dry-run]');
    process.exit(1);
  }
  const root = resolve(flags.repo || process.cwd());
  if (!existsSync(root)) { console.error(`--repo ${root} does not exist`); process.exit(1); }

  const provider = await resolveProviderLive(flags);
  if (!provider.model) {
    // Ollama default: pick the first installed model ourselves.
    const picked = await pickOllamaModel(provider.baseUrl);
    if (!picked) {
      console.error(`No model. Start Ollama (ollama serve, ollama pull llama3.1) or pass --base-url/--model.`);
      process.exit(1);
    }
    provider.model = picked;
  }
  console.log(`Trust5 Engineer — repo ${root}`);
  console.log(`Provider: ${provider.baseUrl}  model: ${provider.model}${provider.source ? `  (${provider.source})` : ""}`);

  // Branch isolation: engineer changes never touch the working tree blindly.
  const startedClean = await gitStatusClean(root);
  const branch = `engineer/${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
  if (startedClean === false) {
    console.log("Note: repo has uncommitted changes — skipping branch creation (working on the tree as-is).");
  } else if (startedClean === true && !flags.dryRun) {
    await run("git", ["checkout", "-q", "-b", branch], root);
    console.log(`Working on isolated branch ${branch} (main untouched until tests pass).`);
  }

  const messages = [{ role: "user", content: `Task: ${task}\nRepository root: ${root}\nExplore first, then make the minimal change, then run node --test and finish with final.` }];
  let wrote = 0;
  let lastText = "";
  const maxTurns = flags.maxTurns || 12;
  for (let turn = 1; turn <= maxTurns; turn++) {
    process.stdout.write(`\n[turn ${turn}/${maxTurns}] thinking… `);
    const reply = await callChat(provider, ENGINEER_SYSTEM, messages);
    lastText = reply;
    messages.push({ role: "assistant", content: reply });
    const step = parseEngineerReply(reply);
    if (!step) {
      console.log("(unparseable reply — treating as final)");
      break;
    }
    if (step.action === "final") {
      console.log("\nEngineer: " + (step.summary || lastText).slice(0, 2000));
      break;
    }
    const result = await act(step, root, flags, (n) => { wrote += n; });
    messages.push({ role: "user", content: `TOOL RESULT:\n${result}\n\nContinue with the next JSON object, or final.` });
  }

  // The gate: writes without green tests are worth nothing.
  if (wrote > 0 && !flags.dryRun) {
    console.log("\nGate: running node --test …");
    const code = await run("node", ["--test"], root, true);
    if (code === 0) {
      console.log("Tests GREEN — changes kept" + (startedClean === true ? ` on branch ${branch}. Merge when you are happy: git merge ${branch}` : "."));
      if (flags.allowPush) {
        console.log("(--allow-push: pushing engineer branch only — main stays yours.)");
        await run("git", ["push", "-u", "origin", branch], root, true);
      }
    } else {
      console.log("Tests FAILED — " + (flags.autoRollback
        ? "rolling back every engineer change."
        : "changes left in place for you to inspect (use --auto-rollback to auto-revert)."));
      if (flags.autoRollback) {
        if (startedClean === true) {
          await run("git", ["checkout", "-q", "-"], root, true);
          await run("git", ["branch", "-q", "-D", branch], root, true);
        } else {
          await run("git", ["checkout", "-q", "--", "."], root, true);
        }
      }
    }
  }
}

// Provider resolution with real IO (file reads, Ollama probes).
async function resolveProviderLive(flags) {
  let fileConfig = {};
  const cfgPath = join(homedir(), ".trust5", "engineer.json");
  if (existsSync(cfgPath)) {
    try { fileConfig = JSON.parse(readFileSync(cfgPath, "utf8")); } catch {}
  }
  const merged = resolveProvider(flags, process.env, fileConfig);
  if (flags.baseUrl) merged.source = "flag";
  return merged;
}

async function pickOllamaModel(baseUrl) {
  try {
    const res = await fetch(`${baseUrl.replace(/v1\/?$/, "")}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return "";
    const data = await res.json();
    const models = (data.models || []).map((m) => m.name).filter(Boolean);
    return models.find((m) => /llama|qwen|mistral|deepseek/i.test(m)) || models[0] || "";
  } catch { return ""; }
}

async function callChat(provider, system, messages) {
  const body = {
    model: provider.model,
    messages: [{ role: "system", content: system }, ...messages.slice(-14)],
    stream: false,
    max_tokens: 4096,
  };
  const headers = { "content-type": "application/json" };
  if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;
  const res = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(300000),
  });
  if (!res.ok) throw new Error(`${provider.baseUrl} → HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content || "";
}

async function act(step, root, flags, onWrite) {
  switch (step.action) {
    case "list_files": {
      const dir = isWithinRoot(root, step.path) ? resolve(root, step.path) : root;
      if (!existsSync(dir)) return `no such directory: ${step.path}`;
      const out = [];
      const walk = async (d, depth) => {
        if (depth > 3 || out.length > 300) return;
        for (const e of await readdir(d, { withFileTypes: true })) {
          if (e.name === "node_modules" || e.name === ".git") continue;
          const rel = relative(root, join(d, e.name));
          out.push((e.isDirectory() ? rel + "/" : rel));
          if (e.isDirectory()) await walk(join(d, e.name), depth + 1);
        }
      };
      await walk(dir, 0);
      return out.join("\n") || "(empty)";
    }
    case "read_file": {
      if (!isWithinRoot(root, step.path)) return "REFUSED: path outside repo";
      const p = resolve(root, step.path);
      try {
        const buf = await readFile(p, "utf8");
        return buf.length > 60000 ? buf.slice(0, 60000) + "\n…(truncated)" : buf;
      } catch (e) { return `read failed: ${e.message}`; }
    }
    case "write_file": {
      if (!isWithinRoot(root, step.path)) return "REFUSED: path outside repo";
      if (flags.dryRun) return `DRY RUN: would write ${step.content.length} chars to ${step.path}`;
      const p = resolve(root, step.path);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, step.content, "utf8");
      onWrite(1);
      return `wrote ${step.content.length} chars to ${step.path}`;
    }
    case "run_command": {
      if (!isAllowedCommand(step.command)) return `REFUSED: command not in allowlist: ${step.command}`;
      if (flags.dryRun && !/^git\s/.test(step.command)) return `DRY RUN: would run ${step.command}`;
      if (/^git\s+push/.test(step.command) && !flags.allowPush) return "REFUSED: git push requires --allow-push (and engineer branches only)";
      if (/^git\s+push/.test(step.command)) return "REFUSED: use final; the runner pushes the engineer branch itself";
      const parts = step.command.split(/\s+/);
      const code = await run(parts[0], parts.slice(1), root, true);
      return `exit code ${code}`;
    }
    default:
      return "unknown action";
  }
}

/** Spawn a command in the repo, stream output, return exit code. */
function run(cmd, argv, cwd, stream = false) {
  return new Promise((resolveCode) => {
    const child = spawn(cmd, argv, { cwd, shell: process.platform === "win32" });
    let out = "";
    child.stdout.on("data", (d) => {
      const s = d.toString();
      out += s;
      if (stream) process.stdout.write(s);
    });
    child.stderr.on("data", (d) => {
      const s = d.toString();
      out += s;
      if (stream) process.stderr.write(s);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 240000);
    child.on("close", (code) => { clearTimeout(timer); resolveCode(code ?? 1); });
    child.on("error", () => { clearTimeout(timer); resolveCode(1); });
    return out;
  });
}

async function gitStatusClean(root) {
  if (!existsSync(join(root, ".git"))) return null; // not a git repo
  return gitStatusEmpty(root);
}
function gitStatusEmpty(root) {
  return new Promise((res) => {
    const child = spawn("git", ["status", "--porcelain"], { cwd: root });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("close", () => res(out.trim().length === 0));
    child.on("error", () => res(false));
  });
}

const invoked = process.argv[1] ? basename(process.argv[1]) : "";
const thisName = basename(fileURLToPath(import.meta.url));
if (invoked === thisName) {
  main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
}
