// Per-tool MCP consent and rate limits.
//
// An MCP server can do real things outside the browser (send mail, move
// files), so each remote tool has a scope ("read" or "write") and asks the
// first time. Decisions are stored per server id and tool name:
//   consents = {
//     [serverId]: {
//       serverGrant: "always" | "block" | null,   // whole server
//       tools: { [toolName]: "always" | "block" }, // per tool
//       updatedAt: number,
//     }
//   }
// "once" grants live for one run only and are passed in sessionGrants
// (a Set / array / object holding "serverId" or "serverId:toolName").
// A server-level "always" grant covers read tools; write tools still ask
// unless the server config sets trustAllTools: true. A block always wins.
// Every server has a fixed-window rate limit (default 30 calls/min, 10 per
// tool/min), configurable as server.rateLimit = { perMinute, toolPerMinute }.
// Pure functions over plain objects; no chrome.* APIs, unit-tested.

export const SERVER_CALLS_PER_MINUTE = 30;
export const TOOL_CALLS_PER_MINUTE = 10;
export const RATE_WINDOW_MS = 60_000;

const READ_VERBS = new Set([
  "get", "list", "search", "read", "fetch", "find", "query", "describe", "show",
  "view", "status", "count", "check", "inspect", "lookup", "look", "retrieve",
  "download", "export", "preview", "info", "head", "stat", "test", "validate",
  "diff", "log", "logs", "explain", "resolve", "browse", "scan",
]);

const WRITE_WORDS = new Set([
  "create", "update", "delete", "remove", "write", "edit", "send", "post", "put",
  "patch", "execute", "exec", "run", "move", "rename", "copy", "upload",
  "deploy", "merge", "close", "set", "add", "insert", "append", "push",
  "commit", "publish", "grant", "revoke", "install", "uninstall", "start",
  "stop", "restart", "trigger", "submit", "apply", "drop", "truncate", "kill",
  "terminate", "change", "modify", "replace", "invite", "notify", "comment",
  "assign", "approve", "reject", "pay", "transfer", "book", "schedule",
]);

