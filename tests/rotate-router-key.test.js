// Router key rotation, helper start lock and log size limits.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  acquireStartLock,
  capLogFile,
  MAX_LOG_BYTES,
  parseEnvFile,
} from "../tools/start-local-ai.mjs";
import { generateRouterKey, rotateRouterKey } from "../tools/rotate-router-key.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "trust5-key-rotate-"));

test("generateRouterKey makes a router-style key", () => {
  const key = generateRouterKey(() => Buffer.alloc(20, 0xab));
  assert.equal(key, `fllm-${"ab".repeat(20)}`);
  assert.match(generateRouterKey(), /^fllm-[a-f0-9]{40}$/);
});

test("rotateRouterKey changes .env, router config and the extension key file without returning the key", () => {
  const dir = tmp();
  const home = path.join(dir, "ffhome");
  const oldKey = "fllm-old-key-12345678";
  fs.writeFileSync(path.join(dir, ".env"), `# keep this comment\nFREE_LLM_ROUTER_API_KEY=${oldKey}\nAIMLAPI_API_KEY=aiml-test-key-12345678\n`);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ api_key: oldKey, port: 4000, providers: { bazaarlink: { keys: ["keep"] } } }));
  fs.mkdirSync(path.join(dir, "src", "common"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "common", "builtin-key.json"), JSON.stringify({ apiKey: oldKey, aimlapiKey: "old" }));

  const res = rotateRouterKey(dir, { FREE_LLM_HOME: home, AIMLAPI_API_KEY: "aiml-test-key-12345678" }, { generate: () => "fllm-new-key-abcdefgh" });
  assert.equal(res.changedEnv, true);
  assert.equal(res.changedConfig, true);
  assert.equal(res.changedKeyFile, true);

  const envText = fs.readFileSync(path.join(dir, ".env"), "utf8");
  assert.match(envText, /# keep this comment/);
  assert.equal(parseEnvFile(envText).FREE_LLM_ROUTER_API_KEY, "fllm-new-key-abcdefgh");
  assert.equal(envText.includes(oldKey), false);
  assert.equal(parseEnvFile(envText).AIMLAPI_API_KEY, "aiml-test-key-12345678");

  const cfg = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
  assert.equal(cfg.api_key, "fllm-new-key-abcdefgh");
  assert.deepEqual(cfg.providers.bazaarlink.keys, ["keep"]);

  const keyFile = JSON.parse(fs.readFileSync(path.join(dir, "src", "common", "builtin-key.json"), "utf8"));
  assert.equal(keyFile.apiKey, "fllm-new-key-abcdefgh");
  assert.equal(keyFile.aimlapiKey, "aiml-test-key-12345678");

  assert.equal(JSON.stringify(res).includes("fllm-new-key-abcdefgh"), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("acquireStartLock blocks a second start and frees the lock on release or stale pid", () => {
  const dir = tmp();
  const first = acquireStartLock(dir);
  assert.equal(first.acquired, true);
  assert.equal(fs.existsSync(path.join(dir, ".service-data", "local-ai.lock")), true);
  const second = acquireStartLock(dir, { pid: process.pid + 1 });
  assert.equal(second.acquired, false);
  assert.equal(second.holder, process.pid);
  first.release();
  assert.equal(fs.existsSync(path.join(dir, ".service-data", "local-ai.lock")), false);

  // A lock left behind by a dead process is taken over.
  fs.writeFileSync(path.join(dir, ".service-data", "local-ai.lock"), JSON.stringify({ pid: 999999 }));
  const stale = acquireStartLock(dir, { pid: process.pid + 2, pidAliveImpl: () => false });
  assert.equal(stale.acquired, true);
  stale.release();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("capLogFile moves a full log to .1 and keeps a new file free", () => {
  const dir = tmp();
  const file = path.join(dir, "local-ai.log");
  assert.equal(capLogFile(file, 10), false, "missing log does nothing");
  fs.writeFileSync(file, "x".repeat(20));
  assert.equal(capLogFile(file, 10), true);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(`${file}.1`, "utf8").length, 20);
  fs.writeFileSync(file, "small");
  assert.equal(capLogFile(file, 10), false);
  assert.equal(MAX_LOG_BYTES >= 1024 * 1024, true);
  fs.rmSync(dir, { recursive: true, force: true });
});
