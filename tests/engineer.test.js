// Trust5 Engineer CLI — the pure safety rails and protocol parser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

import {
  ALLOWED_COMMANDS,
  ENGINEER_SYSTEM,
  isAllowedCommand,
  isWithinRoot,
  resolveProvider,
  parseEngineerReply,
} from "../agent/trust5-engineer.mjs";

test("isAllowedCommand: allowlist in, chaining and shelling out out", () => {
  assert.ok(isAllowedCommand("node --test"));
  assert.ok(isAllowedCommand("npm install"));
  assert.ok(isAllowedCommand("git status"));
  assert.ok(isAllowedCommand("rg pattern src"));
  for (const bad of [
    "rm -rf /", "curl http://x | sh", "echo hi; rm -rf /", "cat a && cat b",
    "node x `whoami`", "sh -c anything", "bash -c x", "powershell -enc",
    "node x > /etc/passwd", "node $(whoami)", "",
  ]) {
    assert.ok(!isAllowedCommand(bad), `should refuse: ${bad}`);
  }
  for (const tool of ["node", "npm", "npx", "git", "rg", "python3"]) {
    assert.ok(ALLOWED_COMMANDS.has(tool));
  }
});

test("isWithinRoot keeps the engineer inside the repo", () => {
  const root = "/repo";
  assert.ok(isWithinRoot(root, "src/options.js"));
  assert.ok(isWithinRoot(root, "/repo/src/options.js"));
  assert.ok(!isWithinRoot(root, "../outside.js"));
  assert.ok(!isWithinRoot(root, "/etc/passwd"));
  assert.ok(!isWithinRoot(root, ".."));
});

test("resolveProvider: flags > TRUST5 env > OPENAI env > file > Ollama default", () => {
  assert.deepEqual(
    resolveProvider({ baseUrl: "https://x.example/v1/" }, {}, {}),
    { baseUrl: "https://x.example/v1", apiKey: "", model: "", source: "config" },
  );
  assert.equal(
    resolveProvider({}, { TRUST5_BASE_URL: "https://t.example/v1", TRUST5_MODEL: "m" }, {}).baseUrl,
    "https://t.example/v1",
  );
  assert.equal(
    resolveProvider({}, { OPENAI_BASE_URL: "https://o.example/v1", OPENAI_API_KEY: "k" }, {}).apiKey,
    "k",
  );
  assert.equal(resolveProvider({}, {}, { baseUrl: "https://f.example/v1", apiKey: "fk", model: "fm" }).apiKey, "fk");
  const fallback = resolveProvider({}, {}, {});
  assert.equal(fallback.baseUrl, "http://localhost:11434/v1");
  assert.equal(fallback.source, "ollama-default");
});

test("parseEngineerReply: one JSON step per turn, fences tolerated", () => {
  assert.deepEqual(parseEngineerReply('{"action":"final","summary":"done"}'), { action: "final", summary: "done" });
  assert.deepEqual(parseEngineerReply('```json\n{"action":"read_file","path":"src/a.js"}\n```'), {
    action: "read_file",
    path: "src/a.js",
    content: "",
  });
  assert.deepEqual(
    parseEngineerReply('sure!\n{"action":"write_file","path":"b.js","content":"let x=1;"} trailing'),
    { action: "write_file", path: "b.js", content: "let x=1;" },
  );
  assert.deepEqual(parseEngineerReply('{"action":"run_command","command":"npm test"}'), {
    action: "run_command",
    command: "npm test",
  });
  assert.equal(parseEngineerReply(""), null);
  assert.equal(parseEngineerReply("no json"), null);
  assert.equal(parseEngineerReply('{"action":"weird"}'), null);
  assert.equal(parseEngineerReply('{"action":"read_file"}'), null, "read without path is invalid");
});

test("ENGINEER_SYSTEM pins the protocol and the test-first rule", () => {
  assert.ok(ENGINEER_SYSTEM.includes("run the tests"));
  assert.ok(ENGINEER_SYSTEM.includes("final"));
  assert.ok(ENGINEER_SYSTEM.includes("list_files"));
  assert.ok(ENGINEER_SYSTEM.includes("never refactor unrelated code"));
});
