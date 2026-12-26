// Pure view helpers for the Settings panels added on top of the core options
// page: standing rules, MCP consent, specialists, skills, workflow dry-run,
// provider discovery and the Trust5 Cloud account card. No DOM and no chrome.*
// APIs here, so every formatter is unit-tested in Node.

import { ruleLabel } from "../common/standing-rules.js";
import { dryRunSummary } from "../common/workflow-edit.js";

const str = (v) => (typeof v === "string" ? v.trim() : "");

/** "Not dated" for older rules without a timestamp, else a short date + time. */
export function formatRuleDate(updatedAt, locale) {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return "Not dated";
  const d = new Date(updatedAt);
  if (Number.isNaN(d.getTime())) return "Not dated";
  try {
    return d.toLocaleString(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return d.toISOString().slice(0, 16).replace("T", " ");
  }
}

/** Rows for the Standing rules list: origin, rule label and date per rule. */
export function standingRuleRows(rules, locale) {
  return (Array.isArray(rules) ? rules : [])
    .filter((r) => r && typeof r.origin === "string" && r.origin)
    .map((r) => ({
      origin: r.origin,
      rule: r.rule === "block" ? "block" : "allow",
      ruleLabel: ruleLabel(r.rule) || "Rule",
      dateLabel: formatRuleDate(r.updatedAt, locale),
    }));
}

/** "Always allowed" / "Blocked" / "Ask first" for one stored MCP decision. */
export function mcpDecisionLabel(decision) {
  if (decision === "always") return "Always allowed";
  if (decision === "block") return "Blocked";
  return "Ask first";
}

export function mcpScopeLabel(scope) {
  return scope === "read" ? "Read" : "Write";
}

/**
 * Rows for the MCP consent list from `getMcpSummaries`:
 * [{ serverId, name, urlHost, tools:[{name, scope, decision}], rateLimit, text }].
 * Tolerant of missing fields.
 */
export function mcpSummaryRows(summaries) {
  return (Array.isArray(summaries) ? summaries : [])
    .filter((s) => s && typeof s === "object")
    .map((s) => {
      const rl = s.rateLimit && typeof s.rateLimit === "object" ? s.rateLimit : {};
      const perMinute = Number(rl.perMinute);
      const toolPerMinute = Number(rl.toolPerMinute);
      const rateLimitText =
        Number.isFinite(perMinute) && perMinute > 0
          ? `Rate limit: ${perMinute} calls/min per server${Number.isFinite(toolPerMinute) && toolPerMinute > 0 ? `, ${toolPerMinute} per tool` : ""}.`
          : "";
      const tools = (Array.isArray(s.tools) ? s.tools : [])
        .filter((t) => t && str(t.name))
        .map((t) => {
          const scope = t.scope === "read" ? "read" : "write";
          return {
            name: str(t.name),
            scope,
            scopeLabel: mcpScopeLabel(scope),
            decision: t.decision === "always" || t.decision === "block" ? t.decision : "ask",
            decisionLabel: mcpDecisionLabel(t.decision),
          };
        });
      return {
        serverId: str(s.serverId) || str(s.id),
        name: str(s.name) || "MCP server",
        urlHost: str(s.urlHost),
        text: str(s.text),
        rateLimitText,
        tools,
      };
    });
}

/** Deep-ish copy of stored specialists so edits never touch the loaded list. */
export function specialistDrafts(list) {
  return (Array.isArray(list) ? list : [])
    .filter((r) => r && typeof r === "object")
    .map((r) => ({
      id: str(r.id),
      name: str(r.name),
      description: str(r.description),
      allowedTools: Array.isArray(r.allowedTools) ? r.allowedTools.map(String) : [],
      maxSteps: Number.isFinite(Number(r.maxSteps)) ? Number(r.maxSteps) : 10,
      systemPrompt: str(r.systemPrompt),
    }));
}

/** Shape one draft for `saveSpecialists`. */
export function specialistDraftToSave(draft) {
  const d = draft && typeof draft === "object" ? draft : {};
  const steps = Number(d.maxSteps);
  return {
    id: str(d.id),
    name: str(d.name),
    description: str(d.description),
    allowedTools: (Array.isArray(d.allowedTools) ? d.allowedTools : []).map(String).filter(Boolean),
    maxSteps: Number.isFinite(steps) ? Math.max(1, Math.min(50, Math.round(steps))) : 10,
    systemPrompt: str(d.systemPrompt),
  };
}

/** Local check before saving: a role needs a name, a tool and a step count. */
export function validateSpecialistDraft(draft) {
  const d = specialistDraftToSave(draft);
  if (!d.name) return { ok: false, error: "Every specialist needs a name." };
  if (d.name.length > 40) return { ok: false, error: "Specialist names are limited to 40 characters." };
  if (!d.allowedTools.length) return { ok: false, error: `"${d.name}" needs at least one tool.` };
  if (!d.allowedTools.includes("finish")) return { ok: false, error: `"${d.name}" must include finish so it can end its run.` };
  if (!Number.isFinite(Number(draft && draft.maxSteps)) || Number(draft.maxSteps) < 1) {
    return { ok: false, error: `"${d.name}" needs a step limit of at least 1.` };
  }
  return { ok: true, error: "" };
}

export function skillStatusLabel(status) {
  if (status === "approved") return "Approved";
  if (status === "rejected") return "Rejected";
  return "Proposed — not active";
}

/** View rows for one skill: versions, which can be approved or rolled back to. */
export function skillRowView(skill) {
  const s = skill && typeof skill === "object" ? skill : {};
  const rawVersions = (Array.isArray(s.versions) ? s.versions : []).filter((v) => v && typeof v === "object");
  const versions = rawVersions.map((v) => ({
    v: Number(v.v) || 0,
    label: `v${Number(v.v) || "?"}`,
    note: str(v.note),
    approved: v.approvedAt != null,
    approvedLabel: v.approvedAt != null ? "approved" : "not approved",
    canApprove: v.approvedAt == null,
    canRollback: v.approvedAt != null && Number(v.v) !== Number(s.activeVersion),
  }));
  const last = rawVersions[rawVersions.length - 1];
  const latestInstructions = last && last.content && typeof last.content === "object" ? str(last.content.instructions) : "";
  return {
    id: str(s.id),
    name: str(s.name) || "Untitled skill",
    description: str(s.description),
    status: ["approved", "rejected", "proposed"].includes(s.status) ? s.status : "proposed",
    statusLabel: skillStatusLabel(s.status),
    activeVersion: s.activeVersion == null ? null : Number(s.activeVersion),
    activeLabel: s.activeVersion != null ? `Active version: v${s.activeVersion}` : "No active version",
    latestInstructions,
    versions,
  };
}

/**
 * Preview rows for the workflow dry run. `plan` comes from `dryRunPlan` or the
 * `dryRunWorkflow` message; every entry is a preview only (willSubmit false).
 */
export function workflowPlanRows(plan) {
  const list = Array.isArray(plan) ? plan : [];
  const rows = list.map((e, i) => {
    const p = e && typeof e === "object" ? e : {};
    const notes = (Array.isArray(p.notes) ? p.notes : []).map(String);
    const tags = [];
    if (p.blocked) tags.push("Blocked");
    if (p.secretField) tags.push("Secret field");
    if (p.highlight) tags.push("Highlights element only");
    return {
      indexLabel: `Step ${Number.isInteger(p.index) ? p.index + 1 : i + 1}`,
      actionLabel: str(p.actionLabel) || str(p.action) || "step",
      target: str(p.targetLabel) || str(p.selector) || str(p.url) || "(no target)",
      tags,
      noteText: notes.join(" "),
      blocked: !!p.blocked,
      secretField: !!p.secretField,
      willSubmit: false,
    };
  });
  const summary = dryRunSummary(list);
  return {
    rows,
    summaryText:
      list.length === 0
        ? "Nothing to preview."
        : `Preview of ${summary.total} step${summary.total === 1 ? "" : "s"}: ${summary.safe} ready, ${summary.blocked} blocked, ${summary.highlights} highlight-only. Nothing runs and nothing is submitted.`,
  };
}

/** Editable plain workflow copy (only the fields the editor shows). */
export function workflowDraft(workflow) {
  const w = workflow && typeof workflow === "object" ? workflow : {};
  return {
    id: str(w.id),
    name: str(w.name) || "Untitled workflow",
    startUrl: str(w.startUrl),
    steps: (Array.isArray(w.steps) ? w.steps : [])
      .filter((s) => s && typeof s === "object")
      .map((s) => {
        const step = { action: str(s.action) || "click", description: str(s.description) };
        if (str(s.selector)) step.selector = str(s.selector);
        if ((step.action === "type" || step.action === "select") && typeof s.text === "string" && s.text) step.text = s.text;
        if (str(s.url)) step.url = str(s.url);
        return step;
      }),
  };
}

function kindLabel(kind) {
  if (kind === "local") return "Local server";
  if (kind === "hosted") return "Hosted provider";
  return "Custom endpoint";
}

/**
 * Candidates from `probeProviders` reply: { ok, found, models?, error? }.
 * `found` may be one object or a list; each model list is kept short.
 */
export function discoveryCandidates(reply) {
  const r = reply && typeof reply === "object" ? reply : {};
  const raw = Array.isArray(r.found) ? r.found : r.found && typeof r.found === "object" ? [r.found] : [];
  const sharedModels = Array.isArray(r.models) ? r.models.filter((m) => typeof m === "string") : [];
  return raw
    .filter((f) => f && typeof f === "object" && str(f.baseUrl))
    .map((f) => {
      const models = Array.isArray(f.models) ? f.models.filter((m) => typeof m === "string") : sharedModels;
      return {
        found: f,
        name: str(f.name) || str(f.id) || "Provider",
        kind: str(f.kind),
        kindLabel: kindLabel(f.kind),
        baseUrl: str(f.baseUrl),
        needsKey: !!f.needsKey,
        defaultModel: str(f.defaultModel),
        models: models.slice(0, 50),
        note: str(f.note),
      };
    });
}

/** Label/value rows for the cloud account card. Never includes a token. */
export function cloudAccountRows(signedIn, account, baseUrl, locale) {
  if (!signedIn || !account || typeof account !== "object") return [];
  const workspace =
    account.workspace && typeof account.workspace === "object"
      ? account.workspace
      : Array.isArray(account.workspaces) && account.workspaces[0] && typeof account.workspaces[0] === "object"
        ? account.workspaces[0]
        : null;
  const rows = [];
  if (str(account.email)) rows.push({ label: "Email", value: str(account.email) });
  if (str(account.name)) rows.push({ label: "Name", value: str(account.name) });
  rows.push({ label: "Email verified", value: account.emailVerified === true ? "Yes" : "No" });
  const plan = str(account.plan) || (workspace && str(workspace.plan)) || "free";
  rows.push({ label: "Plan", value: plan === "pro" || plan === "PRO" ? "Pro" : plan === "free" || !plan ? "Free" : plan });
  if (workspace) {
    if (str(workspace.id)) rows.push({ label: "Workspace", value: str(workspace.id) });
    if (str(workspace.name)) rows.push({ label: "Workspace name", value: str(workspace.name) });
  } else if (str(account.workspaceId)) {
    rows.push({ label: "Workspace", value: str(account.workspaceId) });
  }
  const server = str(baseUrl) || str(account.baseUrl);
  if (server) rows.push({ label: "Server", value: server });
  if (Number.isFinite(account.createdAt) && account.createdAt > 0) {
    rows.push({ label: "Joined", value: formatRuleDate(account.createdAt, locale) });
  }
  return rows;
}

/** Link to the cloud web app (accounts, billing, usage) with a safe path. */
export function cloudAppUrl(baseUrl) {
  const raw = str(baseUrl) || "http://127.0.0.1:47810";
  return raw.replace(/\/+$/, "") + "/app";
}

// Web data (api-anything): the Try it example, the terminal command and the
// one-line summary shown under the panel.
export const WEB_DATA_EXAMPLE = {
  url: "https://www.google.com/maps/search/ramen+in+vancouver",
  fields: "name,rating,reviews",
};

function cleanFieldList(fields, fallback) {
  return (str(fields) || fallback).replace(/[^A-Za-z0-9_$.*[\]=\-,]/g, "");
}

export function webDataCliCommand(url, fields) {
  const u = (str(url) || WEB_DATA_EXAMPLE.url).replace(/'/g, "");
  return `npx -y api-anything call '${u}' --fields ${cleanFieldList(fields, WEB_DATA_EXAMPLE.fields)}`;
}

export function webDataSummary(result) {
  if (!result || typeof result !== "object") return "No answer from the Trust5 helper.";
  const r = result;
  if (r.ok === true) {
    const site = r.resolved && r.resolved.site ? String(r.resolved.site) : "";
    const op = r.resolved && r.resolved.op ? String(r.resolved.op) : "";
    const where = site ? (op ? `${site}/${op}` : site) : "website";
    const parts = ["Done"];
    if (Number.isFinite(Number(r.tier)) && Number(r.tier) > 0) parts.push(`tier ${Number(r.tier)}`);
    if (typeof r.rows === "number") parts.push(`${r.rows} rows`);
    if (Number.isFinite(Number(r.ms))) parts.push(`${Math.round(Number(r.ms))} ms`);
    parts.push(where);
    if (r.truncated) parts.push("answer cut to fit the size limit");
    return parts.join(" \u00b7 ");
  }
  const error = str(r.error) || str(r.reason) || "The call failed.";
  const cls = str(r.class);
  const head = cls ? `Failed (${cls})` : "Failed";
  const next = str(r.next);
  return `${head}: ${error}${next ? ` Next: ${next}` : ""}`;
}

export function webDataResultText(result) {
  if (!result || typeof result !== "object") return "";
  let body;
  if (result.ok === true) body = JSON.stringify(result.data === undefined ? null : result.data, null, 2);
  else if (Array.isArray(result.candidates) && result.candidates.length) {
    body = JSON.stringify({ error: result.error || result.reason || "", next: result.next || "", candidates: result.candidates }, null, 2);
  } else {
    body = JSON.stringify({ error: result.error || result.reason || "The call failed.", class: result.class || "", next: result.next || "" }, null, 2);
  }
  if (!body) return "";
  return body.length > 20000 ? body.slice(0, 20000) + "\n\u2026" : body;
}

export const WEB_DATA_HN_EXAMPLE = {
  site: "hacker-news",
  op: "search",
  args: "query=sqlite",
  fields: "title,url,points",
};

// Turn "query=sqlite, page=1" into an arguments object for site and op calls.
export function parseWebDataArgs(text) {
  const raw = str(text);
  if (!raw) return { ok: true, args: {} };
  const args = {};
  for (const part of raw.split(",")) {
    const piece = part.trim();
    if (!piece) continue;
    const eq = piece.indexOf("=");
    if (eq <= 0) return { ok: false, error: `Argument "${piece.slice(0, 30)}" must look like name=value.` };
    const key = piece.slice(0, eq).trim();
    if (!/^[A-Za-z0-9_]{1,40}$/.test(key)) {
      return { ok: false, error: `Argument name "${key.slice(0, 30)}" is not allowed. Use letters, numbers and underscores.` };
    }
    let value = piece.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1).trim();
    }
    if (!value) return { ok: false, error: `Give a value for "${key}".` };
    args[key] = value;
  }
  return { ok: true, args };
}

function cliWord(value) {
  const text = String(value);
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, "")}'`;
}

export function webDataOpCliCommand(site, op, argsText, fields) {
  const s = str(site) || WEB_DATA_HN_EXAMPLE.site;
  const o = str(op) || WEB_DATA_HN_EXAMPLE.op;
  const parsed = parseWebDataArgs(argsText);
  const argParts = Object.entries(parsed.ok ? parsed.args : {}).map(([k, v]) => `${k}=${cliWord(v)}`);
  return ["npx -y api-anything call", cliWord(s), cliWord(o), ...argParts, "--fields", cleanFieldList(fields, WEB_DATA_HN_EXAMPLE.fields)].join(" ");
}
