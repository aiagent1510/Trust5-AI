// Tests for the workflow step editor and dry-run preview (common/workflow-edit.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  WORKFLOW_ACTIONS,
  WORKFLOW_STEPS_MAX,
  STEP_WAIT_MAX_MS,
  isHttpUrl,
  looksLikeCardNumber,
  looksLikeSecretText,
  isSecretSelector,
  guardSecretStep,
  readStep,
  readWorkflow,
  editStep,
  addStep,
  removeStep,
  reorderStep,
  moveStep,
  validateWorkflow,
  dryRunPlan,
  executableSteps,
  dryRunSummary,
} from "../src/common/workflow-edit.js";

const legacy = () => ({
  id: "wf-1",
  name: "Book a room",
  startUrl: "https://rooms.example/book",
  steps: [
    { action: "click", description: 'Click the "Book" button' },
    { action: "type", description: 'Type "Floor 3" into the Room field' },
    { action: "select", description: 'Choose "10:00" in the Time dropdown' },
    { action: "key", description: "Press Enter to submit" },
    { action: "navigate", description: "Go to https://rooms.example/done" },
  ],
});

test("workflow-edit: readStep keeps the known fields, bounds text and drops junk", () => {
  assert.equal(readStep(null), null);
  assert.equal(readStep("click"), null);
  assert.equal(readStep({ action: "fly", description: "x" }), null);
  const step = readStep({
    action: " CLICK ",
    description: "Click  the\nbutton",
    selector: "#go",
    text: "x".repeat(900),
    url: "https://a.test/" + "p".repeat(700),
    key: "Enter",
    ms: 500,
    evil: "dropped",
  });
  assert.equal(step.action, "click");
  assert.equal(step.description, "Click the button");
  assert.equal(step.selector, "#go");
  assert.equal(step.text.length, 500);
  assert.ok(step.url.length <= 500);
  assert.equal(step.key, "Enter");
  assert.equal(step.ms, undefined, "ms is kept only for a wait step");
  assert.equal("evil" in step, false);

  assert.equal(readStep({ action: "wait", ms: 99999999 }).ms, STEP_WAIT_MAX_MS, "wait time is capped");
  assert.equal(readStep({ action: "wait", ms: 0 }).ms, undefined);
  assert.equal(readStep({ action: "wait", ms: "abc" }).ms, undefined);
  // Empty optional fields are left out.
  assert.deepEqual(readStep({ action: "click", description: "Click", selector: "", text: "" }), {
    action: "click",
    description: "Click",
  });
});

test("workflow-edit: readWorkflow matches the stored shape and is tolerant of bad data", () => {
  assert.equal(readWorkflow(null), null);
  assert.equal(readWorkflow([]), null);
  assert.equal(readWorkflow("text"), null);

  const wf = readWorkflow(legacy());
  assert.equal(wf.id, "wf-1");
  assert.equal(wf.name, "Book a room");
  assert.equal(wf.startUrl, "https://rooms.example/book");
  assert.equal(wf.steps.length, 5);
  assert.deepEqual(wf.steps, legacy().steps, "legacy steps have only action and description");

  const bare = readWorkflow({ name: "  ", startUrl: "javascript:alert(1)", steps: "no" });
  assert.equal(bare.name, "Untitled workflow");
  assert.equal(bare.startUrl, "", "a non-http start address is dropped");
  assert.deepEqual(bare.steps, []);
  assert.match(bare.id, /^wf-/);

  const mixed = readWorkflow({
    name: "n".repeat(200),
    startUrl: "ftp://bad.test",
    steps: [
      "junk",
      { action: "bogus", description: "x" },
      { action: "click", description: "ok" },
      null,
      { action: "wait", ms: 1000 },
    ],
  });
  assert.ok(mixed.name.length <= 80);
  assert.equal(mixed.startUrl, "");
  assert.deepEqual(mixed.steps, [
    { action: "click", description: "ok" },
    { action: "wait", description: "", ms: 1000 },
  ]);
  assert.equal(isHttpUrl("https://a.test/x"), true);
  assert.equal(isHttpUrl("http://a.test"), true);
  assert.equal(isHttpUrl("back"), false);
  assert.equal(isHttpUrl("javascript:alert(1)"), false);
  assert.equal(isHttpUrl(""), false);
});

