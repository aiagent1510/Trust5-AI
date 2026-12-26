// Voice, image and video provider catalog: well-formed, searchable, and the
// word "free" only ever returns entries with a real no-cost way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MEDIA_CATALOG, searchMedia, mediaEntry, mediaCount, mediaFreeCount } from "../src/common/media-catalog.js";
import { catalogEntry } from "../src/common/provider-catalog.js";
import { PROVIDER_PRESETS } from "../src/common/constants.js";

test("media catalog is substantial, unique and well-formed", () => {
  assert.ok(MEDIA_CATALOG.length >= 60, `only ${MEDIA_CATALOG.length} entries`);
  const ids = MEDIA_CATALOG.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, "ids must be unique");
  for (const e of MEDIA_CATALOG) {
    assert.ok(e.id && e.name && e.baseUrl && e.endpoint, `missing fields on ${e.id}`);
    assert.ok(["voice", "image", "video"].includes(e.kind), `bad kind on ${e.id}`);
    assert.equal(typeof e.free, "boolean", `bad free flag on ${e.id}`);
    assert.ok(typeof e.freeWhat === "string" && e.freeWhat.length > 5, `missing freeWhat on ${e.id}`);
    assert.ok(typeof e.note === "string" && e.note.length > 10, `missing note on ${e.id}`);
    assert.ok(Array.isArray(e.tags), `missing tags on ${e.id}`);
    if (e.keyUrl) assert.ok(/^https?:\/\//.test(e.keyUrl), `bad keyUrl on ${e.id}`);
  }
  assert.ok(mediaCount("voice") >= 20);
  assert.ok(mediaCount("image") >= 10);
  assert.ok(mediaCount("video") >= 10);
  assert.equal(mediaCount(), MEDIA_CATALOG.length);
});

test("paid entries never say the word free — typing free returns only free entries", () => {
  for (const e of MEDIA_CATALOG) {
    const text = [e.name, e.baseUrl, e.endpoint, e.keyUrl, e.freeWhat, e.note, (e.tags || []).join(" ")].join(" ").toLowerCase();
    if (!e.free) assert.ok(!text.includes("free"), `${e.id} is paid but mentions free`);
  }
  const free = searchMedia("free");
  assert.ok(free.length >= 35, `expected many free entries, got ${free.length}`);
  assert.equal(free.length, mediaFreeCount());
  assert.ok(free.every((e) => e.free), "free search must only return free entries");
  assert.ok(free.every((e, i) => i === 0 || free[i - 1].free), "free entries sort first");
});

test("search narrows by kind, name and free + kind together", () => {
  const voice = searchMedia("voice");
  assert.ok(voice.length >= 20 && voice.every((e) => e.kind === "voice" || (e.tags || []).includes("tts")));
  const freeVideo = searchMedia("free video");
  assert.ok(freeVideo.length >= 2);
  assert.ok(freeVideo.every((e) => e.free && e.kind === "video"));
  assert.ok(searchMedia("openjarvis").some((e) => e.id === "openjarvis"));
  assert.ok(searchMedia("easyvoice").some((e) => e.id === "easyvoice"));
  assert.equal(searchMedia("zzz-no-such-provider").length, 0);
  assert.equal(searchMedia("").length, MEDIA_CATALOG.length);
  assert.equal(mediaEntry("openai-sora").kind, "video");
  assert.equal(mediaEntry("nope"), null);
});

test("OpenJarvis is wired as a local provider preset and catalog entry", () => {
  const entry = catalogEntry("openjarvis");
  assert.ok(entry, "catalog entry missing");
  assert.equal(entry.baseUrl, "http://localhost:8000/v1");
  const preset = PROVIDER_PRESETS.find((p) => p.id === "openjarvis");
  assert.ok(preset, "preset missing");
  assert.equal(preset.baseUrl, "http://localhost:8000/v1");
});
