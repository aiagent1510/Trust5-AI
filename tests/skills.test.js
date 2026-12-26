// Tests for skill proposal, approval, versioning and rollback (common/skills.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SKILLS_MAX,
  SKILL_VERSIONS_MAX,
  SKILL_TEXT_MAX,
  emptySkillsState,
  sanitizeContent,
  sanitizeSkillInput,
  normalizeSkill,
  readSkillsState,
  proposeSkill,
  getSkill,
  listSkills,
  reviewSkill,
  approveSkill,
  rejectSkill,
  updateSkill,
  rollbackSkill,
  removeSkill,
  getActiveSkill,
  getActiveSkills,
} from "../src/common/skills.js";

const NOW = 2_000_000_000_000;
const PASS = { ok: true };

function proposed(over = {}) {
  return proposeSkill(
    emptySkillsState(),
    {
      name: "Summarize a page",
      description: "Read the page and write five short lines.",
      content: { instructions: "Read the page, then list five facts.", steps: [] },
      ...over,
    },
    { now: NOW },
  );
}

test("skills: sanitizeSkillInput and sanitizeContent reject empty input and cap sizes", () => {
  assert.equal(sanitizeSkillInput(null), null);
  assert.equal(sanitizeSkillInput("text"), null);
  assert.equal(sanitizeSkillInput({ name: "", content: "do it" }), null);
  assert.equal(sanitizeSkillInput({ name: "Skill", content: "   " }), null);
  assert.equal(sanitizeSkillInput({ name: "Skill", content: { steps: [{ action: "bogus" }] } }), null);
  assert.equal(sanitizeContent(42), null);
  assert.equal(sanitizeContent(""), null);

  assert.deepEqual(sanitizeContent("  Do the thing  "), { instructions: "Do the thing", steps: [] });
  const fromText = sanitizeSkillInput({ name: "  My Skill! ", description: "d".repeat(400), content: "Do it" });
  assert.equal(fromText.id, "my-skill");
  assert.equal(fromText.name, "My Skill!");
  assert.ok(fromText.description.length <= 200);
  assert.equal(fromText.content.instructions, "Do it");

  const long = sanitizeSkillInput({ name: "n".repeat(120), content: { instructions: "i".repeat(6000), steps: [] } });
  assert.ok(long.name.length <= 60);
  assert.equal(long.content.instructions.length, SKILL_TEXT_MAX);

  const many = [];
  for (let i = 0; i < 70; i++) many.push({ action: "click", description: "step " + i });
  const capped = sanitizeContent({ instructions: "x", steps: many });
  assert.equal(capped.steps.length, 50);

  const mixed = sanitizeContent({ instructions: "go", steps: ["plain", { action: "nope" }, { action: "click", description: "ok", selector: "#a", evil: 1 }] });
  assert.deepEqual(mixed.steps, [{ action: "click", description: "ok", selector: "#a" }]);
  assert.equal(sanitizeSkillInput({ name: "No id", content: "do it" }).id, "no-id");
});

test("skills: a proposal starts proposed and is never active", () => {
  const state = proposed();
  assert.equal(state.v, 1);
  assert.equal(state.skills.length, 1);
  const skill = state.skills[0];
  assert.equal(skill.id, "summarize-a-page");
  assert.equal(skill.status, "proposed");
  assert.equal(skill.activeVersion, null);
  assert.equal(skill.versions.length, 1);
  assert.equal(skill.versions[0].v, 1);
  assert.equal(skill.versions[0].approvedAt, null);
  assert.equal(skill.versions[0].testPassed, false);
  assert.equal(skill.createdAt, NOW);
  assert.equal(getActiveSkill(state, skill.id), null, "a proposed skill is not trusted");
  assert.deepEqual(getActiveSkills(state), []);
  assert.equal(listSkills(state).length, 1);
  assert.equal(getSkill(state, "missing"), null);

  const unchanged = proposeSkill(state, { name: "", content: "x" }, { now: NOW + 1 });
  assert.deepEqual(unchanged, readSkillsState(state), "an invalid proposal changes nothing");
  assert.equal(proposeSkill(state, { name: "Other", content: "y" }, { now: NOW + 2 }).skills.length, 2);
});

