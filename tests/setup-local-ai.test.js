// Tests for the one-time key setup wizard (no real keys, no stdin).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import {
  SETUP_MARKER,
  mergeEnvValues,
  promptHidden,
  runSetup,
} from "../tools/setup-local-ai.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "trust5-setup-"));

test("mergeEnvValues replaces keys, keeps comments and does not overwrite with blank", () => {
  const before = "# my note\nNGROK_AUTHTOKEN=old-token\nFREE_LLM_KEY_BAZAARLINK=\n";
  const out = mergeEnvValues(before, {
    FREE_LLM_KEY_BAZAARLINK: "sk-bl-test-123",
    NGROK_AUTHTOKEN: "",
    AIMLAPI_API_KEY: "aiml-test-456",
    TRUST5_SETUP_DONE: "1",
  });
  assert.match(out, /^# my note$/m);
  assert.match(out, /^FREE_LLM_KEY_BAZAARLINK=sk-bl-test-123$/m);
  assert.match(out, /^NGROK_AUTHTOKEN=old-token$/m);
  assert.match(out, /^AIMLAPI_API_KEY=aiml-test-456$/m);
  assert.match(out, /^TRUST5_SETUP_DONE=1$/m);
  assert.equal(mergeEnvValues("", { A: "1\nB: 2\r\n" }).trim(), "A=1B: 2");
});

test("runSetup asks once, saves hidden answers to .env and never logs key values", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, ".env"), "# local keys\nNGROK_AUTHTOKEN=old-ngrok-token\n");
  const answers = ["sk-bl-test-secret-123", "", ""];
  const asked = [];
  const logs = [];
  const result = await runSetup({
    rootDir: dir,
    interactive: true,
    prompt: async (question) => { asked.push(question); return answers.shift() ?? ""; },
    log: (line) => logs.push(line),
  });
  assert.equal(result.saved, true);
  assert.deepEqual(result.fields, ["FREE_LLM_KEY_BAZAARLINK"]);
  assert.equal(asked.length, 3, "ngrok is already set, so only the other three fields are asked");
  const file = path.join(dir, ".env");
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /^FREE_LLM_KEY_BAZAARLINK=sk-bl-test-secret-123$/m);
  assert.match(text, /^NGROK_AUTHTOKEN=old-ngrok-token$/m);
  assert.match(text, new RegExp(`^${SETUP_MARKER}=1$`, "m"));
  assert.equal(logs.join("\n").includes("sk-bl-test-secret-123"), false);

  const second = await runSetup({
    rootDir: dir,
    interactive: true,
    prompt: async () => { throw new Error("must not ask again"); },
    log: () => {},
  });
  assert.equal(second.skipped, true);
});

test("runSetup with yes for AI Horde saves the public fallback key", async () => {
  const dir = tmp();
  const asked = [];
  const answers = ["", "yes", "", ""];
  const result = await runSetup({
    rootDir: dir,
    interactive: true,
    prompt: async (question) => { asked.push(question); return answers.shift() ?? ""; },
    log: () => {},
  });
  assert.equal(asked.length, 4);
  assert.match(asked[1], /AI Horde free fallback/);
  assert.deepEqual(result.fields, ["FREE_LLM_KEY_AI_HORDE"]);
  const text = fs.readFileSync(path.join(dir, ".env"), "utf8");
  assert.match(text, /^FREE_LLM_KEY_AI_HORDE=0000000000$/m);
  assert.doesNotMatch(text, /^FREE_LLM_KEY_BAZAARLINK=/m);
});

test("runSetup with all blank answers keeps guest mode and marks setup done", async () => {
  const dir = tmp();
  const logs = [];
  const result = await runSetup({
    rootDir: dir,
    interactive: true,
    prompt: async () => "",
    log: (line) => logs.push(line),
  });
  assert.equal(result.saved, true);
  assert.deepEqual(result.fields, []);
  const text = fs.readFileSync(path.join(dir, ".env"), "utf8");
  assert.match(text, new RegExp(`^${SETUP_MARKER}=1$`, "m"));
  assert.doesNotMatch(text, /^FREE_LLM_KEY_BAZAARLINK=/m);
  assert.match(logs.join("\n"), /free guest router mode/);
});

test("runSetup --force asks again and keeps an existing key when the answer is blank", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, ".env"), "FREE_LLM_KEY_BAZAARLINK=sk-bl-old-key\nTRUST5_SETUP_DONE=1\n");
  const asked = [];
  const result = await runSetup({
    rootDir: dir,
    interactive: true,
    force: true,
    prompt: async (question) => { asked.push(question); return ""; },
    log: () => {},
  });
  assert.equal(result.saved, true);
  assert.equal(asked.length, 4, "all four fields are asked with --force");
  assert.match(asked[0], /already set; press Enter to keep/);
  const text = fs.readFileSync(path.join(dir, ".env"), "utf8");
  assert.match(text, /^FREE_LLM_KEY_BAZAARLINK=sk-bl-old-key$/m);
  assert.match(text, new RegExp(`^${SETUP_MARKER}=1$`, "m"));
});

test("runSetup does nothing without a terminal (hidden login startup)", async () => {
  const dir = tmp();
  const result = await runSetup({
    rootDir: dir,
    interactive: false,
    prompt: async () => "sk-must-not-be-used",
    log: () => {},
  });
  assert.equal(result.skipped, true);
  assert.equal(fs.existsSync(path.join(dir, ".env")), false);
});

test("promptHidden hides typed text and rejects on Ctrl+C", async () => {
  const input = new EventEmitter();
  let raw = false;
  input.setRawMode = (v) => { raw = v; };
  input.resume = () => {};
  input.pause = () => {};
  let written = "";
  const output = { write: (s) => { written += s; } };
  const first = promptHidden("Key: ", { input, output });
  input.emit("data", "sk-secret-123\r");
  assert.equal(await first, "sk-secret-123");
  assert.equal(written.includes("sk-secret-123"), false, "typed key is not echoed");
  assert.equal(raw, false, "raw mode is turned off after the answer");
  const second = promptHidden("Key: ", { input, output });
  input.emit("data", "\u0003");
  await assert.rejects(second, /Setup cancelled/);
});
