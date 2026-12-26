// Tests for background/imagegen.js — the pure parts (request building and
// response parsing); the fetch wrapper is exercised only in the browser.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  IMAGE_SIZES,
  clampPrompt,
  clampSize,
  buildImageRequest,
  parseImageResponse,
} from "../src/background/imagegen.js";

test("clampSize accepts known sizes, defaults square", () => {
  assert.equal(clampSize("1536x1024"), "1536x1024");
  assert.equal(clampSize(undefined), "1024x1024");
  assert.equal(clampSize("9999x1"), "1024x1024");
});

test("clampPrompt trims and caps at 1000 chars", () => {
  assert.equal(clampPrompt("  draw a cat  "), "draw a cat");
  assert.equal(clampPrompt(null), "");
  assert.equal(clampPrompt("x".repeat(1200)).length, 1000);
});

test("buildImageRequest posts to the provider's images endpoint", () => {
  const req = buildImageRequest({ baseUrl: "https://api.openai.com/v1/", apiKey: "sk-1", model: "gpt-image-1", prompt: "a cat", size: "1024x1536" });
  assert.equal(req.url, "https://api.openai.com/v1/images/generations");
  assert.equal(req.method, "POST");
  assert.equal(req.headers.Authorization, "Bearer sk-1");
  const body = JSON.parse(req.body);
  assert.equal(body.model, "gpt-image-1");
  assert.equal(body.prompt, "a cat");
  assert.equal(body.n, 1);
  assert.equal(body.size, "1024x1536");
});

test("buildImageRequest defaults the size", () => {
  const req = buildImageRequest({ baseUrl: "https://api.openai.com/v1", apiKey: "k", model: "m", prompt: "p", size: "bogus" });
  assert.equal(JSON.parse(req.body).size, "1024x1024");
});

test("parseImageResponse reads b64_json into a data URL", () => {
  const out = parseImageResponse({ data: [{ b64_json: "QUJD" }] });
  assert.deepEqual(out, { dataUrl: "data:image/png;base64,QUJD" });
  // whitespace inside the base64 is tolerated
  const out2 = parseImageResponse({ data: [{ b64_json: "QUJ D\nC" }] });
  assert.deepEqual(out2, { dataUrl: "data:image/png;base64,QUJDC" });
});

test("parseImageResponse reads a hosted url", () => {
  const out = parseImageResponse({ data: [{ url: "https://oaidalle.example/png.png" }] });
  assert.deepEqual(out, { url: "https://oaidalle.example/png.png" });
});

test("parseImageResponse rejects junk", () => {
  assert.equal(parseImageResponse({}), null);
  assert.equal(parseImageResponse({ data: [] }), null);
  assert.equal(parseImageResponse({ data: [{}] }), null);
  assert.equal(parseImageResponse({ data: [{ url: "javascript:alert(1)" }] }), null);
});

test("the size list has an entry for square, wide and tall", () => {
  assert.ok(IMAGE_SIZES.includes("1024x1024"));
  assert.ok(IMAGE_SIZES.includes("1536x1024"));
  assert.ok(IMAGE_SIZES.includes("1024x1536"));
});
