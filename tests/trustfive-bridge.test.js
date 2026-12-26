// Tests for the TrustFive.co.uk bridge (common/trustfive-bridge.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  TRUSTFIVE_BASE_URL,
  UK_TRADES,
  DISCLAIMER,
  TRUSTFIVE_SPECIALIST,
  findTrade,
  detectTrade,
  estimateTradeCost,
  buildJobBrief,
  isTrustFiveUrl,
  quoteHandoffUrl,
} from "../src/common/trustfive-bridge.js";
import { DEFAULT_SPECIALISTS, TRUSTFIVE_SPECIALIST as RE_EXPORTED, normalizeSpecialists, publicSpecialists, validateSubAgent } from "../src/common/specialists.js";

const EXPECTED_IDS = [
  "plumbing",
  "electrical",
  "roofing",
  "plastering",
  "painting-decorating",
  "tiling",
  "carpentry-joinery",
  "flooring",
  "kitchen-fitting",
  "bathroom-fitting",
  "landscaping-gardening",
  "fencing",
  "decking",
  "driveways-paving",
  "bricklaying",
  "groundwork",
  "heating-gas",
  "windows-glazing",
  "damp-proofing",
  "handyman-odd-jobs",
];

test("trustfive bridge: 20 UK trades with unique ids and valid guide ranges", () => {
  assert.equal(UK_TRADES.length, 20);
  assert.deepEqual(UK_TRADES.map((t) => t.id), EXPECTED_IDS);
  assert.equal(new Set(UK_TRADES.map((t) => t.id)).size, 20);
  for (const t of UK_TRADES) {
    assert.ok(t.name && t.unit && t.notes, `${t.id} has name, unit and notes`);
    assert.ok(Number.isFinite(t.low) && Number.isFinite(t.high), `${t.id} prices are numbers`);
    assert.ok(t.low > 0 && t.high >= t.low, `${t.id} range is valid`);
    assert.match(t.notes, /indicative/i);
    assert.match(t.notes, /not a quote/i);
    assert.ok(Array.isArray(t.questions) && t.questions.length >= 3 && t.questions.length <= 5, `${t.id} has 3-5 questions`);
    assert.equal(t.keywords, undefined, "internal keywords are not exposed");
  }
  assert.equal(TRUSTFIVE_BASE_URL, "https://trustfive.co.uk");
  assert.match(DISCLAIMER, /not a quote/i);
});

test("trustfive bridge: findTrade and detectTrade use names and synonyms", () => {
  assert.equal(findTrade("plumbing").id, "plumbing");
  assert.equal(findTrade("  ROOFING ").id, "roofing");
  assert.equal(findTrade("nonsense words only"), null);

  assert.equal(detectTrade("My tap is leaking and the sink is blocked").id, "plumbing");
  assert.equal(detectTrade("The boiler and radiator are cold").id, "heating-gas");
  assert.equal(detectTrade("I need a new fuse board and a socket moved").id, "electrical");
  assert.equal(detectTrade("There is a leak in the roof and a broken gutter").id, "roofing");
  assert.equal(detectTrade("Replace 10 metres of fence panel").id, "fencing");
  assert.equal(detectTrade("Full kitchen fitting, units already bought").id, "kitchen-fitting");
  assert.equal(detectTrade("Rising damp and mould on the wall").id, "damp-proofing");
  assert.equal(detectTrade("hello there, how are you"), null);
  assert.equal(detectTrade(""), null);
  assert.equal(detectTrade(null), null);
});

