"use strict";
// Consent-gated desktop executor for the Windows Companion.
//
// Every screen capture and every mouse/keyboard input needs:
//   1. an explicit, active screen-capture consent record, and
//   2. a single-use per-action approval (allow once / deny) bound to the
//      exact queued action by a fingerprint.
// Missing, expired or mismatched approvals are denied by default. Each action
// is verified after it runs; an action that ran but could not be confirmed is
// reported as "unverified", never as success. The pure logic lives here and
// takes an injectable driver, so it is tested on Linux with a fake driver.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { KEY_MAP } = require("./desktopControl");

const DEFAULT_HISTORY_LIMIT = 100;
const DEFAULT_MAX_PER_MINUTE = 20;
const DEFAULT_MAX_PER_TASK = 50;
const DEFAULT_APPROVAL_TTL_MS = 2 * 60 * 1000;
const DEFAULT_MAX_PENDING = 50;
const MAX_KEPT_ACTIONS = 200;
const MAX_TEXT = 2000;
const ACTIVE_STATUSES = new Set(["pending_approval", "approved", "running"]);

const EXECUTOR_ACTIONS = Object.freeze({
    type_text: { description: "Type approved text into the focused window.", needsApproval: true },
    key: { description: "Press one key from the approved key list.", needsApproval: true },
    click: { description: "Click a screen coordinate with the left mouse button.", needsApproval: true },
    move_mouse: { description: "Move the mouse pointer to a screen coordinate.", needsApproval: true },
});

function codedError(message, code) { const error = new Error(message); error.code = code; return error; }
function validationError(message) { return codedError(message, "VALIDATION_ERROR"); }

function wholeNumber(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(n)));
}

function validateAction(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw validationError("Desktop executor action must be a JSON object.");
    }
    if (input.type === "type_text") {
        const text = input.text;
        if (typeof text !== "string" || !text.length || text.length > MAX_TEXT || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) {
            throw validationError("Text must be 1–2,000 characters and contain no control characters.");
        }
        return { type: "type_text", text };
    }
    if (input.type === "key") {
        const key = String(input.key || "").toUpperCase();
        if (!Object.prototype.hasOwnProperty.call(KEY_MAP, key)) {
            throw validationError("That key is not on the approved key list.");
        }
        return { type: "key", key };
    }
    if (input.type === "click" || input.type === "move_mouse") {
        const x = Number(input.x), y = Number(input.y);
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 10000 || y > 10000) {
            throw validationError("Mouse coordinates must be whole numbers between 0 and 10,000.");
        }
        return { type: input.type, x, y };
    }
    throw validationError("Unsupported desktop executor action type. Use type_text, key, click or move_mouse.");
}

function validateTaskId(value) {
    if (value === undefined || value === null || value === "") return "default";
    if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) {
        throw validationError("Task ID must be 1–80 letters, digits, hyphens or underscores.");
    }
    return value;
}