function words(name) {
  return String(name || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Scope of a remote MCP tool: "read" or "write".
 * `overrides` is an optional map toolName -> "read"|"write".
 * The first word decides read verbs (get_or_create -> read); otherwise any
 * write word makes it "write". Unknown names default to "write" (safer).
 */
export function toolScope(toolName, overrides) {
  const name = String(toolName || "");
  if (overrides && typeof overrides === "object") {
    const o = overrides[name];
    if (o === "read" || o === "write") return o;
  }
  const parts = words(name);
  if (!parts.length) return "write";
  if (READ_VERBS.has(parts[0])) return "read";
  if (WRITE_WORDS.has(parts[0])) return "write";
  if (parts.some((w) => WRITE_WORDS.has(w))) return "write";
  if (parts.some((w) => READ_VERBS.has(w))) return "read";
  return "write";
}

/** [{ name, scope }] for a list of tool names or { name } objects. */
export function scopeList(tools, overrides) {
  const out = [];
  for (const t of Array.isArray(tools) ? tools : []) {
    const name = typeof t === "string" ? t : t && typeof t.name === "string" ? t.name : "";
    if (!name) continue;
    out.push({ name, scope: toolScope(name, overrides) });
  }
  return out;
}

/** Tolerant read of stored consents; unknown values and "once" are dropped. */
export function normalizeConsents(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [serverId, entry] of Object.entries(raw)) {
    if (!serverId || !entry || typeof entry !== "object") continue;
    const clean = { serverGrant: null, tools: {}, updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : null };
    if (entry.serverGrant === "always" || entry.serverGrant === "block") clean.serverGrant = entry.serverGrant;
    if (entry.tools && typeof entry.tools === "object" && !Array.isArray(entry.tools)) {
      for (const [tool, decision] of Object.entries(entry.tools)) {
        if (tool && (decision === "always" || decision === "block")) clean.tools[tool] = decision;
      }
    }
    out[serverId] = clean;
  }
  return out;
}

function hasSessionGrant(sessionGrants, serverId, toolName) {
  if (!sessionGrants) return false;
  const keys = [`${serverId}:${toolName}`, serverId];
  if (sessionGrants instanceof Set) return keys.some((k) => sessionGrants.has(k));
  if (Array.isArray(sessionGrants)) return keys.some((k) => sessionGrants.includes(k));
  if (typeof sessionGrants === "object") return keys.some((k) => !!sessionGrants[k]);
  return false;
}

/**
 * What to do with one MCP tool call.
 *   { action: "allow" | "ask" | "block", scope, reason }
 * reason: "blocked_tool" | "blocked_server" | "session_grant" | "always_tool" |
 *         "server_grant" | "auto" | "first_use" | "write_tool"
 */
export function decideMcpCall({ server, toolName, consents, sessionGrants, autonomy } = {}) {
  const serverId = server && server.id;
  const name = String(toolName || "");
  const scope = toolScope(name, server && server.toolScopes);
  if (!serverId || !name) return { action: "block", scope, reason: "blocked_server" };
  const all = normalizeConsents(consents);
  const entry = all[serverId];
  if (entry && entry.serverGrant === "block") return { action: "block", scope, reason: "blocked_server" };
  if (entry && entry.tools[name] === "block") return { action: "block", scope, reason: "blocked_tool" };
  if (hasSessionGrant(sessionGrants, serverId, name)) return { action: "allow", scope, reason: "session_grant" };
  if (entry && entry.tools[name] === "always") return { action: "allow", scope, reason: "always_tool" };
  if (entry && entry.serverGrant === "always") {
    if (scope === "read") return { action: "allow", scope, reason: "server_grant" };
    if (server && server.trustAllTools === true) return { action: "allow", scope, reason: "server_grant" };
  }
  if (autonomy === "auto") return { action: "allow", scope, reason: "auto" };
  return { action: "ask", scope, reason: scope === "write" ? "write_tool" : "first_use" };
}

/**
 * Record a decision. decision: "always" | "block" | "once".
 * serverLevel true sets the whole-server grant ("always" or "block").
 * "once" is not stored (the caller keeps it for the run only).
 * Returns a new normalized consents object.
 */
export function grantConsent(consents, { serverId, toolName, decision, serverLevel = false, now = Date.now() } = {}) {
  const all = normalizeConsents(consents);
  const id = String(serverId || "");
  if (!id) return all;
  const at = Number.isFinite(now) && now > 0 ? now : Date.now();
  const entry = all[id] ? { serverGrant: all[id].serverGrant, tools: { ...all[id].tools }, updatedAt: all[id].updatedAt } : { serverGrant: null, tools: {}, updatedAt: null };
  if (decision === "always" || decision === "block") {
    if (serverLevel) entry.serverGrant = decision === "always" ? "always" : "block";
    else {
      const tool = String(toolName || "");
      if (!tool) return all;
      entry.tools[tool] = decision;
    }
    entry.updatedAt = at;
    all[id] = entry;
  }
  return all;
}

/** Remove one tool's decision, or the whole server entry when no tool is given. */
export function revokeConsent(consents, serverId, toolName) {
  const all = normalizeConsents(consents);
  const id = String(serverId || "");
  if (!id || !all[id]) return all;
  if (toolName) {
    delete all[id].tools[String(toolName)];
    if (!all[id].serverGrant && !Object.keys(all[id].tools).length) delete all[id];
    else all[id] = { ...all[id], tools: { ...all[id].tools }, updatedAt: Date.now() };
  } else {
    delete all[id];
  }
  return all;
}

// ── Rate limits ──────────────────────────────────────────────────────────

function positiveInt(value, fallback, max = 100000) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, Math.floor(n));
}

/** Effective limits for a server config object. */
export function rateLimitFor(server) {
  const rl = server && typeof server.rateLimit === "object" && server.rateLimit ? server.rateLimit : {};
  return {
    perMinute: positiveInt(rl.perMinute ?? rl.server, SERVER_CALLS_PER_MINUTE),
    toolPerMinute: positiveInt(rl.toolPerMinute ?? rl.tool, TOOL_CALLS_PER_MINUTE),
    windowMs: positiveInt(rl.windowMs, RATE_WINDOW_MS, 3_600_000),
  };
}

/** A fresh, empty rate state: { [bucketKey]: { start, count } }. */
export function emptyRateState() {
  return {};
}

