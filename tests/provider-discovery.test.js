// Tests for provider auto-discovery (common/provider-discovery.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  KNOWN_LOCAL_ENDPOINTS,
  DEFAULT_PROBE_TIMEOUT_MS,
  discoverFromUrl,
  normalizeBaseUrl,
  modelListRequest,
  mergeDiscovered,
} from "../src/common/provider-discovery.js";

test("discovery: known local servers by port", () => {
  const ollama = discoverFromUrl("http://localhost:11434");
  assert.equal(ollama.id, "ollama");
  assert.equal(ollama.name, "Ollama");
  assert.equal(ollama.type, "openai");
  assert.equal(ollama.baseUrl, "http://localhost:11434/v1");
  assert.equal(ollama.kind, "local");
  assert.equal(ollama.modelsPath, "/models");
  assert.equal(ollama.needsKey, false);
  assert.equal(ollama.confident, true);
  assert.ok(ollama.probes.includes("http://localhost:11434/v1/models"));
  assert.ok(ollama.probes.includes("http://localhost:11434/api/tags"), "native Ollama tags probe");

  // Pasted full endpoint or bare host:port, and localhost without scheme.
  for (const input of [
    "localhost:11434",
    "http://localhost:11434/v1/chat/completions",
    "http://127.0.0.1:11434/v1/models",
    "http://[::1]:11434/",
    "192.168.1.50:11434",
    "http://my-box.local:11434/v1",
  ]) {
    const d = discoverFromUrl(input);
    assert.ok(d, input);
    assert.equal(d.id, "ollama", input);
    assert.match(d.baseUrl, /\/v1$/, input);
    assert.equal(d.needsKey, false, input);
  }

  const lm = discoverFromUrl("http://localhost:1234");
  assert.equal(lm.id, "lmstudio");
  assert.equal(lm.baseUrl, "http://localhost:1234/v1");
  assert.equal(discoverFromUrl("http://localhost:11434/").baseUrl, "http://localhost:11434/v1");

  assert.ok(Array.isArray(KNOWN_LOCAL_ENDPOINTS));
  assert.ok(KNOWN_LOCAL_ENDPOINTS.some((e) => e.id === "vllm" && e.port === 8000));
});

test("discovery: unknown local port is a low-confidence local guess", () => {
  const d = discoverFromUrl("http://localhost:9999");
  assert.equal(d.kind, "local");
  assert.equal(d.needsKey, false);
  assert.equal(d.confident, false);
  assert.equal(d.id, "local-9999");
  assert.equal(d.baseUrl, "http://localhost:9999/v1");
  assert.match(d.name, /Local server on localhost:9999/);
  assert.ok(d.probes.includes("http://localhost:9999/v1/models"));
  assert.ok(d.probes.includes("http://localhost:9999/models"));
  assert.match(d.note, /guesses/i);
});