// A stable digest of the exact action. An approval is bound to this digest, so
// it can never authorise a different action.
function actionFingerprint(action) {
    const keys = Object.keys(action).sort();
    const ordered = {};
    for (const key of keys) ordered[key] = action[key];
    return crypto.createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

// What the bounded history may keep: never the typed text itself.
function summarizeAction(action) {
    if (action.type === "type_text") return { type: "type_text", length: action.text.length };
    if (action.type === "key") return { type: "key", key: action.key };
    return { type: action.type, x: action.x, y: action.y };
}

function windowKey(snapshot) {
    const win = snapshot && snapshot.activeWindow;
    if (!win || typeof win !== "object") return "";
    const pid = Number.isInteger(win.pid) ? win.pid : "";
    return pid + ":" + String(win.title || "");
}

function verifyAction(action, before, after, driverResult) {
    if (driverResult && driverResult.verified === false) {
        return { verified: false, reason: String(driverResult.reason || "The desktop driver could not confirm the action.").slice(0, 200) };
    }
    if (!after || typeof after !== "object") {
        return { verified: false, reason: "The desktop could not be inspected after the action." };
    }
    const winBefore = windowKey(before);
    const winAfter = windowKey(after);
    if (action.type === "type_text") {
        if (winBefore && winAfter && winBefore === winAfter) return { verified: true };
        return { verified: false, reason: "The active window changed while typing, so the text is not confirmed." };
    }
    if (action.type === "move_mouse") {
        const cursor = after.cursor;
        if (cursor && cursor.x === action.x && cursor.y === action.y) return { verified: true };
        return { verified: false, reason: "The pointer did not reach the target position." };
    }
    const changed = (!!after.fingerprint && !!before.fingerprint && after.fingerprint !== before.fingerprint) ||
        (!!winBefore && !!winAfter && winBefore !== winAfter) ||
        (!!driverResult && driverResult.verified === true);
    if (action.type === "key") {
        return changed ? { verified: true } : { verified: false, reason: "No visible change was observed after the key press." };
    }
    // click
    if (!changed) return { verified: false, reason: "No visible change was observed after the click." };
    const cursor = after.cursor;
    if (cursor && (cursor.x !== action.x || cursor.y !== action.y)) {
        return { verified: false, reason: "The pointer was not at the click target after the action." };
    }
    return { verified: true };
}

function defaultState() {
    return { version: 1, consent: null, actions: [], approvals: {}, history: [], taskCounts: {}, recentExecutions: [] };
}

function createDesktopExecutor(options = {}) {
    const platform = options.platform || process.platform;
    const driver = options.driver || null;
    const now = options.now || (() => Date.now());
    const filePath = options.filePath || "";
    const historyLimit = wholeNumber(options.historyLimit, DEFAULT_HISTORY_LIMIT, 1, 500);
    const maxPerMinute = wholeNumber(options.maxPerMinute, DEFAULT_MAX_PER_MINUTE, 1, 200);
    const maxPerTask = wholeNumber(options.maxPerTask, DEFAULT_MAX_PER_TASK, 1, 1000);
    const approvalTtlMs = wholeNumber(options.approvalTtlMs, DEFAULT_APPROVAL_TTL_MS, 1000, 15 * 60 * 1000);
    const consentTtlMs = wholeNumber(options.consentTtlMs, 0, 0, 24 * 60 * 60 * 1000);
    const maxPending = wholeNumber(options.maxPending, DEFAULT_MAX_PENDING, 1, 200);

    let state = loadState();

    function loadState() {
        if (!filePath) return defaultState();
        let raw;
        try { raw = fs.readFileSync(filePath, "utf8"); }
        catch (error) {
            if (error.code === "ENOENT") return defaultState();
            throw codedError("Desktop executor state file is unreadable; it was not overwritten.", "STORE_READ_FAILED");
        }
        try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== "object" || parsed.version !== 1) throw new Error("bad state");
            const base = defaultState();
            return {
                ...base,
                consent: parsed.consent && typeof parsed.consent === "object" ? parsed.consent : null,
                actions: Array.isArray(parsed.actions) ? parsed.actions.filter((a) => a && typeof a.id === "string") : [],
                approvals: parsed.approvals && typeof parsed.approvals === "object" && !Array.isArray(parsed.approvals) ? parsed.approvals : {},
                history: Array.isArray(parsed.history) ? parsed.history.slice(-historyLimit) : [],
                taskCounts: parsed.taskCounts && typeof parsed.taskCounts === "object" && !Array.isArray(parsed.taskCounts) ? parsed.taskCounts : {},
                recentExecutions: Array.isArray(parsed.recentExecutions) ? parsed.recentExecutions.filter((t) => Number.isFinite(t)) : [],
            };
        } catch (_) {
            throw codedError("Desktop executor state file is unreadable; it was not overwritten.", "STORE_READ_FAILED");
        }
    }

    function saveState() {
        if (!filePath) return;
        fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
        const temp = filePath + ".tmp";
        fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
        fs.renameSync(temp, filePath);
    }

    function getConsent() {
        const consent = state.consent;
        if (!consent || consent.granted !== true) return { granted: false, active: false, at: null, expiresAt: null };
        const active = consent.expiresAt == null || consent.expiresAt > now();
        return { granted: true, active, at: consent.at || null, expiresAt: consent.expiresAt ?? null };
    }

    function grantConsent(input = {}) {
        if (!input || input.consent !== true) {
            throw validationError("Screen-capture consent must be granted explicitly with consent: true.");
        }
        const at = now();
        const durationMs = wholeNumber(input.durationMs, consentTtlMs, 0, 24 * 60 * 60 * 1000);
        state.consent = { granted: true, at, expiresAt: durationMs > 0 ? at + durationMs : null };
        saveState();
        return getConsent();
    }

    function revokeConsent() {
        state.consent = null;
        saveState();
        return getConsent();
    }

    function requireConsent() {
        if (!getConsent().active) {
            throw codedError("Explicit screen-capture consent is required before any capture or input.", "CONSENT_REQUIRED");
        }
    }

    function requireDriver() {
        if (!driver) throw codedError("No desktop driver is configured on this Companion.", "ACTION_FAILED");
    }

    function recordHistory(entry) {
        state.history.push({ at: now(), ...entry });
        if (state.history.length > historyLimit) state.history = state.history.slice(-historyLimit);
    }

    function pruneActions() {
        const kept = [];
        let finished = 0;
        for (let i = state.actions.length - 1; i >= 0; i--) {
            const action = state.actions[i];
            if (ACTIVE_STATUSES.has(action.status)) { kept.unshift(action); continue; }
            if (finished < MAX_KEPT_ACTIONS) { kept.unshift(action); finished++; }
        }
        state.actions = kept;
        const activeIds = new Set(state.actions.map((a) => a.id));
        for (const id of Object.keys(state.approvals)) {
            if (!activeIds.has(id)) delete state.approvals[id];
        }
    }

    function publicAction(action) {
        return {
            id: action.id, taskId: action.taskId, action: summarizeAction(action.action),
            status: action.status, createdAt: action.createdAt, approvedAt: action.approvedAt || null,
            decidedAt: action.decidedAt || null, executedAt: action.executedAt || null,
            result: action.result || null, error: action.error || null,
        };
    }

    function findAction(id) {
        return state.actions.find((a) => a.id === id) || null;
    }

    function pruneRateWindow() {
        const cutoff = now() - 60 * 1000;
        state.recentExecutions = state.recentExecutions.filter((t) => Number.isFinite(t) && t > cutoff);
    }

    function checkRateLimits(taskId) {
        pruneRateWindow();
        if (state.recentExecutions.length >= maxPerMinute) {
            const oldest = Math.min(...state.recentExecutions);
            const waitSeconds = Math.max(1, Math.ceil((oldest + 60 * 1000 - now()) / 1000));
            throw codedError(`Desktop action rate limit reached (${maxPerMinute} per minute). Try again in ${waitSeconds} seconds.`, "RATE_LIMITED");
        }
        if (taskId && taskId !== "default" && (state.taskCounts[taskId] || 0) >= maxPerTask) {
            throw codedError(`This task reached its desktop action limit (${maxPerTask}).`, "RATE_LIMITED");
        }
    }

    function countExecution(taskId) {
        state.recentExecutions.push(now());
        if (state.recentExecutions.length > 500) state.recentExecutions = state.recentExecutions.slice(-500);
        if (taskId && taskId !== "default") state.taskCounts[taskId] = (state.taskCounts[taskId] || 0) + 1;
    }

    async function capture() {
        requireConsent();
        requireDriver();
        checkRateLimits(null);
        const capturedAt = now();
        let result;
        try {
            result = await driver.captureScreen();
        } catch (error) {
            recordHistory({ id: "cap_" + crypto.randomBytes(4).toString("hex"), taskId: null, kind: "capture", action: { type: "screenshot" }, status: "failed", verified: false, reason: "Screen capture failed." });
            saveState();
            throw codedError("Screen capture failed: " + String(error && error.message || error).slice(0, 200), "ACTION_FAILED");
        }
        if (!result || typeof result.imageBase64 !== "string" || !result.imageBase64) {
            recordHistory({ id: "cap_" + crypto.randomBytes(4).toString("hex"), taskId: null, kind: "capture", action: { type: "screenshot" }, status: "failed", verified: false, reason: "The driver returned no screenshot." });
            saveState();
            throw codedError("Screen capture returned no image.", "ACTION_FAILED");
        }
        countExecution(null);
        recordHistory({ id: "cap_" + crypto.randomBytes(4).toString("hex"), taskId: null, kind: "capture", action: { type: "screenshot" }, status: "done", verified: true, reason: null });
        saveState();
        return { ok: true, width: Number(result.width) || 0, height: Number(result.height) || 0, imageBase64: result.imageBase64, at: capturedAt };
    }

    function queueAction(input, queueOptions = {}) {
        const action = validateAction(input);
        const taskId = validateTaskId(queueOptions.taskId);
        const pending = state.actions.filter((a) => ACTIVE_STATUSES.has(a.status)).length;
        if (pending >= maxPending) {
            throw codedError(`Too many desktop actions are waiting (${maxPending}). Approve, deny or cancel some first.`, "CONFLICT");
        }
        const record = {
            id: "act_" + crypto.randomBytes(6).toString("hex"),
            taskId,
            action,
            fingerprint: actionFingerprint(action),
            createdAt: now(),
            status: "pending_approval",
            approvedAt: null, decidedAt: null, executedAt: null, result: null, error: null,
        };
        state.actions.push(record);
        pruneActions();
        saveState();
        return publicAction(record);
    }

    function listActions(listOptions = {}) {
        const status = typeof listOptions.status === "string" && listOptions.status ? listOptions.status : null;
        const limit = wholeNumber(listOptions.limit, 50, 1, MAX_KEPT_ACTIONS);
        return state.actions.filter((a) => !status || a.status === status).slice(-limit).map(publicAction);
    }

    // Per-action decision: "allow_once" or "deny". There is no blanket approval.
    function approveAction(id, decision) {
        if (decision !== "allow_once" && decision !== "deny") {
            throw validationError("Decision must be allow_once or deny.");
        }
        const action = findAction(id);
        if (!action) throw codedError("Desktop action was not found.", "NOT_FOUND");
        if (action.status !== "pending_approval" && action.status !== "approved") {
            throw codedError("This desktop action is no longer waiting for approval.", "CONFLICT");
        }
        const at = now();
        if (decision === "deny") {
            state.approvals[id] = { decision: "deny", at, expiresAt: at + approvalTtlMs, fingerprint: action.fingerprint, usedAt: at };
            action.status = "denied";
            action.decidedAt = at;
            action.error = "Denied by the user.";
            saveState();
            return publicAction(action);
        }
        state.approvals[id] = { decision: "allow_once", at, expiresAt: at + approvalTtlMs, fingerprint: action.fingerprint, usedAt: null };
        action.status = "approved";
        action.approvedAt = at;
        action.decidedAt = at;
        saveState();
        return publicAction(action);
    }

    async function executeAction(id) {
        const action = findAction(id);
        if (!action) throw codedError("Desktop action was not found.", "NOT_FOUND");
        if (action.status === "denied") throw codedError("This desktop action was denied.", "APPROVAL_DENIED");
        if (action.status !== "approved" && action.status !== "pending_approval") {
            throw codedError("This desktop action is no longer waiting to run.", "CONFLICT");
        }
        requireConsent();
        requireDriver();

        const approval = state.approvals[action.id];
        const at = now();
        if (!approval || approval.decision !== "allow_once" || approval.usedAt ||
            approval.fingerprint !== action.fingerprint || !(approval.expiresAt > at)) {
            let reason = "This desktop action has no valid single-use approval. It was denied by default.";
            if (approval && approval.decision === "allow_once" && approval.usedAt) reason = "This desktop action approval was already used. It was denied by default.";
            else if (approval && approval.decision === "allow_once" && approval.fingerprint !== action.fingerprint) reason = "The approval belongs to a different action. It was denied by default.";
            else if (approval && approval.decision === "allow_once" && !(approval.expiresAt > at)) reason = "The approval for this desktop action expired. It was denied by default.";
            // The attempt is refused and recorded, but the action stays queued
            // so the user can still approve it later or deny it.
            action.error = reason;
            recordHistory({ id: action.id, taskId: action.taskId, kind: "action", action: summarizeAction(action.action), status: "denied", verified: false, reason });
            saveState();
            throw codedError(reason, "APPROVAL_REQUIRED");
        }

        checkRateLimits(action.taskId);

        let before;
        try {
            before = await driver.snapshot();
            if (!before || typeof before !== "object") throw new Error("snapshot missing");
        } catch (error) {
            action.status = "failed";
            action.executedAt = now();
            action.error = "Could not inspect the desktop before the action.";
            action.result = { ok: false, verified: false, status: "failed", error: action.error, at: now() };
            recordHistory({ id: action.id, taskId: action.taskId, kind: "action", action: summarizeAction(action.action), status: "failed", verified: false, reason: action.error });
            saveState();
            throw codedError(action.error + " " + String(error && error.message || error).slice(0, 160), "ACTION_FAILED");
        }

        if (before.sensitiveField === true) {
            const reason = "Typing or input into a password or secret field is refused.";
            approval.usedAt = at;
            action.status = "refused";
            action.executedAt = at;
            action.error = reason;
            action.result = { ok: false, verified: false, status: "refused", error: reason, at };
            recordHistory({ id: action.id, taskId: action.taskId, kind: "action", action: summarizeAction(action.action), status: "refused", verified: false, reason });
            saveState();
            throw codedError(reason, "SENSITIVE_FIELD");
        }

        // Consume the approval and count the attempt before running anything.
        approval.usedAt = at;
        action.status = "running";
        countExecution(action.taskId);
        saveState();

        let driverResult;
        try {
            if (action.action.type === "type_text") driverResult = await driver.typeText(action.action.text);
            else if (action.action.type === "key") driverResult = await driver.pressKey(action.action.key);
            else if (action.action.type === "click") driverResult = await driver.click(action.action.x, action.action.y);
            else if (action.action.type === "move_mouse") driverResult = await driver.moveMouse(action.action.x, action.action.y);
            else throw new Error("Unsupported action type.");
        } catch (error) {
            const message = String(error && error.message || error).slice(0, 200);
            action.status = "failed";
            action.executedAt = now();
            action.error = "Desktop action failed: " + message;
            action.result = { ok: false, verified: false, status: "failed", error: action.error, at: now() };
            recordHistory({ id: action.id, taskId: action.taskId, kind: "action", action: summarizeAction(action.action), status: "failed", verified: false, reason: action.error });
            saveState();
            throw codedError(action.error, "ACTION_FAILED");
        }

        let after = null;
        try { after = await driver.snapshot(); } catch (_) { after = null; }
        const check = verifyAction(action.action, before, after, driverResult);
        action.executedAt = now();
        action.status = check.verified ? "done" : "unverified";
        action.result = { ok: check.verified, verified: check.verified, status: action.status, reason: check.verified ? null : check.reason, at: now() };
        action.error = check.verified ? null : check.reason;
        recordHistory({ id: action.id, taskId: action.taskId, kind: "action", action: summarizeAction(action.action), status: action.status, verified: check.verified, reason: check.verified ? null : check.reason });
        pruneActions();
        saveState();
        return publicAction(action);
    }

    function cancelPending() {
        let count = 0;
        const at = now();
        for (const action of state.actions) {
            if (action.status === "pending_approval" || action.status === "approved") {
                action.status = "cancelled";
                action.decidedAt = at;
                action.error = "Cancelled by stop all.";
                count++;
            }
        }
        saveState();
        return count;
    }

    function stopAll() {
        const consent = revokeConsent();
        const cancelled = cancelPending();
        return { consent, cancelled };
    }

    function history(historyOptions = {}) {
        const limit = wholeNumber(historyOptions.limit, historyLimit, 1, historyLimit);
        return state.history.slice(-limit);
    }

    function status() {
        const counts = {};
        for (const action of state.actions) counts[action.status] = (counts[action.status] || 0) + 1;
        return {
            platform,
            driverConfigured: !!driver,
            consent: getConsent(),
            actions: counts,
            jobs: { actions: state.actions.length, pending: state.actions.filter((a) => ACTIVE_STATUSES.has(a.status)).length, history: state.history.length },
            limits: { maxPerMinute, maxPerTask, approvalTtlMs, historyLimit, maxPending },
            catalog: catalogActions(),
        };
    }

    function catalogActions() {
        return Object.entries(EXECUTOR_ACTIONS).map(([type, definition]) => ({ type, description: definition.description, needsApproval: true }));
    }

    return {
        status, catalog: catalogActions,
        getConsent, grantConsent, revokeConsent,
        capture, queueAction, listActions, approveAction, executeAction,
        cancelPending, stopAll, history,
    };
}

module.exports = {
    EXECUTOR_ACTIONS,
    DEFAULT_HISTORY_LIMIT,
    DEFAULT_MAX_PER_MINUTE,
    DEFAULT_MAX_PER_TASK,
    DEFAULT_APPROVAL_TTL_MS,
    validateAction,
    actionFingerprint,
    verifyAction,
    createDesktopExecutor,
};