test("workflow-edit: editStep changes only the given fields and never mutates the input", () => {
  const original = readWorkflow(legacy());
  const snapshot = JSON.stringify(original);
  const edited = editStep(original, 0, { selector: "#book", text: "ignored-for-click" });
  assert.equal(edited.steps[0].selector, "#book");
  assert.equal(edited.steps[0].text, "ignored-for-click");
  assert.equal(edited.steps[0].description, original.steps[0].description, "description is kept");
  assert.equal(JSON.stringify(original), snapshot, "input workflow is unchanged");
  assert.notEqual(edited.steps[0], original.steps[0]);

  const renamed = editStep(original, 1, { description: "Type the floor", text: "Floor 2" });
  assert.equal(renamed.steps[1].text, "Floor 2");
  assert.equal(renamed.steps[1].description, "Type the floor");

  const cleared = editStep(edited, 0, { selector: "" });
  assert.equal("selector" in cleared.steps[0], false, "an empty selector is removed");

  const badAction = editStep(original, 0, { action: "fly" });
  assert.deepEqual(badAction, original, "an unknown action is ignored");

  const outOfRange = editStep(original, 99, { description: "x" });
  assert.deepEqual(outOfRange, original);
  assert.notEqual(outOfRange, original, "a copy is always returned");
  assert.equal(editStep(null, 0, {}), null);
});

test("workflow-edit: add, remove, reorder and move steps", () => {
  const wf = readWorkflow({ name: "Edit me", startUrl: "", steps: [{ action: "click", description: "One" }, { action: "scroll", description: "Two" }] });

  const added = addStep(wf, { action: "click", description: "First", selector: ".first" }, 0);
  assert.deepEqual(added.steps.map((s) => s.description), ["First", "One", "Two"]);
  const appended = addStep(wf, { action: "wait", ms: 250, description: "Pause" });
  assert.equal(appended.steps[appended.steps.length - 1].action, "wait");
  assert.deepEqual(addStep(wf, { action: "bogus", description: "no" }), wf, "an invalid step is not added");
  assert.deepEqual(addStep(wf, { action: "click", description: "x" }, 99).steps.at(-1).description, "x", "out-of-range position appends");
  assert.equal(addStep(null, { action: "click" }), null);

  const removed = removeStep(added, 1);
  assert.deepEqual(removed.steps.map((s) => s.description), ["First", "Two"]);
  assert.deepEqual(removeStep(added, 9), added);
  assert.deepEqual(removeStep(added, -1), added);

  const moved = reorderStep(added, 0, 2);
  assert.deepEqual(moved.steps.map((s) => s.description), ["One", "Two", "First"]);
  assert.deepEqual(reorderStep(added, 1, 1), added, "same position is a no-op");
  assert.deepEqual(reorderStep(added, 0, 9), added);
  assert.deepEqual(reorderStep(added, "x", 1), added, "non-integer index is a no-op");
  assert.deepEqual(reorderStep(added, 0, 1.5), added, "fractional index is a no-op");

  const down = moveStep(added, 0, 1);
  assert.deepEqual(down.steps.map((s) => s.description), ["One", "First", "Two"]);
  const up = moveStep(added, 1, -1);
  assert.deepEqual(up.steps.map((s) => s.description), ["One", "First", "Two"]);
  assert.deepEqual(moveStep(added, 0, -1), added, "moving the first step up changes nothing");

  let big = readWorkflow({ name: "Big", steps: [] });
  for (let i = 0; i < WORKFLOW_STEPS_MAX + 5; i++) big = addStep(big, { action: "wait", ms: 1000, description: "w" + i });
  assert.equal(big.steps.length, WORKFLOW_STEPS_MAX);
});