test("discovery: hosted providers recognised by hostname", () => {
  const openai = discoverFromUrl("https://api.openai.com");
  assert.equal(openai.id, "openai");
  assert.equal(openai.baseUrl, "https://api.openai.com/v1");
  assert.equal(openai.kind, "hosted");
  assert.equal(openai.needsKey, true);
  assert.equal(openai.confident, true);
  assert.deepEqual(openai.probes, ["https://api.openai.com/v1/models"]);

  assert.equal(discoverFromUrl("https://api.openai.com/v1/chat/completions").baseUrl, "https://api.openai.com/v1");

  const anthropic = discoverFromUrl("https://api.anthropic.com/v1/messages");
  assert.equal(anthropic.id, "anthropic");
  assert.equal(anthropic.type, "anthropic");
  assert.equal(anthropic.baseUrl, "https://api.anthropic.com/v1");
  assert.equal(anthropic.modelsPath, "/models");

  assert.equal(discoverFromUrl("https://openrouter.ai/api/v1").baseUrl, "https://openrouter.ai/api/v1");
  assert.equal(discoverFromUrl("https://openrouter.ai").baseUrl, "https://openrouter.ai/api/v1");
  assert.equal(discoverFromUrl("https://api.groq.com/openai/v1").baseUrl, "https://api.groq.com/openai/v1");
  assert.equal(discoverFromUrl("https://api.groq.com/openai/v1/chat/completions").baseUrl, "https://api.groq.com/openai/v1");
  assert.equal(discoverFromUrl("https://generativelanguage.googleapis.com").baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
  assert.equal(discoverFromUrl("https://API.OpenAI.com/v1/").id, "openai", "host matching is case-insensitive");
});

test("discovery: unknown host and invalid input", () => {
  const custom = discoverFromUrl("https://llm.my-proxy.example");
  assert.equal(custom.kind, "custom");
  assert.equal(custom.confident, false);
  assert.equal(custom.needsKey, true);
  assert.equal(custom.type, "openai");
  assert.equal(custom.baseUrl, "https://llm.my-proxy.example/v1");
  assert.equal(custom.id, "custom-llm-my-proxy-example");
  assert.deepEqual(custom.probes, ["https://llm.my-proxy.example/v1/models", "https://llm.my-proxy.example/models"]);

  const withPath = discoverFromUrl("https://gateway.example.com/openai/v2/chat/completions");
  assert.equal(withPath.baseUrl, "https://gateway.example.com/openai/v2");
  assert.equal(withPath.id, "custom-gateway-example-com");

  // Credentials in a pasted URL are stripped, never kept in the provider.
  const creds = discoverFromUrl("http://user:secretpass@localhost:11434");
  assert.equal(creds.baseUrl, "http://localhost:11434/v1");
  assert.ok(!JSON.stringify(creds).includes("secretpass"));

  assert.equal(discoverFromUrl(""), null);
  assert.equal(discoverFromUrl(null), null);
  assert.equal(discoverFromUrl("ftp://example.com"), null);
  assert.equal(discoverFromUrl("http://"), null);
  assert.equal(discoverFromUrl(42), null);
});

test("discovery: model list request and timeout", () => {
  assert.equal(DEFAULT_PROBE_TIMEOUT_MS, 2500);
  const openai = discoverFromUrl("https://api.openai.com");
  const req = modelListRequest(openai, "sk-test");
  assert.deepEqual(req, {
    url: "https://api.openai.com/v1/models",
    headers: { authorization: "Bearer sk-test" },
    timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
  });
  assert.deepEqual(modelListRequest(openai, "").headers, {});

  const claude = modelListRequest(discoverFromUrl("https://api.anthropic.com"), "k");
  assert.equal(claude.url, "https://api.anthropic.com/v1/models");
  assert.equal(claude.headers["x-api-key"], "k");
  assert.equal(claude.headers["anthropic-version"], "2023-06-01");

  const local = modelListRequest(discoverFromUrl("http://localhost:11434"), "");
  assert.equal(local.url, "http://localhost:11434/v1/models");
  assert.deepEqual(local.headers, {});
});

test("discovery: merge adds providers, dedupes by base URL, never overwrites", () => {
  const existing = [
    { id: "openai", name: "My OpenAI", type: "openai", baseUrl: "https://api.openai.com/v1/", apiKey: "keep-me", model: "gpt-4o" },
    { id: "ollama", name: "My Ollama", type: "openai", baseUrl: "http://localhost:11434/v1", apiKey: "", model: "llama3" },
  ];
  const openai = discoverFromUrl("https://api.openai.com/v1");
  const ollama = discoverFromUrl("http://localhost:11434");
  const lm = discoverFromUrl("http://localhost:1234");
  const dupLm = discoverFromUrl("http://localhost:1234/v1/");
  const res = mergeDiscovered(existing, [openai, ollama, lm, dupLm, { baseUrl: "" }, null]);

  assert.equal(res.providers.length, 3);
  assert.deepEqual(res.providers.slice(0, 2), existing, "existing providers untouched, in order");
  assert.equal(res.providers[0].apiKey, "keep-me");
  assert.equal(res.providers[0].name, "My OpenAI");

  assert.equal(res.added.length, 1);
  const added = res.added[0];
  assert.equal(added.name, "LM Studio");
  assert.equal(added.baseUrl, "http://localhost:1234/v1");
  assert.equal(added.type, "openai");
  assert.equal(added.apiKey, "");
  assert.deepEqual(added.models, []);
  assert.equal(added.model, "");

  assert.deepEqual(res.skipped.map((s) => s.reason), ["duplicate", "duplicate", "duplicate", "invalid"]);
  assert.equal(existing.length, 2, "input array not mutated");
});

test("discovery: merge resolves id collisions and handles a single found object", () => {
  const existing = [{ id: "ollama", name: "Taken id", type: "openai", baseUrl: "http://other-host:1/v1" }];
  const res = mergeDiscovered(existing, discoverFromUrl("http://localhost:11434"));
  assert.equal(res.added.length, 1);
  assert.equal(res.added[0].id, "ollama-2");

  const third = mergeDiscovered(res.providers, discoverFromUrl("http://127.0.0.1:1234"));
  assert.equal(third.added.length, 1);
  assert.equal(third.providers.length, 3);

  assert.deepEqual(mergeDiscovered(null, null).providers, []);
  assert.equal(normalizeBaseUrl("HTTPS://API.OpenAI.com/v1/"), "https://api.openai.com/v1");
  assert.equal(normalizeBaseUrl("ftp://x"), "");
  assert.equal(normalizeBaseUrl(""), "");
});
