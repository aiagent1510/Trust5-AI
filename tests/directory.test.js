// The Free API Directory — search, shaping, and honesty of the dataset.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  FREE_API_DIRECTORY,
  searchDirectory,
  formatDirectoryHits,
  directoryCount,
} from "../src/common/free-api-directory.js";

test("the directory is substantial, unique, and well-formed", () => {
  assert.ok(FREE_API_DIRECTORY.length >= 50, `expected 50+ entries, got ${FREE_API_DIRECTORY.length}`);
  const ids = new Set(FREE_API_DIRECTORY.map((d) => d.id));
  assert.equal(ids.size, FREE_API_DIRECTORY.length, "ids must be unique");
  const categories = new Set(["ai", "weather", "geo", "finance", "data", "search", "tools", "media", "infra"]);
  for (const d of FREE_API_DIRECTORY) {
    assert.ok(categories.has(d.category), `bad category on ${d.id}`);
    assert.ok(typeof d.name === "string" && d.name.length > 1, `bad name on ${d.id}`);
    assert.ok(/^https?:\/\//.test(d.api) || d.api.includes("/"), `api should look like an endpoint: ${d.id}`);
    assert.ok(d.freeWhat.length > 20, `freeWhat too thin on ${d.id}`);
    assert.equal(typeof d.keyless, "boolean");
    if (!d.keyless) assert.ok(/^https?:\/\//.test(d.signupUrl), `keyed entry ${d.id} needs a signupUrl`);
  }
  // the point of the whole thing: keyless endpoints exist
  assert.ok(FREE_API_DIRECTORY.filter((d) => d.keyless).length >= 15);
});

test("searchDirectory: terms AND-match, keyless sort first", () => {
  const keyless = searchDirectory("keyless");
  assert.ok(keyless.length >= 10);
  assert.ok(keyless.every((d) => d.keyless), "keyless search must only return keyless entries");
  const firstBad = keyless.findIndex((d) => !d.keyless);
  assert.equal(firstBad, -1);

  const weather = searchDirectory("weather");
  assert.ok(weather.some((d) => d.id === "open-meteo"));
  assert.ok(weather.length >= 3);

  const ai = searchDirectory("free llm");
  assert.ok(ai.some((d) => d.id === "groq" || d.id === "gemini"));

  assert.equal(searchDirectory("zzz-no-such-term-xyz").length, 0);
  assert.equal(searchDirectory("").length, FREE_API_DIRECTORY.length);
  assert.equal(directoryCount(), FREE_API_DIRECTORY.length);
});

test("formatDirectoryHits renders the tool result the model reads", () => {
  const text = formatDirectoryHits(searchDirectory("open-meteo"));
  assert.ok(text.includes("DIRECTORY: Open-Meteo"));
  assert.ok(text.includes("[NO KEY NEEDED]"));
  assert.ok(text.includes("https://api.open-meteo.com"));
  assert.ok(formatDirectoryHits([]).includes("no matches"));
});
