// Workflow step editor and dry-run preview.
//
// The stored workflow shape (DEFAULT_CONFIG.workflows) is:
//   { id, name, startUrl, steps: [{ action, description, selector?, text?, url?, ... }] }
// Recorded steps carry only `action` and `description`; the replay prompt tells
// the agent each described step. The editor can add a selector, text, URL or
// wait time for a precise step. An edited step keeps `description` so older
// replays still work.
//
// A dry run only makes a preview: it highlights the elements a click, type or
// select step targets. It never clicks, types, submits or navigates. Steps that
// would fill a password, card or other secret field are marked blocked, their
// secret text is left out of the preview, and executableSteps() skips them.
//
// Pure module (no chrome.* APIs), unit-tested in Node.

import { redactStep } from "./redact.js";

export const WORKFLOW_NAME_MAX = 80;
export const WORKFLOW_STEPS_MAX = 100;
export const STEP_DESC_MAX = 300;
export const STEP_TEXT_MAX = 500;
export const STEP_URL_MAX = 500;
export const STEP_SELECTOR_MAX = 300;
export const STEP_WAIT_MAX_MS = 10 * 60 * 1000;

// Actions the recorder writes (click, type, select, key, navigate) plus wait
// and scroll. Anything else is rejected by the editor.
export const WORKFLOW_ACTIONS = ["click", "type", "select", "key", "navigate", "wait", "scroll"];

const SECRET_WORD_RE =
  /\b(password|passwd|pwd|passcode|passwort|kennwort|mot de passe|card|cardnumber|ccnum|cc.?number|cvv2?|cvc2?|csc|security (code|answer)|pin|otp|2fa|one.?time|verification code|sms code|auth(entication)? code|api key|access token|secret|ssn|social security)\b|mm ?\/ ?yy/i;

// Strings that look like a credential even when the field name is innocent.
const SECRET_TEXT_PATTERNS = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/, // OpenAI-style keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/, // GitHub tokens
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, // Slack tokens
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key ids
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/, // JWTs
  /\b\d{3}-\d{2}-\d{4}\b/, // US social security number
];

