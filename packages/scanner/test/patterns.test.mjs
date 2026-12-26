import test from "node:test";
import assert from "node:assert/strict";
import { extractCandidates, collectUnmatchedTokens, shannonEntropy, isBlockedValue, redactKeyValues } from "../src/patterns.js";
import { decodeBuffer } from "../src/encoding.js";
import { hashKey } from "../../vault/src/vault.mjs";
import { FAKE_OPENAI, FAKE_ANTHROPIC, FAKE_OPENROUTER, FAKE_GOOGLE, FAKE_STRIPE } from "./helpers.mjs";

test("all five provider patterns match positive keys without overlap", () => {
  const text = [
    `ANTHROPIC_API_KEY=${FAKE_ANTHROPIC}`,
    `OPENROUTER_API_KEY=${FAKE_OPENROUTER}`,
    `STRIPE_SECRET_KEY=${FAKE_STRIPE}`,
    `GEMINI_API_KEY=${FAKE_GOOGLE}`,
    `OPENAI_API_KEY=${FAKE_OPENAI}`,
  ].join("\n");
  const found = extractCandidates(text);
  const byProvider = new Map(found.map((c) => [c.provider, c]));
  assert.deepEqual([...byProvider.keys()].sort(), ["anthropic", "google", "openai", "openrouter", "stripe"]);
  assert.equal(byProvider.get("anthropic").value, FAKE_ANTHROPIC);
  assert.equal(byProvider.get("openai").value, FAKE_OPENAI);
  assert.equal(found.length, 5, "no key is reported under two providers");
  assert.ok(found.every((c) => c.lowConfidence === false));
  for (const c of found) assert.ok(shannonEntropy(c.value) >= 3.5);
});

test("false-positive filters reject examples, repeated values and short matches", () => {
  assert.equal(isBlockedValue("sk-test-abcdefghijklmnopqrstuvwx"), true);
  assert.equal(isBlockedValue("sk-example-abcdefghijklmnopqrstuvwx"), true);
  assert.equal(isBlockedValue("sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx"), true);
  assert.equal(isBlockedValue("sk-..."), true);
  assert.equal(isBlockedValue("AIzaSyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), true);
  assert.equal(isBlockedValue(FAKE_OPENAI), false);
  const text = [
    "sk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "sk-test-7fK2mQ9xR4tV8wZ1nB6cH3jL",
    "sk-7fK2mQ9xR4tV8wZ1nB6cH3jL", // 24 chars after sk-, valid shape
    "sk-short",
  ].join("\n");
  const found = extractCandidates(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].provider, "openai");
  assert.equal(found[0].value, "sk-7fK2mQ9xR4tV8wZ1nB6cH3jL");
});

test("missing context flags low_confidence true", () => {
  const noContext = `The string ${FAKE_OPENAI} appears in a random sentence.`;
  const found = extractCandidates(noContext);
  assert.equal(found.length, 1);
  assert.equal(found[0].lowConfidence, true);
  const withBearer = `Authorization: Bearer ${FAKE_OPENAI}`;
  assert.equal(extractCandidates(withBearer)[0].lowConfidence, false);
});

test("unmatched high-entropy tokens are collected only when not already matched", () => {
  const text = `CUSTOM_TOKEN=${FAKE_OPENAI}\nCUSTOM_TOKEN=Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv`;
  const matched = extractCandidates(text).map((m) => ({ start: m.index, end: m.index + m.value.length }));
  const unmatched = collectUnmatchedTokens(text, matched);
  assert.equal(unmatched.length, 1);
  assert.equal(unmatched[0].value, "Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op0Qr1St2Uv");
});

test("redaction replaces found keys with provider and hash prefix", () => {
  const line = `saved ${FAKE_OPENAI}`;
  const out = redactKeyValues(line, hashKey);
  assert.ok(!out.includes(FAKE_OPENAI));
  assert.ok(out.includes(`<redacted:openai:${hashKey(FAKE_OPENAI).slice(0, 8)}>`));
});

test("encoding detection handles UTF-8 BOM, UTF-16 LE and UTF-16 BE", () => {
  const sample = `OPENAI_API_KEY=${FAKE_OPENAI}`;
  const utf8bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(sample, "utf8")]);
  assert.equal(decodeBuffer(utf8bom).text, sample);
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(sample, "utf16le")]);
  assert.equal(decodeBuffer(le).text, sample);
  const beBody = Buffer.from(sample, "utf16le");
  for (let i = 0; i < beBody.length; i += 2) {
    const t = beBody[i];
    beBody[i] = beBody[i + 1];
    beBody[i + 1] = t;
  }
  const be = Buffer.concat([Buffer.from([0xfe, 0xff]), beBody]);
  assert.equal(decodeBuffer(be).text, sample);
  const broken = Buffer.from([0x41, 0xff, 0xfe, 0x42]);
  assert.equal(typeof decodeBuffer(broken).text, "string");
});
