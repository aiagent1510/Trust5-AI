// Tests for secret redaction and secret form field detection (common/secret-redaction.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  redactSecrets,
  redactDeep,
  containsSecret,
  findSecrets,
  looksSecretField,
  listSecretFieldSelectors,
  SECRET_FIELD_SELECTORS,
} from "../src/common/secret-redaction.js";

const KEYS = {
  openai: "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789",
  anthropic: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789",
  stripe: "sk_live_abcdefghijklmnopqrstuv",
  google: "AIzaSyA" + "b".repeat(30),
  github: "ghp_" + "A1b2C3d4E5f6".repeat(2),
  githubPat: "github_pat_" + "x".repeat(30),
  aws: "AKIAIOSFODNN7EXAMPLE",
  slack: "xoxb-1234567890-abcdefghij",
  hf: "hf_" + "Q".repeat(24),
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
};

test("secret redaction: each provider key is masked and the full value is gone", () => {
  for (const [kind, key] of Object.entries(KEYS)) {
    const out = redactSecrets(`key is ${key} ok`);
    assert.ok(!out.includes(key), `${kind} value removed`);
    assert.ok(out.startsWith("key is ") && out.endsWith(" ok"), `${kind} surrounding text kept`);
    assert.ok(out.includes("…"), `${kind} shows a prefix/suffix mask`);
    assert.equal(containsSecret(`key is ${key}`), true, kind);
    assert.equal(containsSecret(out), false, `${kind} mask is not detected again`);
  }
  const masked = redactSecrets(KEYS.openai);
  assert.ok(masked.startsWith("sk-"), "recognisable prefix kept");
  assert.ok(masked.length < 12, "mask is short");
});

test("secret redaction: URL credentials, PEM keys, Bearer, Basic and JWTs", () => {
  const url = redactSecrets("see https://alice:hunter2pass@example.com/path?x=1");
  assert.equal(url, "see https://alice:••••@example.com/path?x=1");

  const pem = "before\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234\nabcd\n-----END RSA PRIVATE KEY-----\nafter";
  const red = redactSecrets(pem);
  assert.equal(red, "before\n[redacted private key]\nafter");

  const bearer = redactSecrets("Authorization: Bearer abcdefghijklmnop1234567890");
  assert.ok(bearer.startsWith("Authorization: Bearer "));
  assert.ok(!bearer.includes("abcdefghijklmnop1234567890"));
  assert.match(bearer, /Bearer [A-Za-z0-9]{2,4}…/);

  const basic = redactSecrets("Authorization: Basic dXNlcjpwYXNzd29yZA==");
  assert.ok(!basic.includes("dXNlcjpwYXNzd29yZA=="));

  const jwt = redactSecrets(`token ${KEYS.jwt} end`);
  assert.ok(!jwt.includes(KEYS.jwt));
  assert.ok(jwt.includes("eyJ"));
});

test("secret redaction: key = value pairs, quoted or not", () => {
  const out1 = redactSecrets('{"api_key": "supersecretvalue123", "model": "gpt-4o"}');
  assert.ok(!out1.includes("supersecretvalue123"));
  assert.ok(out1.includes('"model": "gpt-4o"'), "normal fields untouched");

  const out2 = redactSecrets("password=MyLongPassw0rd! and x-api-key: abcdef123456");
  assert.ok(!out2.includes("MyLongPassw0rd!"));
  assert.ok(!out2.includes("abcdef123456"));
  assert.match(out2, /password=My…/);
  assert.match(out2, /x-api-key: ab…/);

  const out3 = redactSecrets("client_secret: 'abcdefgh12345678'");
  assert.ok(!out3.includes("abcdefgh12345678"));

  // Things that are not secrets stay as they are.
  assert.equal(redactSecrets("the token count: 5 and the password: required"), "the token count: 5 and the password: required");
  assert.equal(redactSecrets("password: short"), "password: short");
  assert.equal(redactSecrets("secret: optional"), "secret: optional");
  assert.equal(redactSecrets("Visit https://example.com/docs/tokens for help."), "Visit https://example.com/docs/tokens for help.");
  assert.equal(redactSecrets("The tokenizer settings are fine."), "The tokenizer settings are fine.");
});

test("secret redaction: card numbers need Luhn and a card prefix", () => {
  assert.equal(redactSecrets("card 4111 1111 1111 1111 exp"), "card •••• 1111 exp");
  assert.equal(redactSecrets("amex 378282246310005"), "amex •••• 0005");
  assert.equal(redactSecrets("mc 5555555555554444"), "mc •••• 4444");

  assert.equal(redactSecrets("order 4111111111111112"), "order 4111111111111112", "fails Luhn");
  assert.equal(redactSecrets("id 1234567890123456"), "id 1234567890123456", "no card prefix");
  assert.equal(redactSecrets("0000000000000000"), "0000000000000000", "all zeros rejected");
  assert.equal(redactSecrets("12345"), "12345");
});