function oneLine(value, max) {
  const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

function hashText(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function isHttpUrl(value) {
  try {
    const u = new URL(String(value || ""));
    return (u.protocol === "http:" || u.protocol === "https:") && !!u.hostname;
  } catch {
    return false;
  }
}

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

export function looksLikeCardNumber(value) {
  const digits = String(value == null ? "" : value).replace(/[\s-]/g, "");
  return /^\d{13,19}$/.test(digits) && luhn(digits);
}

export function looksLikeSecretText(value) {
  const s = String(value == null ? "" : value);
  if (!s) return false;
  if (looksLikeCardNumber(s)) return true;
  return SECRET_TEXT_PATTERNS.some((re) => re.test(s));
}

// A selector points at a password field when it names an input[type=password]
// or says password / secret / card / cvv / otp and so on.
export function isSecretSelector(selector) {
  const s = String(selector == null ? "" : selector);
  if (!s) return false;
  if (/type\s*=\s*["']?password/i.test(s)) return true;
  const spaced = s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-\[\]"'=.:#]/g, " ");
  return SECRET_WORD_RE.test(spaced);
}

// The secret-field guard for one step. Only steps that write a value (type,
// select, key) can fill a field; click and navigate never carry a secret.
export function guardSecretStep(step) {
  const s = step || {};
  if (!["type", "select", "key"].includes(s.action)) return { secretField: false, blocked: false, reason: "" };
  if (isSecretSelector(s.selector)) {
    return { secretField: true, blocked: true, reason: "This step targets a password or secret field. The user must fill it." };
  }
  if (SECRET_WORD_RE.test(String(s.description || ""))) {
    return { secretField: true, blocked: true, reason: "This step names a password, card or secret field. The user must fill it." };
  }
  if (s.action === "type" && looksLikeSecretText(s.text)) {
    return { secretField: true, blocked: true, reason: "The text to type looks like a card number or a key. It is not shown and not replayed." };
  }
  if (s.action === "type" && SECRET_WORD_RE.test(String(s.text || ""))) {
    return { secretField: true, blocked: true, reason: "The text to type looks like a password or code. It is not shown and not replayed." };
  }
  return { secretField: false, blocked: false, reason: "" };
}

// One step, or null when it is not a step with a known action. Unknown fields
// are dropped; every text field is bounded.
export function readStep(raw) {
  if (!raw || typeof raw !== "object") return null;
  const action = String(raw.action == null ? "" : raw.action).trim().toLowerCase();
  if (!WORKFLOW_ACTIONS.includes(action)) return null;
  const step = { action, description: oneLine(raw.description, STEP_DESC_MAX) };
  const selector = oneLine(raw.selector, STEP_SELECTOR_MAX);
  const text = String(raw.text == null ? "" : raw.text).slice(0, STEP_TEXT_MAX);
  const url = oneLine(raw.url, STEP_URL_MAX);
  const value = oneLine(raw.value, 200);
  const key = oneLine(raw.key, 30);
  if (selector) step.selector = selector;
  if (text) step.text = text;
  if (url) step.url = url;
  if (value) step.value = value;
  if (key) step.key = key;
  if (action === "wait") {
    const ms = Number(raw.ms);
    if (Number.isFinite(ms) && ms > 0) step.ms = Math.min(STEP_WAIT_MAX_MS, Math.round(ms));
  }
  return step;
}

// Tolerant reader for the real stored shape. Returns null only for a non-object.
export function readWorkflow(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const name = oneLine(raw.name, WORKFLOW_NAME_MAX) || "Untitled workflow";
  const startUrl = isHttpUrl(raw.startUrl) ? String(raw.startUrl).trim().slice(0, STEP_URL_MAX) : "";
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 80) : `wf-${hashText(`${name}|${startUrl}`)}`;
  const steps = [];
  for (const item of Array.isArray(raw.steps) ? raw.steps : []) {
    const step = readStep(item);
    if (!step) continue;
    steps.push(step);
    if (steps.length >= WORKFLOW_STEPS_MAX) break;
  }
  return { id, name, startUrl, steps };
}

function cloneWorkflow(wf) {
  return {
    id: wf.id,
    name: wf.name,
    startUrl: wf.startUrl,
    steps: wf.steps.map((s) => ({ ...s })),
  };
}

export function editStep(workflow, index, changes) {
  const wf = readWorkflow(workflow);
  if (!wf) return null;
  const next = cloneWorkflow(wf);
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= next.steps.length) return next;
  const patch = changes && typeof changes === "object" ? changes : {};
  const merged = { ...next.steps[i] };
  for (const field of ["action", "description", "selector", "text", "url", "value", "key", "ms"]) {
    if (Object.prototype.hasOwnProperty.call(patch, field)) {
      if (patch[field] === undefined || patch[field] === null) delete merged[field];
      else merged[field] = patch[field];
    }
  }
  const clean = readStep(merged);
  if (clean) next.steps[i] = clean;
  return next;
}

export function addStep(workflow, step, at) {
  const wf = readWorkflow(workflow);
  if (!wf) return null;
  const next = cloneWorkflow(wf);
  const clean = readStep(step);
  if (!clean || next.steps.length >= WORKFLOW_STEPS_MAX) return next;
  let pos = at == null ? next.steps.length : Number(at);
  if (!Number.isInteger(pos)) pos = next.steps.length;
  pos = Math.max(0, Math.min(next.steps.length, pos));
  next.steps.splice(pos, 0, clean);
  return next;
}

export function removeStep(workflow, index) {
  const wf = readWorkflow(workflow);
  if (!wf) return null;
  const next = cloneWorkflow(wf);
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= next.steps.length) return next;
  next.steps.splice(i, 1);
  return next;
}

export function reorderStep(workflow, from, to) {
  const wf = readWorkflow(workflow);
  if (!wf) return null;
  const next = cloneWorkflow(wf);
  const a = Number(from);
  const b = Number(to);
  const n = next.steps.length;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= n || b >= n || a === b) return next;
  const [moved] = next.steps.splice(a, 1);
  next.steps.splice(b, 0, moved);
  return next;
}

// Move one step up (-1) or down (1).
export function moveStep(workflow, index, direction) {
  const wf = readWorkflow(workflow);
  if (!wf) return null;
  const delta = Number(direction) < 0 ? -1 : 1;
  return reorderStep(wf, index, Number(index) + delta);
}

