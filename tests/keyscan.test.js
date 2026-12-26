// Key scanner tests: extraction from real-world file shapes, provider
// guessing, masking, merging across files, and junk rejection.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractKeyCandidates,
  mergeCandidates,
  maskKey,
  bestProviderFor,
  isScannableName,
} from "../src/common/keyscan.js";

const key = (s) => extractKeyCandidates(s);

test("env-file shape: NAME=value, quoted and bare", () => {
  const text = `
OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz123456
ANTHROPIC_API_KEY="sk-ant-api03-1234567890abcdef1234567890abcdef"
GROQ_API_KEY='gsk_abcdefghij1234567890abcdefghij'
`;
  const got = key(text);
  const map = Object.fromEntries(got.map((c) => [c.providers[0], c]));
  assert.equal(map.openai.varNames[0], "OPENAI_API_KEY");
  assert.equal(map.anthropic.varNames[0], "ANTHROPIC_API_KEY");
  assert.equal(map.groq.varNames[0], "GROQ_API_KEY");
});

test("JSON config shape: api_key field", () => {
  const text = `{ "api_key": "sk-1234567890abcdefghijklmnop", "model": "gpt-x" }`;
  const got = key(text);
  assert.equal(got.length, 1);
  // labelled "api_key" with a generic sk- value: no provider claimed — the
  // UI offers the dropdown so the human picks who it belongs to.
  assert.equal(got[0].providers.length, 0);
});

test("prefix table: distinctive key shapes map to their provider", () => {
  const text = [
    "gsk_zzzzzzzzzzzzzzzzzzzzzzzzzzzz", // groq
    "AIzaSyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", // google
    "sk-or-v1-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", // openrouter
    "sk-teamo-cccccccccccccccccccc", // teamorouter
    "hf_dddddddddddddddddddddddddddddddddddd", // huggingface
    "xai-eeeeeeeeeeeeeeeeeeeeeeeeeeee", // xai
    "github_pat_1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", // github models
  ].join("\n");
  const got = key(text);
  const ids = got.map((c) => c.providers[0]).sort();
  assert.deepEqual(ids, ["github-models", "google", "groq", "huggingface", "openrouter", "teamorouter", "xai"]);
});

test("bare sk- with no env name stays provider-unknown", () => {
  const got = key("token = sk-qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq");
  assert.equal(got.length, 1);
  assert.equal(got[0].providers.length, 0);
});

test("placeholder junk is never a key", () => {
  const text = `
OPENAI_API_KEY=changeme
API_KEY=xxx
SECRET_KEY=your_api_key_here
GITHUB_TOKEN=test
`;
  assert.equal(key(text).length, 0);
});

test("too-short values are rejected", () => {
  assert.equal(key("OPENAI_API_KEY=sk-short").length, 0);
});

test("maskKey hides the middle", () => {
  assert.equal(maskKey("sk-abcdefghij1234"), "sk-a…1234");
  assert.equal(maskKey("short"), "sh…rt");
  assert.ok(!maskKey("sk-abcdefghij1234").includes("efghij"));
});

test("mergeCandidates dedupes across files and keeps sources", () => {
  const v = "sk-abcdefghijklmnopqrstuvwxyz123456";
  const a = key(`OPENAI_API_KEY=${v}`);
  const b = key(`api_key = "${v}"`);
  const merged = mergeCandidates(mergeCandidates([], a, "project/.env"), b, "settings.json");
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].sources, ["project/.env", "settings.json"]);
  assert.equal(merged[0].providers[0], "openai");
});

test("bestProviderFor: prefix beats var-name beats nothing", () => {
  assert.equal(bestProviderFor({ providers: ["groq"], varNames: ["OPENAI_API_KEY"] }), "groq");
  assert.equal(bestProviderFor({ providers: [], varNames: ["GROQ_API_KEY"] }), "groq");
  assert.equal(bestProviderFor({ providers: [], varNames: [] }), null);
  // var names that don't resolve to anything known
  assert.equal(bestProviderFor({ providers: [], varNames: ["MY_APP_TOKEN"] }), null);
});

test("isScannableName accepts dotfiles and config extensions, skips binaries", () => {
  assert.ok(isScannableName(".env"));
  assert.ok(isScannableName(".env.local"), "environment-specific env files hold keys");
  assert.ok(isScannableName(".env.production"));
  assert.ok(isScannableName(".env.development"));
  assert.ok(isScannableName("site/.env.local"), "full paths ending in .env.* are scannable");
  assert.ok(isScannableName(".zshrc"));
  assert.ok(isScannableName("config.json"));
  assert.ok(isScannableName("settings.yaml"));
  assert.ok(isScannableName("credentials.example"));
  assert.ok(!isScannableName("photo.png"));
  assert.ok(!isScannableName("archive.zip"));
  assert.ok(!isScannableName("model.safetensors"));
});

test("placeholder values are ignored but real-looking keys are kept", () => {
  const junk = extractKeyCandidates(
    'OPENAI_API_KEY=your_api_key_here\nX_API_KEY=your-api-key-here\nTOKEN="replace_me_please_1234"\n',
  );
  assert.equal(junk.length, 0, `unexpected placeholder candidates: ${junk.map((c) => c.value).join(", ")}`);
  const real = extractKeyCandidates("OPENAI_KEY=sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789\n");
  assert.equal(real.length, 1);
  assert.deepEqual(real[0].providers, ["openai"]);
});

test("the same key found twice in one file is one candidate", () => {
  const v = "sk-abcdefghijklmnopqrstuvwxyz123456";
  const got = key(`${v}\nOPENAI_API_KEY=${v}`);
  // one value, however many ways it matched (bare token, generic sk- inside
  // the env line, the env line itself) — one candidate, provider attached.
  assert.equal(got.length, 1);
  assert.ok(got[0].hits >= 2);
  assert.deepEqual(got[0].providers, ["openai"]);
});
