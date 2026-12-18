const test = require("node:test");
const assert = require("node:assert/strict");
const { scoutProfiles, freeOptions, isLocalProvider, isFreeTierProvider } = require("../src/services/ai/providerScout.cjs");

test("classifies local providers as local-free and key-free", () => {
    assert.equal(isLocalProvider("ollama"), true);
    assert.equal(isLocalProvider("lmstudio"), true);
    assert.equal(isLocalProvider("openai"), false);
    const entries = scoutProfiles([{ provider: "ollama", model: "gemma4:e4b", name: "Local" }], {});
    assert.equal(entries[0].tier, "local-free");
    assert.equal(entries[0].local, true);
    assert.equal(entries[0].keyNeeded, false);
    assert.equal(entries[0].ready, true);
});

test("classifies free-tier cloud providers and reports key presence without leaking values", () => {
    const entries = scoutProfiles(
        [{ provider: "groq", model: "llama", name: "Groq" }],
        { groq: "test-key" }
    );
    assert.equal(entries[0].tier, "free-tier");
    assert.equal(entries[0].freeTier, true);
    assert.equal(entries[0].keyPresent, true);
    assert.equal(entries[0].ready, true);
    assert.ok(!JSON.stringify(entries).includes("test-key"), "scout output must not include secret values");
});

test("missing required key marks the profile not ready but still reports tier", () => {
    const entries = scoutProfiles([{ provider: "openai", model: "gpt", name: "OpenAI" }], {});
    assert.equal(entries[0].tier, "paid");
    assert.equal(entries[0].keyNeeded, true);
    assert.equal(entries[0].keyPresent, false);
    assert.equal(entries[0].ready, false);
});

test("scout tolerates missing/invalid profiles and empty keys", () => {
    const entries = scoutProfiles(undefined, undefined);
    assert.deepEqual(entries, []);
    const one = scoutProfiles([null, {}, { provider: "gemini", model: "gemini-3.8-flash" }], {});
    assert.equal(one.length, 3);
    assert.equal(one[0].provider, "ollama"); // safe default for local-ish missing provider
    assert.equal(one[1].provider, "ollama"); // missing provider falls back safely
    assert.ok(one[2].tier && one[2].note);
});

test("freeOptions includes local and free-tier providers and never secrets", () => {
    const options = freeOptions();
    const providers = options.map((o) => o.provider);
    for (const expected of ["ollama", "lmstudio", "groq", "gemini", "openrouter", "huggingface"]) {
        assert.ok(providers.includes(expected), "missing free option: " + expected);
    }
    assert.ok(options.every((o) => o.note && o.tier));
    assert.ok(options.some((o) => o.local));
    assert.ok(options.some((o) => o.freeTier));
});