test("workflow-edit: validateWorkflow accepts legacy steps and rejects broken ones", () => {
  assert.equal(validateWorkflow(legacy()).ok, true);
  assert.deepEqual(validateWorkflow(null).errors[0].code, "invalid");
  assert.equal(validateWorkflow(null).ok, false);

  const noName = validateWorkflow({ ...legacy(), name: "   " });
  assert.equal(noName.ok, false);
  assert.deepEqual(noName.errors.map((e) => e.code), ["name_required"]);

  const badStart = validateWorkflow({ ...legacy(), startUrl: "file:///etc/passwd" });
  assert.deepEqual(badStart.errors.map((e) => e.code), ["bad_start_url"]);

  const noSteps = validateWorkflow({ name: "Empty", steps: [] });
  assert.deepEqual(noSteps.errors.map((e) => e.code), ["no_steps"]);

  const bad = validateWorkflow({
    name: "Bad",
    steps: [
      { action: "fly", description: "x" },
      { action: "click" },
      { action: "type", selector: "#f" },
      { action: "navigate", url: "javascript:alert(1)" },
      { action: "navigate" },
      { action: "wait", ms: 0 },
      { action: "key" },
      null,
    ],
  });
  assert.equal(bad.ok, false);
  assert.deepEqual(
    bad.errors.map((e) => [e.index, e.code]),
    [
      [0, "unknown_action"],
      [1, "missing_selector"],
      [2, "missing_text"],
      [3, "bad_url"],
      [4, "missing_url"],
      [5, "bad_wait"],
      [6, "missing_key"],
      [7, "invalid_step"],
    ],
  );
  assert.ok(bad.errors.every((e) => typeof e.message === "string" && e.message.length > 0 && typeof e.field === "string"));

  // A selector or a description is enough for click and type.
  assert.equal(validateWorkflow({ name: "S", steps: [{ action: "click", selector: "#go" }, { action: "type", selector: "#f", text: "hi" }] }).ok, true);
  assert.equal(validateWorkflow({ name: "S", steps: [{ action: "click", description: "Click" }] }).ok, true);
  assert.equal(validateWorkflow({ name: "S", steps: [{ action: "wait", ms: 5000 }] }).ok, true);
  assert.equal(validateWorkflow({ name: "S", steps: [{ action: "wait", ms: STEP_WAIT_MAX_MS + 1 }] }).ok, false);
  assert.equal(validateWorkflow({ name: "S", steps: [{ action: "navigate", url: "https://ok.test/x" }] }).ok, true);
  assert.equal(validateWorkflow({ name: "S", steps: [{ action: "key", key: "Enter" }] }).ok, true);
  assert.equal(validateWorkflow({ name: "S", steps: [{ action: "select", selector: "#s" }] }).ok, true);
});

test("workflow-edit: secret detection catches card numbers, keys and secret selectors", () => {
  assert.equal(looksLikeCardNumber("4111 1111 1111 1111"), true);
  assert.equal(looksLikeCardNumber("4111-1111-1111-1111"), true);
  assert.equal(looksLikeCardNumber("4111 1111 1111 1112"), false, "fails the Luhn check");
  assert.equal(looksLikeCardNumber("12345"), false);
  assert.equal(looksLikeSecretText("sk-abcdefghijklmnopqrstuvwx"), true);
  assert.equal(looksLikeSecretText("ghp_" + "a".repeat(30)), true);
  assert.equal(looksLikeSecretText("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk"), true);
  assert.equal(looksLikeSecretText("123-45-6789"), true);
  assert.equal(looksLikeSecretText("hello world"), false);

  assert.equal(isSecretSelector('input[type="password"]'), true);
  assert.equal(isSecretSelector("#user-password"), true);
  assert.equal(isSecretSelector("#card-number"), true);
  assert.equal(isSecretSelector("#discard"), false, "the word card inside discard does not count");
  assert.equal(isSecretSelector("#email"), false);

  assert.equal(guardSecretStep({ action: "type", selector: "#email", text: "a@b.test", description: "Type email" }).blocked, false);
  assert.equal(guardSecretStep({ action: "click", description: "Click the password manager menu" }).blocked, false, "clicks do not fill fields");
  const pw = guardSecretStep({ action: "type", selector: 'input[type="password"]', text: "hunter2", description: "Type the secret" });
  assert.equal(pw.secretField, true);
  assert.equal(pw.blocked, true);
  assert.match(pw.reason, /password or secret field/);
  const card = guardSecretStep({ action: "type", selector: "#notes", text: "4111111111111111", description: "Type the number" });
  assert.equal(card.secretField, true);
  assert.equal(card.blocked, true);
});

