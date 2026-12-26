"use strict";

// "Needs you" approval inbox for unattended (scheduled) runs.
//
// Idea from OpenWorker's public README: unattended runs never self-approve;
// their questions wait for a person. A parked request is stored here. When the
// user approves, the worker may run the task once more with a single-use grant
// that matches ONLY the parked origin + tool + button label; anything else
// asks (and parks) again. Adapted from Trust5 root src/common/approvals.js
// (MIT) for the React extension's CommonJS services.

const INBOX_MAX = 10;
const INBOX_TTL_MS = 24 * 60 * 60 * 1000;
const INBOX_PROMPT_MAX = 1000;

function oneLine(value, max) {
    const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

function normalizeOrigin(value) {
    const raw = String(value == null ? "" : value).trim();
    if (!raw) return "";
    try {
        const u = new URL(raw.includes("://") ? raw : "https://" + raw);
        if (u.protocol !== "http:" && u.protocol !== "https:") return "";
        return u.origin;
    } catch (_) {
        return "";
    }
}

function originLabel(value) {
    const origin = normalizeOrigin(value);
    if (!origin) return "";
    try {
        return new URL(origin).host.slice(0, 120);
    } catch (_) {
        return "";
    }
}

function safePageUrl(value) {
    const raw = String(value == null ? "" : value).trim();
    if (!raw) return "";
    try {
        const u = new URL(raw);
        if (u.protocol !== "http:" && u.protocol !== "https:") return "";
        u.hash = "";
        return u.href.slice(0, 500);
    } catch (_) {
        return "";
    }
}

// Tolerant of stored junk; anything missing its task, origin or tool is dropped.
function normalizeParkedRequest(raw, { now = Date.now() } = {}) {
    if (!raw || typeof raw !== "object") return null;
    const taskId = typeof raw.taskId === "string" && raw.taskId ? raw.taskId : null;
    const origin = normalizeOrigin(raw.origin);
    const toolName = oneLine(raw.toolName, 60);
    const createdAt = Number(raw.createdAt);
    if (!taskId || !origin || !toolName) return null;
    if (!Number.isFinite(createdAt) || createdAt <= 0) return null;
    if (now - createdAt > INBOX_TTL_MS) return null;
    return {
        id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 80) : `${taskId}:${createdAt}`,
        taskId,
        taskName: oneLine(raw.taskName, 80) || "Scheduled task",
        prompt: String(raw.prompt == null ? "" : raw.prompt).slice(0, INBOX_PROMPT_MAX),
        url: safePageUrl(raw.url),
        origin,
        toolName,
        label: oneLine(raw.label, 160),
        why: oneLine(raw.why, 160),
        sensitive: raw.sensitive === true,
        createdAt,
    };
}

function readInbox(raw, { now = Date.now() } = {}) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
        const clean = normalizeParkedRequest(item, { now });
        if (!clean || seen.has(clean.id)) continue;
        seen.add(clean.id);
        out.push(clean);
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out.slice(0, INBOX_MAX);
}

// One pending question per task: a newer park replaces the older one for that
// task, so repeated runs cannot pile up stale approvals.
function addInboxRequest(inbox, item, { now = Date.now(), max = INBOX_MAX } = {}) {
    const clean = normalizeParkedRequest(item, { now });
    const current = readInbox(inbox, { now });
    if (!clean) return current;
    const rest = current.filter((r) => r.id !== clean.id && r.taskId !== clean.taskId);
    const next = [clean, ...rest];
    next.sort((a, b) => b.createdAt - a.createdAt);
    return next.slice(0, Math.max(1, max));
}

function removeInboxRequest(inbox, id, { now = Date.now() } = {}) {
    return readInbox(inbox, { now }).filter((r) => r.id !== id);
}

function removeInboxForTask(inbox, taskId, { now = Date.now() } = {}) {
    return readInbox(inbox, { now }).filter((r) => r.taskId !== taskId);
}

function mergeInbox(a, b, { now = Date.now() } = {}) {
    const seen = new Set();
    const out = [];
    for (const item of [...readInbox(a, { now }), ...readInbox(b, { now })]) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
    }
    out.sort((x, y) => y.createdAt - x.createdAt);
    return out.slice(0, INBOX_MAX);
}

function makeParkedRequest({ id, task, details, url, now = Date.now() }) {
    return normalizeParkedRequest(
        {
            id,
            taskId: task && task.id,
            taskName: task && task.name,
            prompt: task && task.prompt,
            url,
            origin: details && (details.origin || details.site),
            toolName: details && (details.toolName || details.tool),
            label: details && details.label,
            why: details && details.why,
            sensitive: !!(details && details.sensitive),
            createdAt: now,
        },
        { now },
    );
}

// The single-use grant check. It matches the exact origin, tool and button
// label the user saw on the card. A different page, button or tool does not
// match, so the resumed run asks again (and parks a fresh question) instead of
// inheriting a broad permission.
function matchesParkedGrant(parked, request) {
    if (!parked || !request) return false;
    const a = normalizeOrigin(parked.origin);
    const b = normalizeOrigin(request.origin || request.site);
    if (!a || a !== b) return false;
    const toolA = oneLine(parked.toolName, 60);
    const toolB = oneLine(request.toolName || request.tool, 60);
    if (!toolA || toolA !== toolB) return false;
    const labelA = oneLine(parked.label, 160);
    const labelB = oneLine(request.label, 160);
    return labelA === labelB;
}

function parkedTitle(item) {
    if (!item) return "";
    const where = originLabel(item.origin);
    const action = item.label || item.toolName;
    return `Approve “${oneLine(action, 80)}”${where ? ` on ${where}` : ""}?`;
}

module.exports = {
    INBOX_MAX,
    INBOX_TTL_MS,
    INBOX_PROMPT_MAX,
    normalizeOrigin,
    originLabel,
    safePageUrl,
    normalizeParkedRequest,
    readInbox,
    addInboxRequest,
    removeInboxRequest,
    removeInboxForTask,
    mergeInbox,
    makeParkedRequest,
    matchesParkedGrant,
    parkedTitle,
};