test("skills: reviewSkill needs an explicit passing test run", () => {
  assert.equal(reviewSkill(null).ok, false);
  assert.equal(reviewSkill({}).ok, false);
  assert.equal(reviewSkill({ ok: "true" }).ok, false);
  const failed = reviewSkill({ ok: false, error: "Clicked the wrong button" });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /did not pass: Clicked the wrong button/);
  assert.deepEqual(reviewSkill(PASS), { ok: true });
});

test("skills: approveSkill accepts only a passing test and never approves unreviewed content", () => {
  const state = proposed();
  const id = "summarize-a-page";

  assert.deepEqual(approveSkill(state, id, { now: NOW + 1 }), readSkillsState(state), "no test result: unchanged");
  assert.deepEqual(approveSkill(state, id, { now: NOW + 1, testResult: { ok: false, error: "nope" } }), readSkillsState(state));
  assert.deepEqual(approveSkill(state, "missing", { now: NOW + 1, testResult: PASS }).skills.length, 1);
  assert.equal(getActiveSkill(approveSkill(state, "missing", { testResult: PASS }), id), null);

  const approved = approveSkill(state, id, { now: NOW + 5, testResult: PASS });
  const skill = getSkill(approved, id);
  assert.equal(skill.status, "approved");
  assert.equal(skill.activeVersion, 1);
  assert.equal(skill.versions[0].approvedAt, NOW + 5);
  assert.equal(skill.versions[0].testedAt, NOW + 5);
  assert.equal(skill.versions[0].testPassed, true);
  assert.equal(skill.updatedAt, NOW + 5);
  assert.equal(state.skills[0].status, "proposed", "the input state is not mutated");

  const active = getActiveSkill(approved, id);
  assert.deepEqual(active, {
    id,
    name: "Summarize a page",
    description: "Read the page and write five short lines.",
    version: 1,
    content: { instructions: "Read the page, then list five facts.", steps: [] },
  });
  assert.equal(getActiveSkills(approved).length, 1);

  // Approving the same version again keeps the first approval time.
  const again = approveSkill(approved, id, { now: NOW + 90, testResult: PASS });
  assert.equal(getSkill(again, id).versions[0].approvedAt, NOW + 5);
});

test("skills: updateSkill adds a proposed version; the approved one stays active until review", () => {
  const id = "summarize-a-page";
  let state = approveSkill(proposed(), id, { now: NOW + 10, testResult: PASS });
  state = updateSkill(state, id, { content: "Read the page, then list three facts.", note: "Shorter output" }, { now: NOW + 20 });
  let skill = getSkill(state, id);
  assert.equal(skill.versions.length, 2);
  assert.deepEqual(skill.versions.map((v) => v.v), [1, 2]);
  assert.equal(skill.versions[1].approvedAt, null);
  assert.equal(skill.versions[1].content.instructions, "Read the page, then list three facts.");
  assert.equal(skill.versions[1].note, "Shorter output");
  assert.equal(skill.status, "approved");
  assert.equal(skill.activeVersion, 1, "the new version is not active yet");
  assert.equal(getActiveSkill(state, id).version, 1);
  assert.equal(getActiveSkill(state, id).content.instructions, "Read the page, then list five facts.");

  // Without a passing test the new version cannot become active.
  assert.equal(getSkill(approveSkill(state, id, { now: NOW + 30 }), id).activeVersion, 1);
  const v2Approved = approveSkill(state, id, { now: NOW + 30, testResult: PASS });
  assert.equal(getSkill(v2Approved, id).activeVersion, 2);
  assert.equal(getActiveSkill(v2Approved, id).version, 2);
  assert.equal(getActiveSkill(v2Approved, id).content.instructions, "Read the page, then list three facts.");

  // Name and description can change too; instructions can be patched separately.
  state = updateSkill(state, id, { name: "Short summary", description: "Fewer lines", instructions: "List one fact." }, { now: NOW + 40 });
  skill = getSkill(state, id);
  assert.equal(skill.name, "Short summary");
  assert.equal(skill.description, "Fewer lines");
  assert.equal(skill.versions.length, 3);
  assert.equal(skill.versions[2].content.instructions, "List one fact.");
  assert.equal(skill.activeVersion, 1);

  // Steps are kept from the latest version when only instructions change.
  let withSteps = proposeSkill(emptySkillsState(), { id: "flow", name: "Flow", content: { instructions: "go", steps: [{ action: "click", description: "Go", selector: "#go" }] } }, { now: NOW });
  withSteps = updateSkill(withSteps, "flow", { instructions: "go faster" }, { now: NOW + 1 });
  const latest = getSkill(withSteps, "flow").versions.at(-1);
  assert.equal(latest.content.instructions, "go faster");
  assert.deepEqual(latest.content.steps, [{ action: "click", description: "Go", selector: "#go" }]);

  // Bad changes and unknown ids leave the state alone.
  assert.deepEqual(updateSkill(state, id, { content: "  " }, { now: NOW + 50 }), readSkillsState(state));
  assert.deepEqual(updateSkill(state, "missing", { content: "x" }, { now: NOW + 50 }), readSkillsState(state));
});

