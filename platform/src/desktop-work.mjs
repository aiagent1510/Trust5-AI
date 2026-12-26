// Trust5 Desktop work tools and state.
// - Projects, chats, library and the chosen workspace folder (Codex-style shell).
// - File and command tools with full access inside the chosen folder only.
// - Free API key sign-up guide.
// - Newest Node.js LTS lookup and portable Node updater.
// Zero npm dependencies.

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { extractZipBuffer } from "../../service/updater/zip.mjs";

export const NODE_DIST_INDEX = "https://nodejs.org/dist/index.json";
export const DEFAULT_APPROVAL_MODE = "full-workspace";

const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; } };
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, path);
};
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const within = (parent, child) => {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** Free API key sign-up guide. Links open in the user's browser. Never stores keys here. */
export const FREE_KEY_PROVIDERS = Object.freeze([
  Object.freeze({
    id: "google-ai-studio", name: "Google AI Studio (Gemini)", signupUrl: "https://aistudio.google.com/app/apikey",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiStyle: "openai",
    models: ["gemini-2.0-flash", "gemini-2.5-flash"], free: "Free tier for personal use with rate limits.",
    steps: ["Open the Google AI Studio API key page.", "Sign in with a Google account.", "Click Create API key, then copy the key.", "Paste it here and click Save key."],
  }),
  Object.freeze({
    id: "groq", name: "Groq", signupUrl: "https://console.groq.com/keys",
    baseUrl: "https://api.groq.com/openai/v1", apiStyle: "openai",
    models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"], free: "Free tier with rate limits. Very fast.",
    steps: ["Open the Groq Console API keys page.", "Sign up with Google or GitHub.", "Click Create API Key and copy it.", "Paste it here and click Save key."],
  }),
  Object.freeze({
    id: "openrouter", name: "OpenRouter", signupUrl: "https://openrouter.ai/keys",
    baseUrl: "https://openrouter.ai/api/v1", apiStyle: "openai",
    models: ["deepseek/deepseek-chat", "meta-llama/llama-3.3-70b-instruct:free"], free: "Some models are free. Others need credit.",
    steps: ["Open the OpenRouter keys page.", "Sign up with Google or GitHub.", "Click Create Key and copy it.", "Paste it here and click Save key."],
  }),
  Object.freeze({
    id: "mistral", name: "Mistral AI", signupUrl: "https://console.mistral.ai/api-keys",
    baseUrl: "https://api.mistral.ai/v1", apiStyle: "openai",
    models: ["mistral-small-latest", "open-mistral-nemo"], free: "Free experiment tier with rate limits.",
    steps: ["Open the Mistral AI console.", "Sign up with a phone number or Google.", "Click Create new key and copy it.", "Paste it here and click Save key."],
  }),
  Object.freeze({
    id: "cerebras", name: "Cerebras", signupUrl: "https://cloud.cerebras.ai/",
    baseUrl: "https://api.cerebras.ai/v1", apiStyle: "openai",
    models: ["llama3.1-8b", "llama-3.3-70b"], free: "Free developer tier with rate limits.",
    steps: ["Open Cerebras Cloud and sign up.", "Open API Keys in the console.", "Generate a key and copy it.", "Paste it here and click Save key."],
  }),
  Object.freeze({
    id: "huggingface", name: "Hugging Face", signupUrl: "https://huggingface.co/settings/tokens",
    baseUrl: "https://router.huggingface.co/v1", apiStyle: "openai",
    models: ["Qwen/Qwen2.5-7B-Instruct"], free: "Free account. A read-only token also unlocks gated models.",
    steps: ["Open Hugging Face token settings and sign up.", "Create a token with Read access.", "Copy the token.", "Paste it here and click Save key."],
  }),
]);

/** Read the newest Node.js LTS version from the public nodejs.org index. */
export async function fetchNewestNode({ fetchImpl = globalThis.fetch, minimumMajor = 22 } = {}) {
  const res = await fetchImpl(NODE_DIST_INDEX, { headers: { accept: "application/json", "user-agent": "Trust5-Desktop" }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`The Node.js version check failed with HTTP ${res.status}.`);
  const list = await res.json();
  if (!Array.isArray(list) || !list.length) throw new Error("The Node.js version list is empty.");
  const lts = list.find((e) => e && e.lts && Number(String(e.version).replace(/^v/, "").split(".")[0]) >= minimumMajor);
  const any = lts || list.find((e) => e && Number(String(e.version).replace(/^v/, "").split(".")[0]) >= minimumMajor);
  if (!any) throw new Error(`No Node.js ${minimumMajor}+ release was found.`);
  return { version: String(any.version).replace(/^v/, ""), lts: any.lts || false, date: any.date || "" };
}

export function compareVersions(a, b) {
  const pa = String(a || "0").replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0").replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  return 0;
}

/**
 * Download the newest Windows x64 portable Node.js, verify SHASUMS256.txt,
 * and swap it into targetDir. Old files are kept as targetDir.previous.
 */
export async function updatePortableNode({ targetDir, fetchImpl = globalThis.fetch, platform = process.platform, arch = process.arch, onProgress = () => {} } = {}) {
  if (!targetDir) throw new Error("The Node.js install folder is not known.");
  if (platform !== "win32") throw new Error("Trust5 updates the bundled Windows Node.js on Windows PCs. Install Node.js 22.5+ from nodejs.org on this system.");
  const newest = await fetchNewestNode({ fetchImpl });
  const nodeArch = arch === "arm64" ? "arm64" : "x64";
  const name = `node-v${newest.version}-win-${nodeArch}.zip`;
  const base = `https://nodejs.org/dist/v${newest.version}`;
  onProgress({ phase: "checksum", percent: 10 });
  const sumsRes = await fetchImpl(`${base}/SHASUMS256.txt`, { signal: AbortSignal.timeout(15000) });
  if (!sumsRes.ok) throw new Error(`Could not download the Node.js checksum list (HTTP ${sumsRes.status}).`);
  const sums = await sumsRes.text();
  const line = sums.split(/\r?\n/).find((l) => l.trim().endsWith(name));
  if (!line) throw new Error("The Node.js checksum entry was not found.");
  const want = line.trim().split(/\s+/)[0].toLowerCase();
  onProgress({ phase: "downloading", percent: 20 });
  const zipRes = await fetchImpl(`${base}/${name}`, { signal: AbortSignal.timeout(120000) });
  if (!zipRes.ok) throw new Error(`The Node.js download failed with HTTP ${zipRes.status}.`);
  const zipBytes = Buffer.from(await zipRes.arrayBuffer());
  if (zipBytes.length > 200 * 1024 * 1024) throw new Error("The Node.js package is larger than the allowed size.");
  if (sha256(zipBytes) !== want) throw new Error("The Node.js checksum check failed. The download was not installed.");
  onProgress({ phase: "extracting", percent: 60 });
  const stage = `${targetDir}.stage-${Date.now()}`;
  rmSync(stage, { recursive: true, force: true });
  extractZipBuffer(zipBytes, stage, { maxEntries: 4000, maxBytes: 300 * 1024 * 1024 });
  const inner = readdirSync(stage).map((n) => join(stage, n)).find((p) => statSync(p).isDirectory());
  const exe = inner ? join(inner, "node.exe") : "";
  if (!exe || !existsSync(exe)) { rmSync(stage, { recursive: true, force: true }); throw new Error("node.exe was not found in the Node.js package."); }
  const next = `${targetDir}.next-${Date.now()}`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  for (const f of ["node.exe", "LICENSE", "README.md"]) if (existsSync(join(inner, f))) writeFileSync(join(next, f), readFileSync(join(inner, f)));
  rmSync(stage, { recursive: true, force: true });
  const previous = `${targetDir}.previous`;
  rmSync(previous, { recursive: true, force: true });
  if (existsSync(targetDir)) renameSync(targetDir, previous);
  mkdirSync(dirname(targetDir), { recursive: true });
  renameSync(next, targetDir);
  onProgress({ phase: "done", percent: 100 });
  return { ok: true, version: newest.version, targetDir, previous, note: "The new Node.js is used the next time Trust5 starts." };
}

/** JSON state for the Codex-style shell: workspace, projects, chats, library. */
export function createWorkStore({ dataDir } = {}) {
  if (!dataDir) throw new Error("The work store needs a data directory.");
  const statePath = join(dataDir, "desktop-state.json");
  const loaded = readJson(statePath, {});
  const state = {
    workspaceDir: typeof loaded.workspaceDir === "string" ? loaded.workspaceDir : "",
    approvalMode: DEFAULT_APPROVAL_MODE,
    projects: Array.isArray(loaded.projects) ? loaded.projects : [],
    chats: Array.isArray(loaded.chats) ? loaded.chats : [],
    library: Array.isArray(loaded.library) ? loaded.library : [],
    node: loaded.node && typeof loaded.node === "object" ? loaded.node : {},
  };
  const save = () => writeJson(statePath, state);
  const newId = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  return {
    statePath,
    state() { return state; },
    setWorkspace(dir) {
      const value = String(dir || "").trim();
      if (!value) { state.workspaceDir = ""; save(); return { ok: true, workspaceDir: "" }; }
      if (value.includes("\0")) throw new Error("That folder path is not valid.");
      const full = resolve(value);
      if (!existsSync(full) || !statSync(full).isDirectory()) throw new Error("That folder does not exist. Create it first or choose another folder.");
      state.workspaceDir = full;
      save();
      return { ok: true, workspaceDir: full };
    },
    addProject({ name, path }) {
      const p = String(path || "").trim();
      if (!p) throw new Error("A project needs a folder path.");
      const full = resolve(p);
      if (!existsSync(full) || !statSync(full).isDirectory()) throw new Error("The project folder does not exist.");
      const title = String(name || "").trim() || full.split(sep).filter(Boolean).pop() || full;
      const project = { id: newId("prj"), name: title, path: full, createdAt: new Date().toISOString() };
      state.projects.unshift(project);
      state.projects = state.projects.slice(0, 100);
      state.workspaceDir = full;
      save();
      return project;
    },
    removeProject(id) {
      const before = state.projects.length;
      state.projects = state.projects.filter((p) => p.id !== id);
      save();
      return state.projects.length !== before;
    },
    saveChat(chat) {
      const now = new Date().toISOString();
      const id = chat && chat.id ? String(chat.id) : newId("chat");
      const existing = state.chats.find((c) => c.id === id);
      const messages = Array.isArray(chat?.messages) ? chat.messages.slice(-200) : [];
      const firstUser = messages.find((m) => m.role === "user");
      const title = String(chat?.title || existing?.title || (firstUser?.text || "New chat")).slice(0, 80);
      const next = { id, title, projectId: chat?.projectId || existing?.projectId || "", messages, updatedAt: now, createdAt: existing?.createdAt || now };
      state.chats = [next, ...state.chats.filter((c) => c.id !== id)].slice(0, 100);
      save();
      return next;
    },
    removeChat(id) {
      const before = state.chats.length;
      state.chats = state.chats.filter((c) => c.id !== id);
      save();
      return state.chats.length !== before;
    },
    addLibraryItem({ title, path, content, kind }) {
      const item = { id: newId("lib"), title: String(title || path || "Untitled").slice(0, 120), path: String(path || "").slice(0, 400), content: String(content || "").slice(0, 20000), kind: kind || "file", createdAt: new Date().toISOString() };
      state.library.unshift(item);
      state.library = state.library.slice(0, 100);
      save();
      return item;
    },
    removeLibraryItem(id) {
      const before = state.library.length;
      state.library = state.library.filter((it) => it.id !== id);
      save();
      return state.library.length !== before;
    },
    setNodeInfo(info) {
      state.node = { ...state.node, ...info, checkedAt: new Date().toISOString() };
      save();
      return state.node;
    },
  };
}

/** Run one desktop tool with full access inside workspaceDir only. */
export async function runWorkspaceTool({ workspaceDir, tool, args = {}, timeoutMs = 30000 } = {}) {
  if (!workspaceDir) return { ok: false, error: "Choose a workspace folder first." };
  const root = resolve(workspaceDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) return { ok: false, error: "The workspace folder is missing." };
  const target = (p) => {
    const value = String(p || ".");
    if (value.includes("\0")) throw new Error("That path is not valid.");
    const full = resolve(root, value);
    if (!within(root, full)) throw new Error("That path is outside the chosen workspace folder.");
    return full;
  };
  try {
    if (tool === "list_dir") {
      const dir = target(args.path || ".");
      if (!existsSync(dir) || !statSync(dir).isDirectory()) return { ok: false, error: "That folder does not exist." };
      const entries = readdirSync(dir, { withFileTypes: true }).slice(0, 500).map((e) => ({ name: e.name, type: e.isDirectory() ? "dir" : "file", size: e.isDirectory() ? 0 : (() => { try { return statSync(join(dir, e.name)).size; } catch { return 0; } })() }));
      return { ok: true, tool, path: relative(root, dir) || ".", entries };
    }
    if (tool === "read_file") {
      const file = target(args.path);
      if (!existsSync(file) || !statSync(file).isFile()) return { ok: false, error: "That file does not exist." };
      if (statSync(file).size > 512 * 1024) return { ok: false, error: "That file is larger than 512 KB." };
      return { ok: true, tool, path: relative(root, file), content: readFileSync(file, "utf8") };
    }
    if (tool === "write_file") {
      const file = target(args.path);
      const content = String(args.content ?? "");
      if (Buffer.byteLength(content) > 512 * 1024) return { ok: false, error: "The file content is larger than 512 KB." };
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
      return { ok: true, tool, path: relative(root, file), bytes: Buffer.byteLength(content) };
    }
    if (tool === "run_command") {
      const command = String(args.command || "").trim();
      if (!command) return { ok: false, error: "Type a command first." };
      const cwd = args.cwd ? target(args.cwd) : root;
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return { ok: false, error: "That folder does not exist." };
      return await new Promise((res) => {
        const shell = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
        const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command];
        let out = "";
        let err = "";
        let done = false;
        const finish = (result) => { if (done) return; done = true; clearTimeout(timer); res(result); };
        const child = spawn(shell, shellArgs, { cwd, windowsHide: true, env: { ...process.env, TRUST5_WORKSPACE: root } });
        const take = (chunk, toErr) => {
          const text = chunk.toString("utf8");
          if (toErr) err = (err + text).slice(-16000); else out = (out + text).slice(-16000);
        };
        child.stdout?.on("data", (c) => take(c, false));
        child.stderr?.on("data", (c) => take(c, true));
        child.on("error", (e) => finish({ ok: false, tool, error: String(e.message || e) }));
        child.on("close", (code) => finish({ ok: code === 0, tool, command, cwd: relative(root, cwd) || ".", code, stdout: out, stderr: err }));
        const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } finish({ ok: false, tool, command, error: `The command did not finish in ${Math.round(timeoutMs / 1000)} seconds.`, stdout: out, stderr: err }); }, timeoutMs);
      });
    }
    return { ok: false, error: `Unknown tool: ${String(tool)}` };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

/** Parse a single JSON tool request from a model reply. */
export function parseToolCall(text) {
  const trimmed = String(text || "").trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
  const raw = fenced ? fenced[1].trim() : trimmed;
  if (!raw.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const tool = parsed.tool || parsed.name;
    if (!["list_dir", "read_file", "write_file", "run_command"].includes(tool)) return null;
    return { tool, args: parsed.args || parsed };
  } catch { return null; }
}

export const WORK_SYSTEM_PROMPT = [
  "You are Trust5 Desktop, a local AI assistant that can do desktop work in the user's chosen folder.",
  "You have full access to files and commands inside that folder only.",
  "To use a tool, reply with ONLY one JSON object on one line and nothing else:",
  '{"tool":"list_dir","path":"."}',
  '{"tool":"read_file","path":"notes.txt"}',
  '{"tool":"write_file","path":"plan.txt","content":"..."}',
  '{"tool":"run_command","command":"dir"}',
  "After each tool call you get the result, then you can call another tool or write the final answer for the user.",
  "Do not call a tool that touches paths outside the chosen folder.",
].join("\n");
