// Chat model choice: key scans must not pick TTS, image or embedding models,
// and an old provider card saved with one must be repaired on startup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatModels, isChatModel, pickChatModel } from "../src/common/chat-model.js";
import { addWorkingKeysToProviders } from "../src/common/key-pool.js";
import { applyMigrations } from "../src/background/migrations.js";

test("isChatModel rejects TTS, audio, image and embedding models", () => {
  for (const id of [
    "gemini-2.5-flash-preview-tts",
    "models/gemini-2.5-pro-preview-tts",
    "tts-1",
    "gpt-4o-mini-tts",
    "text-embedding-3-small",
    "gemini-embedding-001",
    "imagen-4.0-generate-001",
    "gemini-2.5-flash-image-preview",
    "whisper-1",
    "veo-3.0-generate-preview",
  ]) {
    assert.equal(isChatModel(id), false, id);
  }
  for (const id of ["gemini-2.5-flash", "gemini-2.5-pro", "gpt-4o-mini", "llama-3.3-70b-versatile", "deepseek-chat"]) {
    assert.equal(isChatModel(id), true, id);
  }
  assert.equal(isChatModel(""), false);
});

test("pickChatModel prefers a chat catalog default, else the best listed chat model", () => {
  assert.equal(pickChatModel(["gemini-2.5-flash-preview-tts", "gemini-2.5-flash"], "gemini-2.5-flash"), "gemini-2.5-flash");
  assert.equal(pickChatModel(["gemini-2.5-flash-preview-tts", "gemini-2.5-pro", "gemini-2.5-flash"]), "gemini-2.5-flash");
  assert.equal(pickChatModel(["gemini-2.5-flash-preview-tts"], "gemini-2.5-flash-preview-tts"), "");
  assert.deepEqual(chatModels(["gemini-2.5-flash-preview-tts", "gemini-2.5-flash"]), ["gemini-2.5-flash"]);
});

test("a scanned provider card never gets a TTS model, and an old TTS card is repaired", () => {
  const catalog = {
    google: {
      id: "google",
      name: "Google AI Studio (Gemini)",
      type: "openai",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      defaultModel: "gemini-3.5-flash-lite",
    },
  };
  const working = [
    {
      value: "AIza-test-key",
      providerTested: "google",
      models: ["gemini-2.5-flash-preview-tts", "text-embedding-3-small", "gemini-2.5-pro"],
    },
  ];
  const first = addWorkingKeysToProviders([], working, { catalogFor: (id) => catalog[id] || null, newId: () => "g1" });
  assert.equal(first.providers[0].model, "gemini-3.5-flash-lite");
  assert.deepEqual(first.providers[0].models, ["gemini-2.5-pro"]);

  const old = {
    activeProviderId: "g1",
    activeModel: "gemini-2.5-flash-preview-tts",
    providers: [
      {
        id: "g1",
        catalogId: "google",
        name: "Google AI Studio (Gemini)",
        type: "openai",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        apiKey: "AIza-test-key",
        model: "gemini-2.5-flash-preview-tts",
        models: ["gemini-2.5-flash-preview-tts", "gemini-2.5-pro"],
      },
    ],
  };
  const repaired = applyMigrations(old);
  assert.equal(repaired.changed, true);
  assert.equal(repaired.config.providers[0].model, "gemini-3.5-flash-lite");
  assert.equal(repaired.config.activeModel, "gemini-3.5-flash-lite");
  const again = applyMigrations(repaired.config);
  assert.equal(again.changed, false);
});