// Check the raw workflow (before defaults hide an empty name). Each error names
// the step index (or -1 for the whole workflow) and a short code for the UI.
export function validateWorkflow(input) {
  const errors = [];
  const add = (index, field, code, message) => errors.push({ index, field, code, message });
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    add(-1, "workflow", "invalid", "Workflow must be an object.");
    return { ok: false, errors };
  }
  if (!String(input.name == null ? "" : input.name).trim()) {
    add(-1, "name", "name_required", "Give the workflow a name.");
  }
  if (String(input.startUrl == null ? "" : input.startUrl).trim() && !isHttpUrl(input.startUrl)) {
    add(-1, "startUrl", "bad_start_url", "The start address must be an http(s) link.");
  }
  const steps = Array.isArray(input.steps) ? input.steps : [];
  if (!steps.length) add(-1, "steps", "no_steps", "A workflow needs at least one step.");
  if (steps.length > WORKFLOW_STEPS_MAX) add(-1, "steps", "too_many_steps", `A workflow can hold at most ${WORKFLOW_STEPS_MAX} steps.`);
  steps.forEach((raw, i) => {
    if (!raw || typeof raw !== "object") {
      add(i, "step", "invalid_step", `Step ${i + 1} is not a step.`);
      return;
    }
    const action = String(raw.action == null ? "" : raw.action).trim().toLowerCase();
    if (!WORKFLOW_ACTIONS.includes(action)) {
      add(i, "action", "unknown_action", `Step ${i + 1} has an unknown action.`);
      return;
    }
    const description = String(raw.description == null ? "" : raw.description).trim();
    const selector = String(raw.selector == null ? "" : raw.selector).trim();
    if (["click", "select"].includes(action) && !selector && !description) {
      add(i, "selector", "missing_selector", `Step ${i + 1} (${action}) needs a selector or a description.`);
    }
    if (action === "type") {
      if (!selector && !description) add(i, "selector", "missing_selector", `Step ${i + 1} (type) needs a selector or a description.`);
      if (!raw.text && !description) add(i, "text", "missing_text", `Step ${i + 1} (type) needs text or a description.`);
    }
    if (action === "key" && !raw.key && !description) {
      add(i, "key", "missing_key", `Step ${i + 1} (key) needs a key name or a description.`);
    }
    if (action === "navigate") {
      const url = String(raw.url == null ? "" : raw.url).trim();
      if (url && !isHttpUrl(url)) add(i, "url", "bad_url", `Step ${i + 1} must open an http(s) link.`);
      if (!url && !description) add(i, "url", "missing_url", `Step ${i + 1} (navigate) needs an http(s) link or a description.`);
    }
    if (action === "wait") {
      const ms = Number(raw.ms);
      if (!Number.isFinite(ms) || ms <= 0) add(i, "ms", "bad_wait", `Step ${i + 1} (wait) needs a time in milliseconds.`);
      else if (ms > STEP_WAIT_MAX_MS) add(i, "ms", "bad_wait", `Step ${i + 1} (wait) is longer than ${STEP_WAIT_MAX_MS / 60000} minutes.`);
    }
  });
  return { ok: errors.length === 0, errors };
}

function actionLabel(action) {
  switch (action) {
    case "click":
      return "Click";
    case "type":
      return "Type";
    case "select":
      return "Choose";
    case "key":
      return "Key";
    case "navigate":
      return "Open";
    case "wait":
      return "Wait";
    case "scroll":
      return "Scroll";
    default:
      return "Step";
  }
}

// The dry-run preview. One entry per step, in order. Nothing here runs a tool:
// `highlight` means "draw a box around this element only", and `willSubmit`
// is always false. Blocked entries carry a reason and hide secret text.
export function dryRunPlan(input) {
  const wf = readWorkflow(input);
  if (!wf) return [];
  return wf.steps.map((step, index) => {
    const guard = guardSecretStep(step);
    const notes = [];
    const description = step.description ? redactStep(step.description) : "";
    let targetLabel = description;
    if (!targetLabel) {
      if (step.action === "navigate") targetLabel = step.url || "";
      else if (step.action === "wait") targetLabel = `${step.ms || 0} ms`;
      else targetLabel = step.selector || step.text || actionLabel(step.action);
    }
    if (step.action === "click" || step.action === "type" || step.action === "select") {
      if (step.selector) notes.push("Highlights the element only. Nothing is clicked or typed.");
      else notes.push("No selector saved; replay uses the step text.");
    } else if (step.action === "navigate") {
      notes.push("Checks the address only. The page does not change.");
    } else if (step.action === "wait") {
      notes.push(`Waits ${step.ms || 0} ms.`);
    } else if (step.action === "key") {
      notes.push("Sends a key only when the workflow really runs.");
    } else {
      notes.push("Preview only. Nothing runs.");
    }
    if (guard.blocked) notes.push(guard.reason);
    return {
      index,
      action: step.action,
      actionLabel: actionLabel(step.action),
      targetLabel,
      selector: step.selector || "",
      url: step.url || "",
      // A blocked step never echoes text that could be a secret.
      text: guard.blocked ? "" : step.text || "",
      highlight: !guard.blocked && !!step.selector && ["click", "type", "select"].includes(step.action),
      safe: !guard.blocked,
      blocked: guard.blocked,
      secretField: guard.secretField,
      reason: guard.reason,
      willSubmit: false,
      notes,
    };
  });
}

// Step indices a real run may execute: everything the guard did not block.
export function executableSteps(plan) {
  return (Array.isArray(plan) ? plan : []).filter((e) => e && e.safe === true && e.blocked !== true).map((e) => e.index);
}

export function dryRunSummary(plan) {
  const list = Array.isArray(plan) ? plan : [];
  const blocked = list.filter((e) => e.blocked).length;
  return {
    total: list.length,
    safe: list.length - blocked,
    blocked,
    secretFields: list.filter((e) => e.secretField).length,
    highlights: list.filter((e) => e.highlight).length,
    willSubmit: false,
  };
}
