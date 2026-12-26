// Durable run checkpoint: lets a chat task continue after Chrome closes or the
// service worker dies. One checkpoint at a time (the chat run). Pure module,
// no chrome.* APIs, so all of it is unit-tested in Node.
//
// The checkpoint lives in chrome.storage.local because chrome.storage.session
// (the normal hot copy of the chat) is cleared when Chrome closes. It keeps a
// trimmed copy of the conversation, the step to continue from and the tab.

export const RUN_CHECKPOINT_KEY = "trust5.runCheckpoint.v1";
export const CHECKPOINT_VERSION = 1;
export const CHECKPOINT_MAX_MESSAGES = 80;
export const CHECKPOINT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const CHECKPOINT_MAX_NOTES = 20;

// Shown to the model when a task resumes. Hidden from the chat transcript.
export const RESUME_NOTE =
  "Note from Trust5: Chrome closed or restarted during this task, and the task was resumed. " +
  "Continue the same task from where you stopped. Read the page again before you act: " +
  "element refs and page state from before may be stale.";

function str(v, max) {
  return typeof v === "string" ? v.slice(0, max) : "";
}

function intOrNull(v) {
  return Number.isInteger(v) ? v : null;
}

// Small, storage-safe copy of the conversation: no images (large and stale
// after a restart), long text cut, oldest turns dropped at a safe boundary so
// the kept slice never starts on a tool result (it needs its assistant call).
export function trimConversationForCheckpoint(messages, max = CHECKPOINT_MAX_MESSAGES) {
  if (!Array.isArray(messages)) return [];
  const cleaned = [];
  for (const m of messages) {
    if (!m || typeof m !== "object" || typeof m.role !== "string") continue;
    const out = { role: m.role };
    if (typeof m.content === "string") out.content = m.content.slice(0, 8000);
    if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
      out.toolCalls = m.toolCalls.slice(0, 20).map((t) => ({
        id: str(t && t.id, 120),
        name: str(t && t.name, 80),
        args: t && t.args && typeof t.args === "object" ? t.args : {},
      }));
    }
    if (typeof m.toolCallId === "string") out.toolCallId = m.toolCallId.slice(0, 120);
    if (typeof m.name === "string") out.name = m.name.slice(0, 80);
    if (m.internal) out.internal = true;
    if (m.seeded) out.seeded = true;
    if (m.images && m.images.length) out.content = out.content || "[screenshot]";
    cleaned.push(out);
  }
  let start = Math.max(0, cleaned.length - Math.max(1, Math.floor(max) || CHECKPOINT_MAX_MESSAGES));
  while (start < cleaned.length && cleaned[start].role === "tool") start++;
  return cleaned.slice(start);
}

// Drop any trailing assistant tool calls that have no (or not all) tool
// results: providers reject a conversation that ends mid tool batch.
// Cap the serialized size before the chat goes over the native bridge or the
// helper's 2 MB request limit. Drops the oldest complete turns; never starts
// the kept slice on a tool result.
export function limitConversationSize(messages, maxChars = 1_400_000) {
  if (!Array.isArray(messages) || !messages.length) return [];
  const cap = Math.max(1000, Number(maxChars) || 1_400_000);
  if (JSON.stringify(messages).length <= cap) return messages.slice();
  for (let i = 1; i < messages.length; i++) {
    if (messages[i] && messages[i].role === "tool") continue;
    const tail = messages.slice(i);
    if (JSON.stringify(tail).length <= cap) return tail;
  }
  return messages.slice(-1);
}

export function dropIncompleteTail(messages) {
  if (!Array.isArray(messages)) return [];
  const out = messages.slice();
  while (out.length) {
    const last = out[out.length - 1];
    if (last && last.role === "tool" && typeof last.toolCallId === "string") {
      let i = out.length - 1;
      while (i >= 0 && out[i] && out[i].role === "tool") i--;
      const owner = i >= 0 ? out[i] : null;
      if (!owner || owner.role !== "assistant" || !Array.isArray(owner.toolCalls)) {
        out.pop();
        continue;
      }
      const answered = new Set(out.slice(i + 1).map((m) => m && m.toolCallId));
      const missing = owner.toolCalls.filter((t) => t && !answered.has(t.id));
      if (missing.length) {
        out.length = i; // drop the partial batch: call + its results
        continue;
      }
      break; // a complete tool batch at the end
    }
    if (last && last.role === "assistant" && Array.isArray(last.toolCalls) && last.toolCalls.length) {
      out.pop(); // tool calls with no results yet
      continue;
    }
    break;
  }
  return out;
}

