// Trust5 desktop work tools, free key guide, Node.js newest-version check and
// the Codex-style shell API routes. Zero npm dependencies.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkStore, runWorkspaceTool, FREE_KEY_PROVIDERS, fetchNewestNode, updatePortableNode, parseToolCall, compareVersions, WORK_SYSTEM_PROMPT } from "../src/desktop-work.mjs";
import { startPlatformServer } from "../src/server.mjs";
import { createRegistry } from "../src/registry.mjs";
import { createCredentialStore } from "../src/credentials.mjs";

test("work store saves workspace, projects, chats and library in dataDir", () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-work-"));
  try {
    const dataDir = join(dir, "data");
    const ws = join(dir, "ws");
    mkdirSync(ws, { recursive: true });
    const store = createWorkStore({ dataDir });
    assert.equal(store.setWorkspace(ws).workspaceDir, ws);
    assert.throws(() => store.setWorkspace(join(dir, "missing")), /does not exist/);
    const p = store.addProject({ name: "Demo", path: ws });
    assert.equal(store.state().workspaceDir, ws);
    assert.equal(store.state().projects.length, 1);
    const chat = store.saveChat({ title: "", messages: [{ role: "user", text: "hello world" }] });
    assert.equal(chat.title, "hello world");
    const chat2 = store.saveChat({ id: chat.id, messages: [{ role: "user", text: "hello world" }, { role: "assistant", text: "hi" }] });
    assert.equal(chat2.id, chat.id);
    assert.equal(store.state().chats.length, 1);
    store.addLibraryItem({ title: "Note", content: "keep" });
    assert.equal(store.state().library.length, 1);
    store.removeProject(p.id); store.removeChat(chat.id); store.removeLibraryItem(store.state().library[0].id);
    assert.equal(store.state().projects.length + store.state().chats.length + store.state().library.length, 0);
    // Reload from disk: state persists.
    const again = createWorkStore({ dataDir });
    assert.equal(again.state().workspaceDir, ws);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("workspace tools work inside the chosen folder and refuse paths outside it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-tools-"));
  try {
    const ws = join(dir, "ws");
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, "notes.txt"), "hello");
    writeFileSync(join(dir, "outside.txt"), "secret");
    const list = await runWorkspaceTool({ workspaceDir: ws, tool: "list_dir", args: { path: "." } });
    assert.equal(list.ok, true);
    assert.ok(list.entries.some((e) => e.name === "notes.txt"));
    const read = await runWorkspaceTool({ workspaceDir: ws, tool: "read_file", args: { path: "notes.txt" } });
    assert.equal(read.content, "hello");
    const write = await runWorkspaceTool({ workspaceDir: ws, tool: "write_file", args: { path: "sub/out.txt", content: "made" } });
    assert.equal(write.ok, true);
    assert.equal(readFileSync(join(ws, "sub", "out.txt"), "utf8"), "made");
    const escape = await runWorkspaceTool({ workspaceDir: ws, tool: "read_file", args: { path: "../outside.txt" } });
    assert.equal(escape.ok, false);
    assert.match(escape.error, /outside the chosen workspace folder/);
    const escapeWrite = await runWorkspaceTool({ workspaceDir: ws, tool: "write_file", args: { path: "../evil.txt", content: "x" } });
    assert.equal(escapeWrite.ok, false);
    const cmd = await runWorkspaceTool({ workspaceDir: ws, tool: "run_command", args: { command: "echo trust5-ok" } });
    assert.equal(cmd.ok, true);
    assert.match(cmd.stdout, /trust5-ok/);
    const noWs = await runWorkspaceTool({ workspaceDir: "", tool: "list_dir", args: {} });
    assert.equal(noWs.ok, false);
    assert.match(noWs.error, /workspace folder/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("free key guide lists sign-up pages and never contains keys", () => {
  assert.ok(FREE_KEY_PROVIDERS.length >= 4);
  for (const p of FREE_KEY_PROVIDERS) {
    assert.ok(/^https:\/\//.test(p.signupUrl), p.id + " signup is https");
    assert.ok(/^https:\/\//.test(p.baseUrl), p.id + " baseUrl is https");
    assert.ok(p.steps.length >= 3, p.id + " has steps");
    assert.equal(JSON.stringify(p).includes("sk-"), false);
  }
});

test("newest Node.js lookup picks the first LTS release >= 22", async () => {
  const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ([
    { version: "v25.1.0", lts: false },
    { version: "v24.11.0", lts: "Krypton" },
    { version: "v22.14.0", lts: "Jod" },
  ]) });
  const newest = await fetchNewestNode({ fetchImpl: fakeFetch });
  assert.equal(newest.version, "24.11.0");
  assert.equal(newest.lts, "Krypton");
  assert.equal(compareVersions("24.11.0", "22.14.0"), 1);
  assert.equal(compareVersions("22.14.0", "22.14.0"), 0);
  const bad = await fetchNewestNode({ fetchImpl: async () => ({ ok: false, status: 503 }) }).catch((e) => e);
  assert.match(bad.message, /HTTP 503/);
});

test("parseToolCall accepts one JSON tool call and rejects plain text", () => {
  assert.deepEqual(parseToolCall('{"tool":"list_dir","path":"."}'), { tool: "list_dir", args: { tool: "list_dir", path: "." } });
  assert.equal(parseToolCall('{"tool":"delete_everything"}'), null);
  assert.equal(parseToolCall("Hello there"), null);
  assert.ok(WORK_SYSTEM_PROMPT.includes("chosen folder"));
});

test("updatePortableNode refuses non-Windows and rejects a bad checksum", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-node-"));
  try {
    const notWin = await updatePortableNode({ targetDir: join(dir, "node"), platform: "linux" }).catch((e) => e);
    assert.match(notWin.message, /Windows/);
    const fakeFetch = async (url) => {
      if (String(url).endsWith("index.json")) return { ok: true, status: 200, json: async () => ([{ version: "v24.11.0", lts: "Krypton" }]) };
      if (String(url).endsWith("SHASUMS256.txt")) return { ok: true, status: 200, text: async () => `${"0".repeat(64)}  node-v24.11.0-win-x64.zip\n` };
      return { ok: true, status: 200, arrayBuffer: async () => Buffer.from("not a real zip") };
    };
    const bad = await updatePortableNode({ targetDir: join(dir, "node"), platform: "win32", arch: "x64", fetchImpl: fakeFetch }).catch((e) => e);
    assert.match(bad.message, /checksum check failed/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("server exposes work, key sign-up and Node routes and saves a free key encrypted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust5-work-api-"));
  const ws = join(dir, "ws");
  mkdirSync(ws, { recursive: true });
  const dataDir = join(dir, "data");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(ws, "todo.txt"), "ship it");
  const registry = createRegistry({ filePath: join(dataDir, "registry.json") });
  const credentials = createCredentialStore({ dataDir, platform: "linux" });
  const app = await startPlatformServer({
    dataDir, port: 0, registry, credentials, version: "0.36.0",
    hardware: () => ({ platform: "linux", cpu: { model: "Test CPU", cores: 2, logical: 4 }, ramBytes: 8 * 1024 ** 3, gpu: { name: "", vramBytes: 0 }, description: ["test"] }),
    fetchImpl: async (url) => {
      if (String(url).includes("index.json")) return { ok: true, status: 200, json: async () => ([{ version: "v24.11.0", lts: "Krypton" }]) };
      if (String(url).includes("/models")) return { ok: true, status: 200, json: async () => ({ data: [] }) };
      return { ok: false, status: 0 };
    },
  });
  const H = { headers: { "x-trust5-token": app.token, origin: app.url, "content-type": "application/json" } };
  const call = async (path, method = "GET", body) => (await fetch(app.url + path, { method, headers: H.headers, body: body ? JSON.stringify(body) : undefined })).json();
  try {
    const status = await call("/api/status");
    assert.equal(status.node.version, process.version.replace(/^v/, ""));
    assert.ok(status.llama, "status has llama.cpp running state");
    assert.equal(status.work.approvalMode, "full-workspace");

    const setWs = await call("/api/work/workspace", "PUT", { dir: ws });
    assert.equal(setWs.ok, true);
    assert.equal(setWs.workspaceDir, ws);
    const tool = await call("/api/work/tool", "POST", { tool: "read_file", args: { path: "todo.txt" } });
    assert.equal(tool.content, "ship it");
    const blocked = await call("/api/work/tool", "POST", { tool: "read_file", args: { path: "/etc/passwd" } });
    assert.equal(blocked.ok, false);

    const saved = await call("/api/work/chats", "POST", { chat: { messages: [{ role: "user", text: "first chat" }] } });
    assert.equal(saved.chat.title, "first chat");
    const work = await call("/api/work/status");
    assert.equal(work.chats.length, 1);
    assert.equal(work.workspaceDir, ws);

    const keys = await call("/api/keys/signup");
    assert.equal(keys.ok, true);
    assert.ok(keys.providers.some((p) => p.id === "groq"));
    const secret = "gsk_test_secret_key_1234567890";
    const add = await call("/api/providers", "POST", { id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: secret, models: [{ id: "llama-3.1-8b-instant", name: "llama-3.1-8b-instant" }] });
    assert.equal(add.ok, true);
    const creds = await call("/api/credentials");
    assert.equal(JSON.stringify(creds).includes(secret), false, "key is never returned");
    const providers = await call("/api/providers");
    assert.ok(providers.providers.some((p) => p.id === "groq"));

    const nodeCheck = await call("/api/node/check", "POST", {});
    assert.equal(nodeCheck.ok, true);
    assert.equal(nodeCheck.latest, "24.11.0");
    assert.equal(nodeCheck.updateAvailable, compareVersions("24.11.0", process.version.replace(/^v/, "")) > 0);
  } finally {
    await app.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});
