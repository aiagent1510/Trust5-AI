// Tests for standing site rules with revoke (common/standing-rules.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SITE_RULE_META_KEY,
  normalizeRule,
  ruleOrigin,
  readRuleMeta,
  ruleLabel,
  listStandingRules,
  setRule,
  revokeRule,
  summarizeRules,
} from "../src/common/standing-rules.js";

test("standing rules: rule and origin normalisation", () => {
  assert.equal(normalizeRule(" Allow "), "allow");
  assert.equal(normalizeRule("BLOCK"), "block");
  assert.equal(normalizeRule("prompt"), null);
  assert.equal(normalizeRule(null), null);

  assert.equal(ruleOrigin("https://shop.example/cart?x=1"), "https://shop.example");
  assert.equal(ruleOrigin("shop.example"), "https://shop.example");
  assert.equal(ruleOrigin("https://Shop.Example./a"), "https://shop.example");
  assert.equal(ruleOrigin("http://localhost:8080/x"), "http://localhost:8080");
  assert.equal(ruleOrigin("ftp://shop.example"), "");
  assert.equal(ruleOrigin("javascript:alert(1)"), "");
  assert.equal(ruleOrigin(""), "");
  assert.equal(typeof SITE_RULE_META_KEY, "string");
});

test("standing rules: readRuleMeta accepts numbers and objects, drops junk", () => {
  assert.deepEqual(readRuleMeta(null), {});
  assert.deepEqual(readRuleMeta("bad"), {});
  const meta = readRuleMeta({
    "https://a.test": 1000,
    "https://B.test/x": { updatedAt: 3000 },
    "https://c.test": { at: 2000 },
    "https://d.test": { createdAt: 500 },
    "https://bad.test": -5,
    "https://zero.test": 0,
    "not a url": 100,
  });
  assert.deepEqual(meta, {
    "https://a.test": 1000,
    "https://b.test": 3000,
    "https://c.test": 2000,
    "https://d.test": 500,
  });
});

test("standing rules: list sorts newest first, keeps undated last, block wins", () => {
  const perms = {
    "https://old.test": "allow",
    "https://new.test": "block",
    "https://mid.test": "allow",
    "https://same-b.test": "allow",
    "https://same-a.test": "allow",
    "https://junk.test": "maybe",
    "ftp://bad.test": "allow",
  };
  const meta = {
    "https://old.test": 100,
    "https://new.test": 500,
    "https://mid.test": 300,
    "https://same-b.test": 300,
  };
  const list = listStandingRules(perms, meta);
  assert.deepEqual(list.map((r) => r.origin), [
    "https://new.test",
    "https://mid.test",
    "https://same-b.test",
    "https://old.test",
    "https://same-a.test",
  ]);
  assert.deepEqual(list[0], { origin: "https://new.test", rule: "block", updatedAt: 500 });
  assert.equal(list.find((r) => r.origin === "https://old.test").updatedAt, 100);
  assert.equal(list.find((r) => r.origin === "https://same-a.test").updatedAt, null);

  // Duplicate spellings of one origin: block is kept.
  const dup = listStandingRules({ "https://x.test.": "allow", "https://x.test": "block" }, {});
  assert.deepEqual(dup, [{ origin: "https://x.test", rule: "block", updatedAt: null }]);
  assert.deepEqual(listStandingRules(null, null), []);
  assert.deepEqual(listStandingRules([], "bad"), []);
});

test("standing rules: setRule adds, replaces and cleans old spellings without mutating", () => {
  const perms = { "https://shop.example.": "allow" };
  const meta = { "https://shop.example.": 10 };
  const res = setRule(perms, meta, "shop.example", "block", 777);
  assert.equal(res.ok, true);
  assert.deepEqual(res.sitePermissions, { "https://shop.example": "block" });
  assert.deepEqual(res.ruleMeta, { "https://shop.example": 777 });
  assert.deepEqual(perms, { "https://shop.example.": "allow" }, "input not mutated");
  assert.deepEqual(meta, { "https://shop.example.": 10 }, "input not mutated");

  const bad = setRule(perms, meta, "ftp://bad.test", "allow", 1);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.sitePermissions, perms);
  const badRule = setRule(null, null, "https://a.test", "prompt", 1);
  assert.equal(badRule.ok, false);
  assert.deepEqual(badRule.sitePermissions, {});
  assert.equal(setRule(null, null, "https://a.test", "allow").sitePermissions["https://a.test"], "allow");
});

test("standing rules: revoke removes the rule and its date", () => {
  const perms = { "https://a.test": "allow", "https://b.test": "block" };
  const meta = { "https://a.test": 10, "https://b.test": 20 };
  const res = revokeRule(perms, meta, "https://A.test/page");
  assert.equal(res.revoked, true);
  assert.deepEqual(res.sitePermissions, { "https://b.test": "block" });
  assert.deepEqual(res.ruleMeta, { "https://b.test": 20 });
  assert.deepEqual(perms, { "https://a.test": "allow", "https://b.test": "block" }, "input not mutated");

  const again = revokeRule(res.sitePermissions, res.ruleMeta, "https://a.test");
  assert.equal(again.revoked, false);
  assert.deepEqual(again.sitePermissions, { "https://b.test": "block" });
  assert.equal(revokeRule(perms, meta, "not a url").revoked, false);
});

test("standing rules: labels and summary", () => {
  assert.equal(ruleLabel("allow"), "Always allowed");
  assert.equal(ruleLabel("block"), "Blocked");
  assert.equal(ruleLabel("other"), "");
  assert.deepEqual(summarizeRules(null), { total: 0, allowed: 0, blocked: 0, latestAt: null });
  const summary = summarizeRules([
    { origin: "https://a.test", rule: "allow", updatedAt: 10 },
    { origin: "https://b.test", rule: "block", updatedAt: 50 },
    { origin: "https://c.test", rule: "allow", updatedAt: null },
    null,
    { origin: "https://d.test", rule: "junk", updatedAt: 5 },
  ]);
  assert.deepEqual(summary, { total: 3, allowed: 2, blocked: 1, latestAt: 50 });
});
