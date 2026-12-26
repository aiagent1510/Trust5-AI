// Capability-aware model routing tests.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CAPABILITIES,
  classifyTask,
  profileForCapability,
  orderProvidersForCapability,
  chooseRoute,
} from "../src/common/capability-router.js";

test("CAPABILITIES lists every class", () => {
  assert.deepEqual(CAPABILITIES, ["fast-dom", "deep-reasoning", "vision-screen", "coding", "creative", "general"]);
});

test("classifyTask picks the strongest keyword class", () => {
  assert.equal(classifyTask("debug this python function"), "coding");
  assert.equal(classifyTask("refactor the sql script"), "coding");
  assert.equal(classifyTask("research and compare three options step by step"), "deep-reasoning");
  assert.equal(classifyTask("investigate why the build fails, deep dive"), "deep-reasoning");
  assert.equal(classifyTask("write a short poem about rain"), "creative");
  assert.equal(classifyTask("draft a marketing email"), "creative");
  assert.equal(classifyTask("click the button and fill the form"), "fast-dom");
  assert.equal(classifyTask("summarise this page"), "fast-dom");
  assert.equal(classifyTask("hello there"), "general");
  assert.equal(classifyTask(""), "general");
  assert.equal(classifyTask(null), "general");
  assert.equal(classifyTask("Write a python script to fill the form"), "coding");
  assert.equal(classifyTask("hello", { sentImage: true }), "vision-screen");
  assert.equal(classifyTask("write code", { sentImage: true }), "vision-screen");
});

test("profileForCapability maps only the three profile types", () => {
  assert.equal(profileForCapability("coding"), "coding");
  assert.equal(profileForCapability("deep-reasoning"), "research");
  assert.equal(profileForCapability("vision-screen"), "vision");
  assert.equal(profileForCapability("fast-dom"), null);
  assert.equal(profileForCapability("creative"), null);
  assert.equal(profileForCapability("general"), null);
  assert.equal(profileForCapability("unknown"), null);
});

function providers() {
  return [
    { id: "active", name: "Active", baseUrl: "https://a.example/v1", model: "active-m" },
    { id: "coder", name: "Coder", baseUrl: "https://c.example/v1", model: "default-c" },
    { id: "reasoner", name: "Reasoner", baseUrl: "https://r.example/v1", model: "r-default" },
    { id: "boss", name: "Managed", baseUrl: "https://m.example/v1", model: "boss-m" },
    { id: "nomodel", name: "No model", baseUrl: "https://n.example/v1", model: "" },
    { id: "nobase", name: "No base", baseUrl: "", model: "x" },
  ];
}

test("orderProvidersForCapability puts the matching profile first, then active, then others", () => {
  const list = providers();
  const snapshot = JSON.stringify(list);
  const profiles = {
    coding: { providerId: "coder", model: "coder-deep" },
    research: { providerId: "reasoner", model: "reasoner-deep" },
    vision: { providerId: "", model: "" },
  };
  const routed = orderProvidersForCapability("deep-reasoning", list, { activeId: "active", profiles });
  assert.deepEqual(
    routed.map((r) => [r.provider.id, r.model, r.reason]),
    [
      ["reasoner", "reasoner-deep", "profile:research"],
      ["active", "active-m", "active"],
      ["coder", "default-c", "configured"],
      ["reasoner", "r-default", "configured"],
      ["boss", "boss-m", "configured"],
    ],
  );
  assert.equal(JSON.stringify(list), snapshot, "inputs are not changed");
});

test("profile is skipped when its provider is missing, baseUrl-less or model-less", () => {
  const list = providers();
  const routed = orderProvidersForCapability("coding", list, {
    activeId: "boss",
    activeModel: "boss-custom",
    profiles: { coding: { providerId: "ghost", model: "x" } },
  });
  assert.deepEqual(routed.slice(0, 2).map((r) => [r.provider.id, r.model, r.reason]), [
    ["boss", "boss-custom", "active"],
    ["active", "active-m", "configured"],
  ]);
  const bad = orderProvidersForCapability("coding", list, { profiles: { coding: { providerId: "nomodel", model: "x" } } });
  assert.ok(bad.every((r) => r.provider.id !== "nomodel" && r.provider.id !== "nobase"));
  const nobase = orderProvidersForCapability("coding", list, { profiles: { coding: { providerId: "nobase", model: "x" } } });
  assert.ok(nobase.every((r) => r.provider.id !== "nobase"));
});

test("dedupe keeps the first reason for the same provider and model", () => {
  const list = [
    { id: "p", baseUrl: "https://p.example/v1", model: "m" },
    { id: "p", baseUrl: "https://p.example/v1", model: "m" },
  ];
  const routed = orderProvidersForCapability("general", list, { activeId: "p" });
  assert.deepEqual(routed.map((r) => [r.provider.id, r.model, r.reason]), [["p", "m", "active"]]);
});

test("missing inputs return an empty list and chooseRoute returns null", () => {
  assert.deepEqual(orderProvidersForCapability("general", null, {}), []);
  assert.deepEqual(orderProvidersForCapability("general", [], null), []);
  assert.equal(chooseRoute({ capability: "general", providers: [] }), null);
});

test("chooseRoute returns the first ordered route", () => {
  const list = providers();
  const profiles = { coding: { providerId: "coder", model: "coder-deep" } };
  const route = chooseRoute({
    capability: "coding",
    providers: list,
    profiles,
    activeProviderId: "active",
    activeModel: "active-m",
  });
  assert.equal(route.provider.id, "coder");
  assert.equal(route.model, "coder-deep");
  assert.equal(route.reason, "profile:coding");
  const plain = chooseRoute({ capability: "general", providers: list, activeProviderId: "boss" });
  assert.equal(plain.provider.id, "boss");
  assert.equal(plain.reason, "active");
});
