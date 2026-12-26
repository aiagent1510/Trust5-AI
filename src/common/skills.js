// Skills: a proposed reusable instruction (or workflow) that a persona or the
// agent can propose. A proposed skill is never trusted. It must be tested,
// the user must approve it, each change adds a new version, and the user can
// roll back to an older approved version. getActiveSkill returns only an
// approved, active version; anything else returns null.
//
// State shape: { v: 1, skills: [skill] }.
//   skill   = { id, name, description, status, activeVersion, createdAt,
//               updatedAt, versions: [version], lastRollback? }
//   version = { v, content: { instructions, steps }, createdAt, approvedAt,
//               testedAt, testPassed, note }
//
// Pure module (no chrome.* APIs), unit-tested in Node.

import { readStep } from "./workflow-edit.js";

export const SKILLS_MAX = 50;
export const SKILL_NAME_MAX = 60;
export const SKILL_DESC_MAX = 200;
export const SKILL_TEXT_MAX = 4000;
export const SKILL_STEPS_MAX = 50;
export const SKILL_VERSIONS_MAX = 20;
export const SKILL_NOTE_MAX = 200;

export const SKILL_STATUSES = ["proposed", "approved", "rejected"];

function oneLine(value, max) {
  const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

function slugId(value) {
  return String(value == null ? "" : value)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function hashText(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function timeOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function cloneContent(content) {
  return {
    instructions: content.instructions,
    steps: content.steps.map((s) => ({ ...s })),
  };
}

export function emptySkillsState() {
  return { v: 1, skills: [] };
}

// Instructions (short text) plus optional workflow steps. Returns null when
// there is nothing usable. Steps use the workflow step shape.
export function sanitizeContent(input) {
  let instructions = "";
  let rawSteps = [];
  if (typeof input === "string") {
    instructions = input;
  } else if (input && typeof input === "object") {
    instructions = input.instructions != null ? input.instructions : input.body != null ? input.body : input.text != null ? input.text : "";
    rawSteps = Array.isArray(input.steps) ? input.steps : [];
  }
  instructions = String(instructions == null ? "" : instructions).trim().slice(0, SKILL_TEXT_MAX);
  const steps = [];
  for (const raw of rawSteps) {
    const step = readStep(raw);
    if (!step) continue;
    steps.push(step);
    if (steps.length >= SKILL_STEPS_MAX) break;
  }
  if (!instructions && !steps.length) return null;
  return { instructions, steps };
}

export function sanitizeSkillInput(input) {
  if (!input || typeof input !== "object") return null;
  const name = oneLine(input.name, SKILL_NAME_MAX);
  if (!name) return null;
  const description = oneLine(input.description, SKILL_DESC_MAX);
  const content =
    input.content !== undefined
      ? sanitizeContent(input.content)
      : sanitizeContent({ instructions: input.instructions, steps: input.steps });
  if (!content) return null;
  const id = slugId(input.id) || slugId(name) || `skill-${hashText(name)}`;
  return { id, name, description, content };
}

function normalizeVersion(raw, index) {
  if (!raw || typeof raw !== "object") return null;
  const content = sanitizeContent(raw.content);
  if (!content) return null;
  const n = Number(raw.v);
  const v = Number.isInteger(n) && n > 0 ? n : index + 1;
  const createdAt = timeOr(raw.createdAt, 0);
  const approvedAt = timeOr(raw.approvedAt, null);
  return {
    v,
    content,
    createdAt,
    approvedAt,
    testedAt: timeOr(raw.testedAt, null),
    testPassed: raw.testPassed === true && approvedAt != null,
    note: oneLine(raw.note, SKILL_NOTE_MAX),
  };
}

// A stored skill must be named and must have at least one usable version.
// "approved" means the active version is an approved one; an unknown or
// inconsistent status can never make unapproved content active.
export function normalizeSkill(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = oneLine(raw.name, SKILL_NAME_MAX);
  if (!name) return null;
  const id = slugId(raw.id) || slugId(name) || `skill-${hashText(name)}`;
  const seenV = new Set();
  const versions = [];
  (Array.isArray(raw.versions) ? raw.versions : []).forEach((item, i) => {
    const v = normalizeVersion(item, i);
    if (!v || seenV.has(v.v)) return;
    seenV.add(v.v);
    versions.push(v);
  });
  versions.sort((a, b) => a.v - b.v);
  const kept = versions.slice(-SKILL_VERSIONS_MAX);
  if (!kept.length) return null;
  const approvedOnes = kept.filter((v) => v.approvedAt != null);
  let status = SKILL_STATUSES.includes(raw.status) ? raw.status : "proposed";
  let activeVersion = null;
  if (status === "approved") {
    const wanted = approvedOnes.find((v) => v.v === Number(raw.activeVersion));
    if (wanted) activeVersion = wanted.v;
    else if (approvedOnes.length) activeVersion = approvedOnes[approvedOnes.length - 1].v;
    else status = "proposed";
  } else if (status === "proposed") {
    activeVersion = null;
  } else if (status === "rejected") {
    activeVersion = null;
  }
  const createdAt = timeOr(raw.createdAt, kept[0].createdAt || 0);
  const updatedAt = Math.max(timeOr(raw.updatedAt, createdAt), createdAt);
  const skill = {
    id,
    name,
    description: oneLine(raw.description, SKILL_DESC_MAX),
    status,
    activeVersion,
    createdAt,
    updatedAt,
    versions: kept,
  };
  if (raw.lastRollback && typeof raw.lastRollback === "object") {
    const at = timeOr(raw.lastRollback.at, null);
    const to = Number(raw.lastRollback.to);
    const from = Number(raw.lastRollback.from);
    if (at && kept.some((v) => v.v === to && v.approvedAt != null)) {
      skill.lastRollback = { at, from: Number.isInteger(from) ? from : null, to };
    }
  }
  return skill;
}

// Tolerant reader: accepts the stored object or a bare array of skills.
export function readSkillsState(raw) {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray(raw.skills) ? raw.skills : [];
  const seen = new Set();
  const skills = [];
  for (const item of list) {
    const skill = normalizeSkill(item);
    if (!skill || seen.has(skill.id)) continue;
    seen.add(skill.id);
    skills.push(skill);
    if (skills.length >= SKILLS_MAX) break;
  }
  return { v: 1, skills };
}

function writeState(skills) {
  return { v: 1, skills };
}

// A new proposal. It is stored as status "proposed" with an unapproved first
// version; it can never go active from here.
export function proposeSkill(state, proposal, { now = Date.now() } = {}) {
  const current = readSkillsState(state);
  const clean = sanitizeSkillInput(proposal);
  if (!clean) return current;
  const ts = timeOr(now, Date.now());
  const existing = current.skills.find((s) => s.id === clean.id);
  if (existing) {
    // Same id: this is a new proposed version of that skill. Keep any active
    // approved version; only an explicit approve can switch to the new one.
    const nextV = existing.versions.reduce((m, v) => Math.max(m, v.v), 0) + 1;
    const version = {
      v: nextV,
      content: clean.content,
      createdAt: ts,
      approvedAt: null,
      testedAt: null,
      testPassed: false,
      note: "Proposed change",
    };
    const versions = trimVersions([...existing.versions, version], existing.activeVersion).map((v) => ({ ...v }));
    const updated = {
      ...existing,
      name: clean.name,
      description: clean.description,
      // An approved skill stays approved on its old active version until the
      // new proposal passes review. A rejected one returns to "proposed".
      status: existing.status === "approved" ? "approved" : "proposed",
      versions,
      updatedAt: ts,
    };
    return writeState(current.skills.map((s) => (s.id === updated.id ? updated : s)));
  }
  const skill = {
    id: uniqueId(current.skills, clean.id),
    name: clean.name,
    description: clean.description,
    status: "proposed",
    activeVersion: null,
    createdAt: ts,
    updatedAt: ts,
    versions: [
      {
        v: 1,
        content: clean.content,
        createdAt: ts,
        approvedAt: null,
        testedAt: null,
        testPassed: false,
        note: "Proposed",
      },
    ],
  };
  const skills = [...current.skills, skill];
  if (skills.length > SKILLS_MAX) skills.shift();
  return writeState(skills);
}

function uniqueId(skills, base) {
  if (!skills.some((s) => s.id === base)) return base;
  for (let i = 2; i < 1000; i++) {
    const id = `${base}-${i}`.slice(0, 40);
    if (!skills.some((s) => s.id === id)) return id;
  }
  return `skill-${hashText(base + skills.length)}`;
}

function trimVersions(versions, keepV) {
  const sorted = [...versions].sort((a, b) => a.v - b.v);
  let kept = sorted.slice(-SKILL_VERSIONS_MAX);
  if (keepV != null && !kept.some((v) => v.v === keepV)) {
    const active = sorted.find((v) => v.v === keepV);
    if (active) kept = [active, ...kept.slice(1)].sort((a, b) => a.v - b.v);
  }
  return kept;
}

export function getSkill(state, id) {
  return readSkillsState(state).skills.find((s) => s.id === id) || null;
}

export function listSkills(state) {
  return readSkillsState(state).skills;
}

// A test run must report ok === true before an approval is accepted.
export function reviewSkill(testResult) {
  if (!testResult || typeof testResult !== "object") {
    return { ok: false, reason: "The skill was not tested. Run a test first." };
  }
  if (testResult.ok !== true) {
    const why = oneLine(testResult.error || testResult.reason || "The test run failed.", 200);
    return { ok: false, reason: `The test did not pass: ${why}` };
  }
  return { ok: true };
}

// Approve the latest version (or an explicit version). Without a passing test
// result the state is returned unchanged.
export function approveSkill(state, id, { now = Date.now(), testResult, version } = {}) {
  const current = readSkillsState(state);
  if (!reviewSkill(testResult).ok) return current;
  const skills = current.skills.map((skill) => {
    if (skill.id !== id) return skill;
    const latest = skill.versions[skill.versions.length - 1];
    const target = version == null ? latest : skill.versions.find((v) => v.v === Number(version));
    if (!target) return skill;
    const ts = timeOr(now, Date.now());
    const approvedAt = target.approvedAt != null ? target.approvedAt : ts;
    const versions = skill.versions.map((v) =>
      v.v === target.v
        ? { ...v, approvedAt, testedAt: ts, testPassed: true }
        : v,
    );
    return { ...skill, status: "approved", activeVersion: target.v, versions, updatedAt: ts };
  });
  return writeState(skills);
}

// Decline a proposal. A skill with an active approved version is left alone;
// use rollback or removeSkill for that.
export function rejectSkill(state, id, { now = Date.now() } = {}) {
  const current = readSkillsState(state);
  const ts = timeOr(now, Date.now());
  const skills = current.skills.map((skill) => {
    if (skill.id !== id || skill.status === "approved" || skill.activeVersion != null) return skill;
    return { ...skill, status: "rejected", updatedAt: ts };
  });
  return writeState(skills);
}

// Change a skill: the change becomes a new proposed version. An approved
// active version stays active until the user approves the new version.
export function updateSkill(state, id, changes, { now = Date.now() } = {}) {
  const current = readSkillsState(state);
  const existing = current.skills.find((s) => s.id === id);
  if (!existing) return current;
  const patch = changes && typeof changes === "object" ? changes : {};
  const latest = existing.versions[existing.versions.length - 1];
  const content =
    patch.content !== undefined
      ? patch.content
      : patch.instructions !== undefined || patch.steps !== undefined
        ? { instructions: patch.instructions != null ? patch.instructions : latest.content.instructions, steps: patch.steps != null ? patch.steps : latest.content.steps }
        : latest.content;
  const clean = sanitizeSkillInput({
    id: existing.id,
    name: patch.name !== undefined ? patch.name : existing.name,
    description: patch.description !== undefined ? patch.description : existing.description,
    content,
  });
  if (!clean) return current;
  const ts = timeOr(now, Date.now());
  const nextV = existing.versions.reduce((m, v) => Math.max(m, v.v), 0) + 1;
  const version = {
    v: nextV,
    content: clean.content,
    createdAt: ts,
    approvedAt: null,
    testedAt: null,
    testPassed: false,
    note: oneLine(patch.note, SKILL_NOTE_MAX) || "Changed",
  };
  const versions = trimVersions([...existing.versions, version], existing.activeVersion).map((v) => ({ ...v }));
  const updated = {
    ...existing,
    name: clean.name,
    description: clean.description,
    status: existing.status === "approved" ? "approved" : "proposed",
    versions,
    updatedAt: ts,
  };
  return writeState(current.skills.map((s) => (s.id === id ? updated : s)));
}

// Go back to an older approved version. A version that was never approved can
// not be activated by a rollback.
export function rollbackSkill(state, id, version, { now = Date.now() } = {}) {
  const current = readSkillsState(state);
  const ts = timeOr(now, Date.now());
  const skills = current.skills.map((skill) => {
    if (skill.id !== id) return skill;
    const target = skill.versions.find((v) => v.v === Number(version));
    if (!target || target.approvedAt == null) return skill;
    return {
      ...skill,
      status: "approved",
      activeVersion: target.v,
      lastRollback: { at: ts, from: skill.activeVersion, to: target.v },
      updatedAt: ts,
    };
  });
  return writeState(skills);
}

export function removeSkill(state, id) {
  const current = readSkillsState(state);
  return writeState(current.skills.filter((s) => s.id !== id));
}

// The only content the agent may trust: an approved skill's active version.
// Returns null when the skill is missing, not approved, or the active version
// is not an approved one.
export function getActiveSkill(state, id) {
  const skill = getSkill(state, id);
  if (!skill || skill.status !== "approved" || skill.activeVersion == null) return null;
  const version = skill.versions.find((v) => v.v === skill.activeVersion);
  if (!version || version.approvedAt == null) return null;
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    version: version.v,
    content: cloneContent(version.content),
  };
}

export function getActiveSkills(state) {
  return listSkills(state)
    .map((s) => getActiveSkill(state, s.id))
    .filter(Boolean);
}