test("skills: rejectSkill declines proposals but leaves an approved skill alone", () => {
  const id = "summarize-a-page";
  const state = proposed();
  const rejected = rejectSkill(state, id, { now: NOW + 1 });
  assert.equal(getSkill(rejected, id).status, "rejected");
  assert.equal(getSkill(rejected, id).activeVersion, null);
  assert.equal(getActiveSkill(rejected, id), null);
  assert.equal(rejectSkill(rejected, "missing", { now: NOW + 2 }).skills.length, 1);

  // A new proposal for a rejected skill reopens it as proposed.
  const reopened = proposeSkill(rejected, { name: "Summarize a page", content: "Try again" }, { now: NOW + 3 });
  assert.equal(getSkill(reopened, id).status, "proposed");
  assert.equal(getSkill(reopened, id).versions.length, 2);

  const approved = approveSkill(state, id, { now: NOW + 4, testResult: PASS });
  const afterReject = rejectSkill(approved, id, { now: NOW + 5 });
  assert.equal(getSkill(afterReject, id).status, "approved", "an approved skill is not declined in place");
  assert.equal(getSkill(afterReject, id).activeVersion, 1);
});

test("skills: rollbackSkill goes back only to an approved version and logs the change", () => {
  const id = "summarize-a-page";
  let state = approveSkill(proposed(), id, { now: NOW + 10, testResult: PASS });
  state = updateSkill(state, id, { content: "Version two text" }, { now: NOW + 20 });
  state = approveSkill(state, id, { now: NOW + 30, testResult: PASS });
  assert.equal(getActiveSkill(state, id).version, 2);
  state = updateSkill(state, id, { content: "Version three text" }, { now: NOW + 40 });
  assert.equal(getActiveSkill(state, id).version, 2, "unreviewed version three is not active");

  const rolled = rollbackSkill(state, id, 1, { now: NOW + 50 });
  const skill = getSkill(rolled, id);
  assert.equal(skill.status, "approved");
  assert.equal(skill.activeVersion, 1);
  assert.deepEqual(skill.lastRollback, { at: NOW + 50, from: 2, to: 1 });
  assert.equal(getActiveSkill(rolled, id).version, 1);
  assert.equal(getActiveSkill(rolled, id).content.instructions, "Read the page, then list five facts.");
  assert.equal(skill.updatedAt, NOW + 50);

  // Rolling back to a version that was never approved does nothing.
  const noV3 = rollbackSkill(state, id, 3, { now: NOW + 60 });
  assert.deepEqual(noV3, readSkillsState(state), "state is returned unchanged for an unapproved version");
  assert.deepEqual(rollbackSkill(state, id, 99, { now: NOW + 60 }), readSkillsState(state));
  assert.equal(getSkill(rollbackSkill(state, "missing", 1, { now: NOW + 60 }), id).activeVersion, 2);

  // An approved version can be re-activated after a rollback.
  const forward = rollbackSkill(rolled, id, 2, { now: NOW + 70 });
  assert.equal(getActiveSkill(forward, id).version, 2);
  assert.deepEqual(getSkill(forward, id).lastRollback, { at: NOW + 70, from: 1, to: 2 });
});