test("trustfive bridge: estimateTradeCost does the maths, rounds and rejects bad input", () => {
  const out = estimateTradeCost("plumbing", 2);
  assert.equal(out.ok, true);
  assert.equal(out.trade.id, "plumbing");
  assert.equal(out.quantity, 2);
  assert.equal(out.low, 90);
  assert.equal(out.high, 140);
  assert.equal(out.unit, "per hour");
  assert.match(out.text, /Plumbing: 2 x per hour -> £90–£140/);
  assert.match(out.text, /not a quote/);
  assert.equal(out.disclaimer, DISCLAIMER);

  const one = estimateTradeCost("fencing", 12.5, { regionMultiplier: 1.2 });
  assert.equal(one.low, Math.round(40 * 12.5 * 1.2));
  assert.equal(one.high, Math.round(90 * 12.5 * 1.2));

  assert.equal(estimateTradeCost("plumbing", 1, { regionMultiplier: 0.01 }).low, Math.round(45 * 0.5), "multiplier is clamped low");
  assert.equal(estimateTradeCost("plumbing", 1, { regionMultiplier: 99 }).high, Math.round(70 * 2), "multiplier is clamped high");
  assert.equal(estimateTradeCost("plumbing", 1, { regionMultiplier: "bad" }).low, 45, "bad multiplier falls back to 1");

  assert.equal(estimateTradeCost("unknown-trade", 1).ok, false);
  assert.equal(estimateTradeCost("plumbing", 0).ok, false);
  assert.equal(estimateTradeCost("plumbing", -2).ok, false);
  assert.equal(estimateTradeCost("plumbing", "many").ok, false);
  assert.equal(estimateTradeCost("plumbing", Infinity).ok, false);
});

