import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "../src/registry.mjs";
import { routeCandidates, chooseRoute, chatWithFallback } from "../src/router.mjs";

function tempRegistry() {
  const dir = mkdtempSync(join(tmpdir(), "t5reg-"));
  const reg = createRegistry({ filePath: join(dir, "registry.json") });
  return { dir, reg };
}

test("registry deduplicates providers by id or endpoint, models and persists", () => {
  const { dir, reg } = tempRegistry();
  reg.upsertProvider({ id: "openai", name: "OpenAI", kind: "cloud", baseUrl: "https://api.openai.com/v1", models: [{ id: "gpt-x", tools: true, vision: true, contextSize: 128000 }] });
  reg.upsertProvider({ name: "OpenAI renamed", kind: "cloud", baseUrl: "https://api.openai.com/v1/", models: [{ id: "gpt-x" }, { id: "gpt-y" }] });
  assert.equal(reg.listProviders().length, 1);
  assert.equal(reg.getProvider("openai").name, "OpenAI renamed");
  assert.deepEqual(reg.getProvider("openai").models.map((m) => m.id).sort(), ["gpt-x", "gpt-y"]);
  reg.setCredential("openai", { ref: "openai", status: "saved" });
  reg.setHealth("openai", { status: "healthy", latencyMs: 123.4 });
  reg.select("openai", "gpt-x");
  const saved = JSON.parse(readFileSync(join(dir, "registry.json"), "utf8"));
  assert.equal(saved.providers.length, 1);
  assert.equal(saved.providers[0].credentialStatus, "saved");
  assert.equal(saved.providers[0].health.latencyMs, 123);
  assert.equal(saved.selected.modelId, "gpt-x");
  const reg2 = createRegistry({ filePath: join(dir, "registry.json") });
  assert.equal(reg2.selected().modelId, "gpt-x");
  assert.equal(reg2.getProvider("openai").models[0].capabilities.tools, true);
  rmSync(dir, { recursive: true, force: true });
});

test("routing respects capabilities, keys, health, preference and latency", () => {
  const { dir, reg } = tempRegistry();
  reg.ensureLocalProvider({ models: [{ id: "qwen", tools: true, vision: true }] });
  reg.upsertProvider({ id: "openai", name: "OpenAI", kind: "cloud", baseUrl: "https://api.openai.com/v1", models: [{ id: "gpt", tools: true, vision: false }] });
  // No key yet: not a candidate.
  assert.equal(routeCandidates({ registry: reg }).filter((c) => c.providerId === "openai").length, 0);
  reg.setCredential("openai", { ref: "openai", status: "saved" });
  reg.setHealth("openai", { status: "healthy", latencyMs: 50 });
  reg.setHealth("trust5-local", { status: "healthy", latencyMs: 300 });
  assert.equal(chooseRoute({ registry: reg, request: { prefer: "local" } }).providerId, "trust5-local");
  assert.equal(chooseRoute({ registry: reg, request: { prefer: "cloud" } }).providerId, "openai");
  assert.equal(chooseRoute({ registry: reg, request: { needsVision: true } }).providerId, "trust5-local");
  // Selected model must win when it is valid.
  reg.select("openai", "gpt");
  assert.equal(chooseRoute({ registry: reg, request: {} }).modelId, "gpt");
  // An unhealthy provider is pushed behind a healthy one and marked not healthy.
  reg.setHealth("openai", { status: "unhealthy", error: "HTTP 500" });
  const ordered = routeCandidates({ registry: reg, request: {} });
  assert.equal(ordered[0].providerId, "trust5-local");
  assert.equal(ordered[ordered.length - 1].providerId, "openai");
  assert.equal(ordered[ordered.length - 1].healthy, false);
  // Disabled provider is never routed.
  reg.setHealth("openai", { status: "healthy", latencyMs: 50 });
  reg.setEnabled("openai", false);
  assert.equal(routeCandidates({ registry: reg, request: { prefer: "cloud" } }).length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test("fallback moves to the next provider only before text is shown", async () => {
  const { dir, reg } = tempRegistry();
  reg.ensureLocalProvider({ models: [{ id: "qwen", tools: false, vision: false }] });
  reg.upsertProvider({ id: "openai", name: "OpenAI", kind: "cloud", baseUrl: "https://api.openai.com/v1", models: [{ id: "gpt" }] });
  reg.setCredential("openai", { ref: "openai", status: "saved" });
  reg.setHealth("trust5-local", { status: "unhealthy" }); // local is tried last
  const tried = [];
  const result = await chatWithFallback({
    registry: reg,
    send: async (candidate, { onDelta }) => {
      tried.push(candidate.providerId);
      if (candidate.providerId === "openai") throw new Error("quota exceeded");
      onDelta("local ");
      onDelta("answer");
      return { text: "local answer" };
    },
  });
  assert.deepEqual(tried, ["openai", "trust5-local"]);
  assert.equal(result.text, "local answer");
  assert.equal(result.fallbacks.length, 1);

  // A failure after the first delta must not retry and duplicate text.
  const dir2 = mkdtempSync(join(tmpdir(), "t5reg-"));
  const reg2 = createRegistry({ filePath: join(dir2, "registry.json") });
  reg2.upsertProvider({ id: "a", name: "A", kind: "cloud", baseUrl: "https://a.example/v1", credentialStatus: "saved", models: [{ id: "m" }] });
  reg2.upsertProvider({ id: "b", name: "B", kind: "cloud", baseUrl: "https://b.example/v1", credentialStatus: "saved", models: [{ id: "m" }] });
  const attempted = [];
  const chunks = [];
  await assert.rejects(chatWithFallback({
    registry: reg2,
    onDelta: (t) => chunks.push(t),
    send: async (candidate, { onDelta }) => {
      attempted.push(candidate.providerId);
      onDelta("partial ");
      throw new Error("connection reset");
    },
  }), (e) => e.code === "partial_stream");
  assert.equal(attempted.length, 1, "no retry after a partial stream");
  assert.deepEqual(chunks, ["partial "]);

  // No candidates gives a clear error.
  const dir3 = mkdtempSync(join(tmpdir(), "t5reg-"));
  const reg3 = createRegistry({ filePath: join(dir3, "registry.json") });
  await assert.rejects(chatWithFallback({ registry: reg3, send: async () => ({}) }), (e) => e.code === "no_route");
  rmSync(dir, { recursive: true, force: true });
  rmSync(dir2, { recursive: true, force: true });
  rmSync(dir3, { recursive: true, force: true });
});
