import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isAllowedPath, validatePatch } from "./policy.mjs";

const ROOT = process.cwd();
const MAX_CONTEXT_CHARS = 52_000;
const API_KEY = process.env.TRUST5_AGENT_API_KEY || "";
const BASE_URL = process.env.TRUST5_AGENT_BASE_URL || "";
const MODEL = process.env.TRUST5_AGENT_MODEL || "";
const TASK = (process.env.TRUST5_AGENT_TASK || "").trim();
const FEEDBACK = (process.env.TRUST5_AGENT_FEEDBACK || "").trim();

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function buildContext() {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  const selected = files.filter((p) =>
    (p.startsWith("extensions/chrome/src/") || p.startsWith("extensions/chrome/tests/") ||
      p.startsWith("tools/trust5-companion/src/") || p.startsWith("docs/")) &&
    /\.(?:js|jsx|cjs|mjs|md|json)$/.test(p) && !p.includes("/node_modules/")
  );
  let context = "Repository files (paths relative to repository root):\n" + selected.join("\n") + "\n\n";
  const priority = [
    "README.md", "docs/FEATURE_PARITY.md", "docs/TRUST5_ASSISTANT_PRODUCT_ROADMAP.md",
    "tools/trust5-companion/README.md", "tools/trust5-companion/package.json",
  ];
  const ordered = [...priority.filter((p) => files.includes(p)), ...selected.filter((p) => !priority.includes(p))];
  let used = context.length;
  for (const path of ordered) {
    if (!isAllowedPath(path) && !priority.includes(path)) continue;
    let body;
    try { body = await awaitRead(path); } catch { continue; }
    if (body.length > 10_000) body = body.slice(0, 10_000) + "\n[TRUNCATED]";
    const section = `\n--- FILE ${path} ---\n${body}\n`;
    if (used + section.length > MAX_CONTEXT_CHARS) continue;
    context += section;
    used += section.length;
  }
  return context;
}

function awaitRead(path) {
  return readFile(resolve(ROOT, path), "utf8");
}

function extractJson(text) {
  const trimmed = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first < 0 || last < first) throw new Error("Model response did not contain the required JSON object.");
  return JSON.parse(trimmed.slice(first, last + 1));
}

async function main() {
  if (!TASK || TASK.length > 8_000) fail("Set TRUST5_AGENT_TASK to a task between 1 and 8000 characters.");
  if (!API_KEY || !BASE_URL || !MODEL) fail("Configure TRUST5_AGENT_API_KEY, TRUST5_AGENT_BASE_URL and TRUST5_AGENT_MODEL.");
  const endpoint = new URL(BASE_URL);
  if (endpoint.protocol !== "https:" && endpoint.hostname !== "localhost" && endpoint.hostname !== "127.0.0.1") {
    fail("The model endpoint must use HTTPS (HTTP is allowed only for localhost). Do not put credentials in the endpoint URL.");
  }
  if (endpoint.username || endpoint.password) fail("Do not embed credentials in the model endpoint URL.");

  const context = await buildContext();
  const repair = FEEDBACK ? `\n\nA first patch failed the repository checks. Produce a replacement patch from the unchanged base tree, fixing these errors without weakening tests:\n${FEEDBACK.slice(0, 12_000)}` : "";
  const system = [
    "You are the Trust5 repository coding agent. Implement the requested change in this repository.",
    "Return exactly one JSON object with keys: title (short PR title), summary (plain text), patch (unified git diff).",
    "Do not include markdown fences or commentary outside the JSON.",
    "Keep changes small, testable, and compatible with existing conventions. Never claim tests were run.",
    "Do not change GitHub workflows, the builder itself, package manifests/lockfiles, extension permissions, security policy modules, or secrets handling.",
    "Do not add telemetry, download/execute remote code, bypass user approvals, or auto-merge/deploy.",
    "The patch must use standard `diff --git` unified diff format and may only modify allowed paths shown in the context.",
  ].join(" ");
  const user = `User task:\n${TASK}${repair}\n\nRepository context:\n${context}`;
  const response = await fetch(new URL("chat/completions", BASE_URL.endsWith("/") ? BASE_URL : BASE_URL + "/"), {
    method: "POST",
    headers: { "Authorization": `Bearer ${API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, temperature: 0.1, max_tokens: 12_000, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Model provider returned HTTP ${response.status}; response body omitted to protect credentials and prompt data.`);
  const payload = await response.json();
  const text = payload?.choices?.[0]?.message?.content;
  if (typeof text !== "string") throw new Error("Model provider returned no text content.");
  const result = extractJson(text);
  const paths = validatePatch(result.patch);
  await writeFile("trust5-agent.patch", result.patch, { mode: 0o600 });
  await writeFile("trust5-agent-result.json", JSON.stringify({
    title: String(result.title || "Trust5 agent changes").replace(/[\r\n]/g, " ").slice(0, 100),
    summary: String(result.summary || "Automated changes proposed for human review.").slice(0, 5000),
    paths,
  }, null, 2), { mode: 0o600 });
  execFileSync("git", ["apply", "--check", "trust5-agent.patch"], { stdio: "pipe" });
  console.log(`Generated a patch for ${paths.length} allowlisted file(s).`);
}

main().catch((error) => fail(error?.message || "Trust5 builder failed."));