test("trustfive bridge: buildJobBrief creates a markdown brief and lists missing fields", () => {
  const empty = buildJobBrief({});
  assert.equal(empty.ok, false);
  assert.match(empty.error, /description/i);
  assert.equal(buildJobBrief({ description: "   " }).ok, false);
  assert.equal(buildJobBrief(null).ok, false);

  const res = buildJobBrief({
    description: "Leaking tap in the ensuite, dripping into the cupboard below",
    postcode: "sw1a 2aa",
    access: "Flat 3, buzzer 12, lift available",
    photos: ["tap.jpg", "", "cupboard.jpg"],
  });
  assert.equal(res.ok, true);
  const b = res.brief;
  assert.equal(b.tradeId, "plumbing");
  assert.equal(b.tradeName, "Plumbing");
  assert.equal(b.postcode, "SW1A 2AA");
  assert.deepEqual(b.photos, ["tap.jpg", "cupboard.jpg"]);
  assert.ok(b.title.includes("Plumbing") && b.title.includes("SW1A 2AA"));
  assert.ok(b.questions.length >= 3);
  assert.ok(b.missing.includes("timing") && b.missing.includes("budget"));
  assert.ok(!b.missing.includes("postcode"));
  assert.match(b.markdown, /# Plumbing job brief/);
  assert.match(b.markdown, /Leaking tap in the ensuite/);
  assert.match(b.markdown, /Not given/);
  assert.match(b.markdown, /Indicative UK guide prices only/);
  assert.equal(b.createdAt, undefined, "brief output stays deterministic");

  const explicit = buildJobBrief({ tradeId: "decking", description: "New composite deck", timing: "Spring", budget: "£4000", access: "Side gate" });
  assert.equal(explicit.brief.tradeId, "decking");
  assert.deepEqual(explicit.brief.missing, ["postcode"]);

  const unknown = buildJobBrief({ description: "I need some help with a project at home", timing: "This month" });
  assert.equal(unknown.ok, true);
  assert.equal(unknown.brief.tradeId, "");
  assert.ok(unknown.brief.questions.length >= 3);
  assert.ok(unknown.brief.missing.includes("trade"));
});

test("trustfive bridge: isTrustFiveUrl accepts only trustfive.co.uk and subdomains", () => {
  assert.equal(isTrustFiveUrl("https://trustfive.co.uk"), true);
  assert.equal(isTrustFiveUrl("https://www.trustfive.co.uk/get-quotes?trade=plumbing"), true);
  assert.equal(isTrustFiveUrl("http://trustfive.co.uk/"), true);
  assert.equal(isTrustFiveUrl("https://TRUSTFIVE.CO.UK./path"), true);
  assert.equal(isTrustFiveUrl("https://trustfive.co.uk.evil.com"), false);
  assert.equal(isTrustFiveUrl("https://nottrustfive.co.uk"), false);
  assert.equal(isTrustFiveUrl("https://trustfive.co.uk@evil.com"), false);
  assert.equal(isTrustFiveUrl("javascript:alert(1)"), false);
  assert.equal(isTrustFiveUrl("ftp://trustfive.co.uk"), false);
  assert.equal(isTrustFiveUrl(""), false);
  assert.equal(isTrustFiveUrl(null), false);
});

test("trustfive bridge: quoteHandoffUrl builds an encoded link and never throws", () => {
  const { brief } = buildJobBrief({
    description: "Fix leaking tap & replace washer? Please call PM",
    postcode: "M1 1AE",
    tradeId: "plumbing",
  });
  const link = quoteHandoffUrl(brief);
  assert.ok(link.startsWith("https://trustfive.co.uk/get-quotes?"));
  const u = new URL(link);
  assert.equal(u.searchParams.get("trade"), "plumbing");
  assert.equal(u.searchParams.get("postcode"), "M1 1AE");
  assert.equal(u.searchParams.get("source"), "trust5-extension");
  assert.equal(u.searchParams.get("summary"), "Fix leaking tap & replace washer? Please call PM");

  const custom = quoteHandoffUrl(brief, "http://localhost:3000");
  assert.ok(custom.startsWith("http://localhost:3000/get-quotes?"));

  assert.equal(quoteHandoffUrl(null), "");
  assert.equal(quoteHandoffUrl(undefined), "");
  assert.equal(quoteHandoffUrl("not a brief"), "");
  const long = quoteHandoffUrl({ tradeId: "tiling", description: "x".repeat(600) });
  assert.ok(new URL(long).searchParams.get("summary").length <= 280);
  assert.ok(quoteHandoffUrl(brief, "not a url").startsWith("https://trustfive.co.uk/get-quotes?"));
});

test("trustfive bridge: TrustFive specialist is optional, read-only and valid", () => {
  assert.equal(TRUSTFIVE_SPECIALIST.id, "trustfive-uk");
  assert.equal(RE_EXPORTED, TRUSTFIVE_SPECIALIST);
  assert.deepEqual(TRUSTFIVE_SPECIALIST.allowedTools, ["web_search", "read_page", "get_page_text", "memory_search", "finish"]);
  assert.ok(!TRUSTFIVE_SPECIALIST.allowedTools.some((t) => ["click_element", "type_text", "run_javascript", "download_file", "generate_image", "delegate_task"].includes(t)));
  assert.match(TRUSTFIVE_SPECIALIST.systemPrompt, /not a firm quote|never a firm quote/i);
  assert.match(TRUSTFIVE_SPECIALIST.systemPrompt, /trustfive\.co\.uk/);

  // The default four roles stay unchanged so saved lists and older tests do not break.
  assert.deepEqual(DEFAULT_SPECIALISTS.map((r) => r.id), ["researcher", "coder", "shopper", "writer"]);
  assert.deepEqual(normalizeSpecialists(null).map((r) => r.id), ["researcher", "coder", "shopper", "writer"]);

  const added = normalizeSpecialists([...DEFAULT_SPECIALISTS, TRUSTFIVE_SPECIALIST]);
  assert.equal(added.length, 5);
  const role = added.find((r) => r.id === "trustfive-uk");
  assert.equal(role.name, "TrustFive UK Advisor");
  assert.ok(role.allowedTools.includes("finish") && !role.allowedTools.includes("click_element"));
  assert.deepEqual(validateSubAgent(role, "web_search"), { ok: true });
  assert.equal(validateSubAgent(role, "click_element").ok, false);
  assert.equal(publicSpecialists(added).find((r) => r.id === "trustfive-uk").builtin, false, "optional pack is not one of the core defaults");
});
