// Bottom-rail icon toggles and the retired Google model fix.
import test from "node:test";
import assert from "node:assert/strict";
import { basePageUrl, isExtensionPageUrl, isRouterDashboardUrl } from "../src/common/rail-toggle.js";
import {
  GOOGLE_RETIRED_MODEL,
  GOOGLE_RETIRED_REPLACEMENT,
  isGoogleAiStudioProvider,
  retiredModelFor,
  retiredModelReplacement,
  upgradeRetiredProviderModels,
} from "../src/common/retired-models.js";
import { applyMigrations } from "../src/background/migrations.js";
import { callModel } from "../src/background/providers.js";
import { catalogEntry } from "../src/common/provider-catalog.js";

test("rail URL matching handles extension pages with hashes and the local router", () => {
  const options = "chrome-extension://abc/src/options/options.html";
  assert.equal(basePageUrl(options + "#sec-scanner"), options);
  assert.equal(isExtensionPageUrl(options + "#sec-scanner", options), true);
  assert.equal(isExtensionPageUrl(options + "?x=1#sec-scanner", options), true);
  assert.equal(isExtensionPageUrl("chrome-extension://abc/src/options/options.html", options), true);
  assert.equal(isExtensionPageUrl("chrome-extension://abc/src/team/team.html", options), false);
  assert.equal(isExtensionPageUrl("https://example.com/", options), false);
  assert.equal(isExtensionPageUrl("", options), false);

  assert.equal(isRouterDashboardUrl("http://127.0.0.1:4000/", "http://127.0.0.1:4000"), true);
  assert.equal(isRouterDashboardUrl("http://localhost:4000/models", "http://127.0.0.1:4000"), true);
  assert.equal(isRouterDashboardUrl("http://127.0.0.1:4000/v1", "http://localhost:4000"), true);
  assert.equal(isRouterDashboardUrl("http://127.0.0.1:4001/", "http://127.0.0.1:4000"), false);
  assert.equal(isRouterDashboardUrl("https://example.com:4000/", "http://127.0.0.1:4000"), false);
  assert.equal(isRouterDashboardUrl("chrome://extensions", "http://127.0.0.1:4000"), false);
  assert.equal(isRouterDashboardUrl("", "http://127.0.0.1:4000"), false);
});

test("Google gemini-2.5-flash is mapped to the replacement Google recommends", () => {
  assert.equal(GOOGLE_RETIRED_MODEL, "gemini-2.5-flash");
  assert.equal(GOOGLE_RETIRED_REPLACEMENT, "gemini-3.5-flash-lite");
  assert.equal(retiredModelReplacement("gemini-2.5-flash"), "gemini-3.5-flash-lite");
  assert.equal(retiredModelReplacement("models/gemini-2.5-flash"), "gemini-3.5-flash-lite");
  assert.equal(retiredModelReplacement("gemini-2.5-flash-preview-tts"), "");
  assert.equal(retiredModelReplacement("gemini-2.5-pro"), "");
  const google = { catalogId: "google", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" };
  const other = { catalogId: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model: "gemini-2.5-flash" };
  assert.equal(isGoogleAiStudioProvider(google), true);
  assert.equal(isGoogleAiStudioProvider({ presetId: "google" }), true);
  assert.equal(isGoogleAiStudioProvider({ name: "Google AI Studio (Gemini)" }), true);
  assert.equal(isGoogleAiStudioProvider(other), false);
  assert.equal(retiredModelFor(google, "gemini-2.5-flash"), "gemini-3.5-flash-lite");
  assert.equal(retiredModelFor(other, "gemini-2.5-flash"), "");
  assert.equal(catalogEntry("google").defaultModel, "gemini-3.5-flash-lite");
});

test("upgrade moves saved Google cards, model lists, active model and profiles once", () => {
  const config = {
    activeProviderId: "g",
    activeModel: "gemini-2.5-flash",
    providers: [
      {
        id: "g",
        catalogId: "google",
        name: "Google AI Studio (Gemini)",
        type: "openai",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        model: "gemini-2.5-flash",
        models: ["gemini-2.5-flash", "gemini-2.5-pro", "models/gemini-2.5-flash"],
      },
      { id: "o", catalogId: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "gemini-2.5-flash", models: ["gemini-2.5-flash"] },
    ],
    agentProfiles: {
      research: { providerId: "g", model: "gemini-2.5-flash" },
      coding: { providerId: "o", model: "gemini-2.5-flash" },
    },
  };
  const out = upgradeRetiredProviderModels(config);
  assert.equal(out.changed, true);
  assert.equal(config.providers[0].model, "gemini-3.5-flash-lite");
  assert.deepEqual(config.providers[0].models, ["gemini-3.5-flash-lite", "gemini-2.5-pro"]);
  assert.equal(config.activeModel, "gemini-3.5-flash-lite");
  assert.equal(config.agentProfiles.research.model, "gemini-3.5-flash-lite");
  assert.equal(config.providers[1].model, "gemini-2.5-flash", "other hosts are left alone");
  assert.deepEqual(config.providers[1].models, ["gemini-2.5-flash"]);
  assert.equal(config.agentProfiles.coding.model, "gemini-2.5-flash");
  const again = upgradeRetiredProviderModels(config);
  assert.equal(again.changed, false);

  // The startup migration records its marker and runs once.
  const old = {
    activeProviderId: "g",
    activeModel: "gemini-2.5-flash",
    providers: [
      {
        id: "g",
        catalogId: "google",
        name: "Google AI Studio (Gemini)",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        model: "gemini-2.5-flash",
      },
    ],
  };
  const first = applyMigrations(old);
  assert.equal(first.config.providers[0].model, "gemini-3.5-flash-lite");
  assert.equal(first.config.activeModel, "gemini-3.5-flash-lite");
  assert.equal(first.config.migrations.geminiFlashV1, true);
  first.config.providers[0].model = "gemini-2.5-flash";
  const second = applyMigrations(first.config);
  assert.equal(second.changed, false, "a later startup never undoes the user's model choice");
  assert.equal(second.config.providers[0].model, "gemini-2.5-flash");
});

test("callModel sends the new Google model even when an old model id is still selected", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  const sse = () => {
    const body = `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return sse();
    };
    const google = {
      id: "g",
      catalogId: "google",
      name: "Google AI Studio (Gemini)",
      type: "openai",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "test-key",
      model: "gemini-2.5-flash",
    };
    const res = await callModel(google, { model: "gemini-2.5-flash", messages: [{ role: "user", content: "hi" }] });
    assert.equal(res.content, "ok");
    assert.equal(JSON.parse(calls[0].init.body).model, "gemini-3.5-flash-lite");
    assert.match(calls[0].url, /generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions$/);

    const other = {
      id: "o",
      catalogId: "openrouter",
      name: "OpenRouter",
      type: "openai",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "test-key",
      model: "gemini-2.5-flash",
    };
    await callModel(other, { model: "gemini-2.5-flash", messages: [{ role: "user", content: "hi" }] });
    assert.equal(JSON.parse(calls[1].init.body).model, "gemini-2.5-flash");
  } finally {
    globalThis.fetch = realFetch;
  }
});