export function newCheckpoint({
  sessionId,
  task,
  source = "chat",
  tabId = null,
  groupId = null,
  model = "",
  provider = "",
  now = Date.now(),
} = {}) {
  return {
    v: CHECKPOINT_VERSION,
    status: "running",
    sessionId: str(sessionId, 80),
    task: str(task, 2000),
    source: ["chat", "workflow", "scheduled"].includes(source) ? source : "chat",
    tabId: intOrNull(tabId),
    groupId: intOrNull(groupId),
    model: str(model, 160),
    provider: str(provider, 160),
    step: 0,
    notes: [],
    conversation: [],
    startedAt: now,
    updatedAt: now,
    reason: "",
  };
}

export function normalizeCheckpoint(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.v !== CHECKPOINT_VERSION) return null;
  const status = raw.status === "interrupted" ? "interrupted" : raw.status === "done" ? "done" : "running";
  return {
    v: CHECKPOINT_VERSION,
    status,
    sessionId: str(raw.sessionId, 80),
    task: str(raw.task, 2000),
    source: str(raw.source, 20) || "chat",
    tabId: intOrNull(raw.tabId),
    groupId: intOrNull(raw.groupId),
    model: str(raw.model, 160),
    provider: str(raw.provider, 160),
    step: Number.isInteger(raw.step) && raw.step >= 0 ? raw.step : 0,
    notes: Array.isArray(raw.notes)
      ? raw.notes.filter((n) => typeof n === "string").slice(-CHECKPOINT_MAX_NOTES).map((n) => str(n, 160))
      : [],
    conversation: Array.isArray(raw.conversation) ? trimConversationForCheckpoint(raw.conversation) : [],
    startedAt: Number.isFinite(raw.startedAt) ? raw.startedAt : 0,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    reason: str(raw.reason, 80),
  };
}

export function updateCheckpoint(raw, { step, conversation, note, now = Date.now() } = {}) {
  const base = normalizeCheckpoint(raw);
  if (!base) return null;
  const next = { ...base, updatedAt: now };
  if (Number.isInteger(step) && step >= 0) next.step = step;
  if (Array.isArray(conversation)) next.conversation = trimConversationForCheckpoint(conversation);
  if (typeof note === "string" && note.trim()) {
    next.notes = [...base.notes, str(note.trim(), 160)].slice(-CHECKPOINT_MAX_NOTES);
  }
  return next;
}

// A worker wake-up is a new life: a checkpoint still marked "running" belongs
// to a run that died with the previous worker, so mark it interrupted.
export function markInterrupted(raw, now = Date.now()) {
  const base = normalizeCheckpoint(raw);
  if (!base || base.status !== "running") return base;
  return { ...base, status: "interrupted", updatedAt: now, reason: base.reason || "browser-closed" };
}

export function isResumable(raw, now = Date.now()) {
  const cp = normalizeCheckpoint(raw);
  if (!cp || cp.status !== "interrupted") return false;
  if (!cp.conversation.some((m) => m && (m.role === "user" || m.role === "assistant" || m.role === "tool"))) return false;
  if (cp.updatedAt && now - cp.updatedAt > CHECKPOINT_MAX_AGE_MS) return false;
  return true;
}

// The small view of a resumable run the side panel shows (no chat text).
export function resumeInfo(raw, now = Date.now()) {
  if (!isResumable(raw, now)) return null;
  const cp = normalizeCheckpoint(raw);
  return {
    task: cp.task,
    step: cp.step,
    startedAt: cp.startedAt,
    updatedAt: cp.updatedAt,
    notes: cp.notes.slice(-3),
  };
}

// The conversation runAgent continues from: complete tool batches only, the
// original task kept if trimming dropped it, plus the hidden resume note.
export function resumeConversation(raw) {
  const cp = normalizeCheckpoint(raw);
  if (!cp) return [];
  const convo = dropIncompleteTail(cp.conversation);
  if (cp.task && !convo.some((m) => m && m.role === "user" && !m.internal)) {
    convo.unshift({ role: "user", content: cp.task });
  }
  convo.push({ role: "user", internal: true, content: RESUME_NOTE });
  return convo;
}
