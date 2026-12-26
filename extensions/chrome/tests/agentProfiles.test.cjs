"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const agentProfiles = require("../src/services/ai/agentProfiles.cjs");
const modelProfiles = require("../src/services/ai/modelProfiles.cjs");

const profiles = [
    { ...modelProfiles.createModelProfile("ollama", "p-local", "Local model"), model: "gemma4:e4b" },
    { ...modelProfiles.createModelProfile("groq", "p-fast", "Fast cloud"), model: "llama-3.3-70b-versatile" },
];

test("role profiles default to the active profile and tolerate junk", () => {
    const defaults = agentProfiles.defaultAgentProfiles();
    assert.deepEqual(Object.keys(defaults).sort(), ["coding", "research", "vision"]);
    assert.equal(defaults.coding.profileId, "");
    const cleaned = agentProfiles.normalizeAgentProfiles({ coding: { profileId: " p-fast " }, research: "bad", vision: { profileId: 42 } });
    assert.deepEqual(cleaned, { coding: { profileId: "p-fast" }, research: { profileId: "" }, vision: { profileId: "" } });
    assert.deepEqual(agentProfiles.normalizeAgentProfiles(null), defaults);
});

test("a role resolves only to a saved valid model profile", () => {
    const settings = { modelProfiles: profiles, agentProfiles: { coding: { profileId: "p-fast" }, research: { profileId: "gone" }, vision: { profileId: "" } } };
    const coding = agentProfiles.resolveAgentProfile(settings, "coding");
    assert.equal(coding.profileId, "p-fast");
    assert.equal(coding.model, "llama-3.3-70b-versatile");
    assert.equal(coding.provider, "groq");
    assert.equal(agentProfiles.resolveAgentProfile(settings, "research"), null);
    assert.equal(agentProfiles.resolveAgentProfile(settings, "vision"), null);
    assert.equal(agentProfiles.resolveAgentProfile(settings, "unknown"), null);
    assert.equal(agentProfiles.assignableProfiles([{ bad: true }, ...profiles]).length, 2);
});

test("unset or invalid roles fall back to the active model profile", () => {
    const settings = { modelProfiles: profiles, agentProfiles: { coding: { profileId: "p-fast" }, research: { profileId: "" }, vision: { profileId: "gone" } } };
    const active = { id: "p-local", name: "Local model", provider: "ollama", model: "gemma4:e4b" };
    assert.equal(agentProfiles.effectiveProfileForRole(settings, "coding", active).fallback, false);
    const research = agentProfiles.effectiveProfileForRole(settings, "research", active);
    assert.equal(research.fallback, true);
    assert.equal(research.id, "p-local");
    assert.equal(agentProfiles.effectiveProfileForRole(settings, "vision", active).fallback, true);
    assert.equal(agentProfiles.effectiveProfileForRole(settings, "coding", null).profileId, "p-fast");
    assert.equal(agentProfiles.effectiveProfileForRole({ modelProfiles: [], agentProfiles: {} }, "coding", null), null);
});