test("workflow-edit: dryRunPlan only previews and leaves secret steps out of execution", () => {
  const wf = readWorkflow({
    id: "wf-dry",
    name: "Checkout",
    startUrl: "https://shop.example/cart",
    steps: [
      { action: "click", description: "Click search", selector: "#search-btn" },
      { action: "type", description: "Type email", selector: "#email", text: "me@example.com" },
      { action: "type", description: "Fill in the card number field", selector: "#card-number", text: "4111 1111 1111 1111" },
      { action: "type", description: "Type the password", text: "hunter2" },
      { action: "type", description: "Type the API key", selector: "#key", text: "sk-abcdefghijklmnopqrstuvwx" },
      { action: "navigate", description: "Go to the next page", url: "https://shop.example/pay" },
      { action: "wait", description: "Pause", ms: 1500 },
      { action: "key", key: "Enter", description: "Press Enter" },
      { action: "click", description: "Click the pay button", selector: "#pay" },
      { action: "type", description: 'Type "4111 1111 1111 1111" into the Card number field' },
    ],
  });
  const plan = dryRunPlan(wf);
  assert.equal(plan.length, 10);
  assert.ok(plan.every((e) => e.willSubmit === false), "a dry run never submits");
  assert.deepEqual(plan.map((e) => e.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

  const click = plan[0];
  assert.equal(click.highlight, true);
  assert.equal(click.selector, "#search-btn");
  assert.equal(click.safe, true);
  assert.equal(click.blocked, false);
  assert.equal(click.targetLabel, "Click search");
  assert.match(click.notes.join(" "), /Highlights the element only/);

  const email = plan[1];
  assert.equal(email.safe, true);
  assert.equal(email.text, "me@example.com");
  assert.equal(email.highlight, true);

  for (const i of [2, 3, 4, 9]) {
    assert.equal(plan[i].blocked, true, `step ${i} is blocked`);
    assert.equal(plan[i].secretField, true, `step ${i} is a secret field`);
    assert.equal(plan[i].safe, false);
    assert.equal(plan[i].text, "", `step ${i} hides its text`);
    assert.equal(plan[i].highlight, false);
    assert.ok(plan[i].reason.length > 0);
    assert.ok(!JSON.stringify(plan[i]).includes("4111"), "no card number in the preview");
    assert.ok(!JSON.stringify(plan[i]).includes("hunter2"), "no password in the preview");
  }
  assert.match(plan[9].targetLabel, /Fill in the Card number field yourself/, "legacy secret text is redacted");
  assert.ok(!JSON.stringify(plan).includes("sk-abcdef"), "no key in the preview");

  const nav = plan[5];
  assert.equal(nav.willSubmit, false);
  assert.equal(nav.url, "https://shop.example/pay");
  assert.match(nav.notes.join(" "), /page does not change/);
  assert.equal(plan[6].targetLabel, "Pause");
  assert.equal(plan[6].actionLabel, "Wait");
  assert.equal(plan[6].safe, true);

  assert.deepEqual(executableSteps(plan), [0, 1, 5, 6, 7, 8]);
  const summary = dryRunSummary(plan);
  assert.deepEqual(summary, { total: 10, safe: 6, blocked: 4, secretFields: 4, highlights: 3, willSubmit: false });
  assert.deepEqual(executableSteps(null), []);
  assert.deepEqual(dryRunPlan(null), []);
});

test("workflow-edit: a dry run never changes the workflow and handles legacy steps", () => {
  const wf = legacy();
  const snapshot = JSON.stringify(wf);
  const plan = dryRunPlan(wf);
  assert.equal(JSON.stringify(wf), snapshot);
  assert.equal(plan.length, 5);
  assert.ok(plan.every((e) => e.willSubmit === false && e.selector === ""));
  assert.ok(plan.every((e) => e.safe === true), "plain legacy steps are safe");
  assert.ok(plan.slice(0, 4).every((e) => e.highlight === false), "no selector means no highlight");
  assert.match(plan[0].notes.join(" "), /No selector saved/);
  assert.equal(plan[0].targetLabel, 'Click the "Book" button');
  assert.equal(dryRunSummary(plan).blocked, 0);
  assert.deepEqual(executableSteps(plan), [0, 1, 2, 3, 4]);
  assert.deepEqual(WORKFLOW_ACTIONS, ["click", "type", "select", "key", "navigate", "wait", "scroll"]);
});
