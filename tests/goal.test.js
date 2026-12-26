import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeGoal,
  goalDirective,
  taskWithGoal,
  goalChipLabel,
  GOAL_MAX_CHARS,
} from "../src/common/goal.js";

test("a goal is a single collapsed line", () => {
  assert.equal(normalizeGoal("  compare   broadband deals\nweekly  "), "compare broadband deals weekly");
  assert.equal(normalizeGoal(""), "");
  assert.equal(normalizeGoal(null), "");
});

test("a long goal is capped without splitting a word", () => {
  const words = Array.from({ length: 100 }, (_, i) => `word${i}`).join(" ");
  const g = normalizeGoal(words);
  assert.ok(g.length <= GOAL_MAX_CHARS);
  assert.ok(g.endsWith("…"));
  assert.ok(g.startsWith("word0"));
});

test("the directive states its own lifetime", () => {
  assert.ok(goalDirective("get the refund").startsWith("Persistent goal"));
  assert.ok(goalDirective("get the refund").includes("get the refund"));
  assert.equal(goalDirective(""), "");
});

test("taskWithGoal puts the goal above the task, or passes the task through", () => {
  const withGoal = taskWithGoal("Fill the form", "get a refund for the flight");
  const [first, second] = withGoal.split("\n\n");
  assert.ok(first.startsWith("Persistent goal"));
  assert.equal(second, "Fill the form");
  assert.equal(taskWithGoal("Just this", ""), "Just this");
  assert.equal(taskWithGoal("Just this", undefined), "Just this");
});

test("the chip label is capped tighter than the goal", () => {
  assert.equal(goalChipLabel("short goal"), "short goal");
  const long = "x".repeat(300);
  assert.ok(goalChipLabel(long).length <= 80);
  assert.equal(goalChipLabel(""), "");
});