test("skills: versions are capped without losing the active approved version", () => {
  const id = "many";
  let state = proposeSkill(emptySkillsState(), { id, name: "Many", content: "v1" }, { now: NOW });
  state = approveSkill(state, id, { now: NOW + 1, testResult: PASS });
  for (let i = 2; i <= SKILL_VERSIONS_MAX + 6; i++) {
    state = updateSkill(state, id, { content: "v" + i }, { now: NOW + i });
  }
  const skill = getSkill(state, id);
  assert.equal(skill.versions.length, SKILL_VERSIONS_MAX);
  assert.ok(skill.versions.some((v) => v.v === 1), "the active approved version is kept");
  assert.equal(skill.activeVersion, 1);
  assert.equal(skill.versions.at(-1).v, SKILL_VERSIONS_MAX + 6);
  assert.equal(getActiveSkill(state, id).version, 1);
});

test("skills: readSkillsState tolerates junk and never trusts an unapproved active version", () => {
  assert.deepEqual(readSkillsState(null), { v: 1, skills: [] });
  assert.deepEqual(readSkillsState({ nope: 1 }), { v: 1, skills: [] });
  assert.deepEqual(readSkillsState("junk"), { v: 1, skills: [] });
  assert.deepEqual(readSkillsState([null, {}, { name: "No versions" }, { id: "x", name: "X", versions: [{ v: 1, content: "" }] }]).skills, []);

  const state = readSkillsState([
    {
      id: "a",
      name: "A",
      status: "approved",
      activeVersion: 2,
      versions: [
        { v: 1, content: "old text", approvedAt: 100, testPassed: true },
        { v: 2, content: "new text", testPassed: true },
      ],
    },
    {
      id: "b",
      name: "B",
      status: "approved",
      activeVersion: 1,
      versions: [{ v: 1, content: "never approved" }],
    },
    {
      id: "c",
      name: "C",
      status: "rejected",
      activeVersion: 1,
      versions: [{ v: 1, content: "x", approvedAt: 5 }],
    },
    { id: "a", name: "Duplicate A", versions: [{ v: 1, content: "dup" }] },
    { id: "d", name: "D", status: "weird", versions: [{ v: 1, content: "x" }] },
  ]);

  assert.deepEqual(state.skills.map((s) => s.id), ["a", "b", "c", "d"], "duplicates are dropped");
  const a = state.skills[0];
  assert.equal(a.status, "approved");
  assert.equal(a.activeVersion, 1, "an unapproved active version falls back to the approved one");
  assert.equal(a.versions[1].approvedAt, null);
  assert.equal(a.versions[1].testPassed, false);
  assert.equal(a.versions[1].testedAt, null);
  assert.equal(getActiveSkill(state, "a").content.instructions, "old text");

  const b = state.skills[1];
  assert.equal(b.status, "proposed", "approved without an approved version is only proposed");
  assert.equal(b.activeVersion, null);
  assert.equal(getActiveSkill(state, "b"), null);

  const c = state.skills[2];
  assert.equal(c.status, "rejected");
  assert.equal(c.activeVersion, null);
  assert.equal(getActiveSkill(state, "c"), null);

  assert.equal(state.skills[3].status, "proposed");

  // A bare array is accepted, and the list is capped.
  const many = [];
  for (let i = 0; i < SKILLS_MAX + 5; i++) many.push({ id: "s" + i, name: "S" + i, versions: [{ v: 1, content: "text" }] });
  assert.equal(readSkillsState(many).skills.length, SKILLS_MAX);
  assert.equal(normalizeSkill({ id: "z", name: "Z", versions: [{ v: 1, content: "a" }, { v: 1, content: "b" }, { v: "x", content: "c" }] }).versions.length, 2);
});

test("skills: removeSkill drops a skill and getActiveSkill deep-copies content", () => {
  const id = "summarize-a-page";
  const state = approveSkill(proposed(), id, { now: NOW + 1, testResult: PASS });
  assert.equal(removeSkill(state, id).skills.length, 0);
  assert.deepEqual(removeSkill(state, "missing"), readSkillsState(state));

  const active = getActiveSkill(state, id);
  active.content.instructions = "tampered";
  assert.equal(getActiveSkill(state, id).content.instructions, "Read the page, then list five facts.");
  assert.equal(getActiveSkill(state, "missing"), null);
});