test("secret redaction: findSecrets reports kind and index only; non-strings pass through", () => {
  const text = `a ${KEYS.openai} b ${KEYS.aws}`;
  const found = findSecrets(text);
  assert.equal(found.length, 2);
  assert.deepEqual(found.map((f) => f.kind), ["openai_key", "aws_key"]);
  assert.equal(found[0].index, 2);
  for (const f of found) {
    assert.deepEqual(Object.keys(f).sort(), ["index", "kind"]);
    assert.ok(!JSON.stringify(f).includes(KEYS.openai));
  }
  assert.deepEqual(findSecrets(""), []);
  assert.deepEqual(findSecrets(null), []);
  assert.equal(containsSecret(42), false);
  assert.equal(redactSecrets(null), null);
  assert.equal(redactSecrets(""), "");
  assert.equal(redactSecrets("plain text"), "plain text");

  // Overlapping matches are reported once.
  const bearerJwt = findSecrets(`Bearer ${KEYS.jwt}`);
  assert.equal(bearerJwt.length, 1);
});

test("secret redaction: redactDeep walks objects and arrays safely", () => {
  const input = {
    model: "gpt-4o",
    nested: { note: `use ${KEYS.openai}`, count: 3, ok: true },
    list: ["fine", `key=${KEYS.stripe}`],
    date: new Date(0),
  };
  const out = redactDeep(input);
  assert.equal(out.model, "gpt-4o");
  assert.equal(out.nested.count, 3);
  assert.ok(!JSON.stringify(out).includes(KEYS.openai));
  assert.ok(!JSON.stringify(out).includes(KEYS.stripe));
  assert.ok(out.date instanceof Date, "non-plain objects kept");
  assert.equal(out.nested.note, redactSecrets(input.nested.note), "same mask as redactSecrets");
  assert.equal(input.nested.note.includes(KEYS.openai), true, "input not mutated");

  const cyclic = { name: "x" };
  cyclic.self = cyclic;
  const walked = redactDeep(cyclic);
  assert.equal(walked.self, "[circular]");

  let deep = "leaf";
  for (let i = 0; i < 12; i++) deep = { next: deep };
  assert.doesNotThrow(() => redactDeep(deep, { maxDepth: 3 }));
  assert.equal(redactDeep(`raw ${KEYS.aws}`), "raw AK…LE");
  assert.equal(redactDeep(null), null);
});

test("secret redaction: secret field guard", () => {
  assert.equal(looksSecretField({ type: "password" }), true);
  assert.equal(looksSecretField({ type: "text", autocomplete: "cc-number" }), true);
  assert.equal(looksSecretField({ type: "text", autocomplete: "one-time-code" }), true);
  assert.equal(looksSecretField({ type: "text", name: "userPassword" }), true);
  assert.equal(looksSecretField({ type: "text", id: "card-number" }), true);
  assert.equal(looksSecretField({ type: "text", placeholder: "CVV" }), true);
  assert.equal(looksSecretField({ type: "text", label: "Security code" }), true);
  assert.equal(looksSecretField({ type: "text", name: "passphrase" }), true);
  assert.equal(looksSecretField("api_key"), true);
  assert.equal(looksSecretField("MM/YY"), true);

  assert.equal(looksSecretField({ type: "email", name: "password" }), false, "email fields are never secret targets");
  assert.equal(looksSecretField({ type: "text", name: "username" }), false);
  assert.equal(looksSecretField({ type: "text", name: "shipping-address" }), false);
  assert.equal(looksSecretField({ type: "search", placeholder: "Search tokens" }), false);
  assert.equal(looksSecretField({ type: "text", name: "q", placeholder: "Search the site" }), false);
  assert.equal(looksSecretField(null), false);
  assert.equal(looksSecretField(42), false);
});

test("secret redaction: field selector lists", () => {
  const all = listSecretFieldSelectors();
  assert.deepEqual(all, [...SECRET_FIELD_SELECTORS]);
  assert.ok(all.includes('input[type="password"]'));
  assert.ok(all.includes('input[name*="cvv" i]'));

  const fields = [
    { id: "pw", type: "password" },
    { name: 'card"num', type: "text" },
    { autocomplete: "one-time-code", type: "text" },
    { type: "password" },
    { id: "q", type: "search", name: "query" },
    { id: "email", type: "email" },
  ];
  const sels = listSecretFieldSelectors(fields);
  assert.deepEqual(sels, [
    "#pw",
    'input[name="card\\"num"]',
    'input[autocomplete="one-time-code"]',
    'input[type="password"]',
  ]);
  assert.deepEqual(listSecretFieldSelectors([]), []);
});
