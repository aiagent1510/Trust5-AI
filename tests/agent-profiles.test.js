// Tests for per-agent model profiles (common/agent-profiles.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AGENT_PROFILE_DEFS,
  defaultAgentProfiles,
  normalizeAgentProfiles,
  selectableModels,
  resolveAgentProfile,
} from "../src/common/agent-profiles.js";

const providers = [
  { id: "p1", name: "Provider One", type: "openai", baseUrl: "https://one.test/v1", apiKey: "k1", model: "model-a", models: ["model-a", "model-b"] },
  { id: "p2", name: "Provider Two", type: "anthropic", baseUrl: "https://two.test/v1", apiKey: "k2", model: "claude-x", models: [] },
];

test("default profiles cover coding, research and vision as unset", () => {
  assert.deepEqual(AGENT_PROFILE_DEFS.map((d) => d.id), ["coding", "research", "vision"]);
  const d = defaultAgentProfiles();
  for (const id of ["coding", "research", "vision"]) {
    assert.deepEqual(d[id], { providerId: "", model: "" });
  }
});

test("normalizeAgentProfiles tolerates old, partial or junk data", () => {
  const out = normalizeAgentProfiles({
    coding: { providerId: "p1", model: "  model-a  " },
    research: "nope",
    vision: { providerId: 7, model: null },
    extra: { providerId: "p2", model: "x" },
  });
  assert.deepEqual(out.coding, { providerId: "p1", model: "model-a" });
  assert.deepEqual(out.research, { providerId: "", model: "" });
  assert.deepEqual(out.vision, { providerId: "", model: "" });
  assert.equal(out.extra, undefined);
  assert.deepEqual(normalizeAgentProfiles(null), defaultAgentProfiles());
});

test("selectableModels lists only that provider's chosen and fetched models", () => {
  assert.deepEqual(selectableModels(providers[0]), ["model-a", "model-b"]);
  assert.deepEqual(selectableModels(providers[1]), ["claude-x"]);
  assert.deepEqual(selectableModels(null), []);
  assert.deepEqual(
    selectableModels({ model: " m1 ", models: ["m1", "m2", "", null, "m2"] }),
    ["m1", "m2"],
  );
});

test("resolveAgentProfile returns the configured provider and model", () => {
  const config = {
    providers,
    agentProfiles: {
      coding: { providerId: "p1", model: "model-b" },
      research: { providerId: "p2", model: "claude-x" },
      vision: { providerId: "p1", model: "model-a" },
    },
  };
  const coding = resolveAgentProfile(config, "coding");
  assert.equal(coding.id, "coding");
  assert.equal(coding.name, "Coding");
  assert.equal(coding.provider.id, "p1");
  assert.equal(coding.model, "model-b");
  assert.equal(resolveAgentProfile(config, "research").model, "claude-x");
  assert.equal(resolveAgentProfile(config, "vision").provider.id, "p1");
});

test("resolveAgentProfile refuses unset, deleted-provider and non-configured-model profiles", () => {
  const base = { providers };
  assert.equal(resolveAgentProfile(base, "coding"), null);
  assert.equal(resolveAgentProfile(base, "unknown"), null);
  assert.equal(
    resolveAgentProfile({ providers, agentProfiles: { coding: { providerId: "p1", model: "" } } }, "coding"),
    null,
  );
  assert.equal(
    resolveAgentProfile({ providers, agentProfiles: { coding: { providerId: "gone", model: "model-a" } } }, "coding"),
    null,
  );
  assert.equal(
    resolveAgentProfile({ providers, agentProfiles: { coding: { providerId: "p1", model: "not-a-model" } } }, "coding"),
    null,
  );
  // A model that belongs to another provider is not allowed through either.
  assert.equal(
    resolveAgentProfile({ providers, agentProfiles: { coding: { providerId: "p2", model: "model-a" } } }, "coding"),
    null,
  );
  // Configs saved before profiles existed simply resolve to null.
  assert.equal(resolveAgentProfile({ providers }, "vision"), null);
});