function bucket(state, key, now, windowMs) {
  const b = state && typeof state === "object" ? state[key] : null;
  if (!b || !Number.isFinite(b.start) || !Number.isFinite(b.count) || now < b.start || now - b.start >= windowMs) {
    return { start: now, count: 0 };
  }
  return { start: b.start, count: b.count };
}

/**
 * Check one call against the server and tool fixed windows.
 * consume: true (default) counts the call when allowed.
 * Returns { allowed, retryAfterMs, limit: "server" | "tool" | null,
 *           remaining: { server, tool }, state } — state is a new object.
 */
export function checkRateLimit(state, { serverId, toolName, perMinute, toolPerMinute, windowMs = RATE_WINDOW_MS, now = Date.now(), consume = true } = {}) {
  const sLimit = positiveInt(perMinute, SERVER_CALLS_PER_MINUTE);
  const tLimit = positiveInt(toolPerMinute, TOOL_CALLS_PER_MINUTE);
  const win = positiveInt(windowMs, RATE_WINDOW_MS, 3_600_000);
  const id = String(serverId || "");
  const tool = String(toolName || "");
  const before = state && typeof state === "object" && !Array.isArray(state) ? { ...state } : {};
  if (!id) return { allowed: true, retryAfterMs: 0, limit: null, remaining: { server: sLimit, tool: tLimit }, state: before };

  const sKey = `s:${id}`;
  const tKey = `t:${id}:${tool}`;
  const sb = bucket(before, sKey, now, win);
  const tb = bucket(before, tKey, now, win);
  const serverOver = sb.count >= sLimit;
  const toolOver = tool ? tb.count >= tLimit : false;
  if (serverOver || toolOver) {
    const sWait = serverOver ? Math.max(1, sb.start + win - now) : 0;
    const tWait = toolOver ? Math.max(1, tb.start + win - now) : 0;
    return {
      allowed: false,
      retryAfterMs: Math.max(sWait, tWait),
      limit: serverOver ? "server" : "tool",
      remaining: { server: 0, tool: toolOver ? 0 : Math.max(0, tLimit - tb.count) },
      state: before,
    };
  }
  const step = consume ? 1 : 0;
  const nextSb = { start: sb.start, count: sb.count + step };
  const nextTb = tool ? { start: tb.start, count: tb.count + step } : tb;
  const after = consume ? { ...before, [sKey]: nextSb } : before;
  if (consume && tool) after[tKey] = nextTb;
  return {
    allowed: true,
    retryAfterMs: 0,
    limit: null,
    remaining: { server: Math.max(0, sLimit - nextSb.count), tool: Math.max(0, tLimit - nextTb.count) },
    state: after,
  };
}

/**
 * Plain-text data-flow summary for the consent card and Settings list.
 * Never includes tokens or tool arguments — only host, counts and limits.
 */
export function dataFlowSummary(server, tools, consents, overrides) {
  const name = String((server && server.name) || "MCP server");
  let host = "(invalid URL)";
  try {
    host = new URL(server.url).host;
  } catch {
    /* leave placeholder */
  }
  const scopes = scopeList(tools, overrides);
  const read = scopes.filter((s) => s.scope === "read").length;
  const write = scopes.filter((s) => s.scope === "write").length;
  const limits = rateLimitFor(server);
  const parts = [
    `${name} (${host}): ${scopes.length} tool${scopes.length === 1 ? "" : "s"} — ${read} read, ${write} write.`,
    `Tool calls go to ${host} and can send it the arguments you or the agent pass.`,
    `Limit: ${limits.perMinute} calls/min per server, ${limits.toolPerMinute} per tool.`,
  ];
  const all = normalizeConsents(consents);
  const entry = server && server.id ? all[server.id] : null;
  if (entry) {
    const blocked = Object.values(entry.tools).filter((d) => d === "block").length;
    const always = Object.values(entry.tools).filter((d) => d === "always").length;
    const bits = [];
    if (always) bits.push(`${always} always allowed`);
    if (blocked) bits.push(`${blocked} blocked`);
    if (entry.serverGrant === "block") bits.push("whole server blocked");
    else if (entry.serverGrant === "always") bits.push("server always allowed");
    if (bits.length) parts.push(`Consent: ${bits.join(", ")}.`);
  }
  return parts.join(" ");
}
