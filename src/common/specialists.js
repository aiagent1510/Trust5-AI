// Named specialist agents with fixed tool scopes.
//
// A specialist is a sub-agent role: a name, a short instruction and a closed
// list of tools it may use. A sub-agent can never use a tool outside its
// role's list, so a "Researcher" cannot click or type, and a "Shopper" cannot
// run scripts or download files. MCP tools are excluded unless the role names
// them by exact id or by a `mcp_<server>_*` prefix.
//
// Pure module (no chrome.* APIs), so every rule is unit-tested in Node.

export const SPECIALISTS_MAX = 12;
export const SPECIALIST_TOOLS_MAX = 24;
export const SPECIALIST_NAME_MAX = 40;
export const SPECIALIST_DESC_MAX = 160;
export const SPECIALIST_PROMPT_MAX = 1200;
export const SPECIALIST_STEPS_MAX = 50;

// The browser tools the root extension defines, plus the two loop tools.
// Kept as a literal list so this module has no background imports.
export const BROWSER_TOOLS = [
  "read_page",
  "get_page_text",
  "click_element",
  "type_text",
  "select_option",
  "navigate",
  "scroll",
  "take_screenshot",
  "hover_element",
  "double_click",
  "right_click",
  "drag_element",
  "press_keys",
  "upload_file",
  "run_javascript",
  "read_console",
  "read_network",
  "wait",
  "list_tabs",
  "open_tab",
  "switch_tab",
  "download_file",
  "web_search",
  "web_data",
  "generate_image",
  "highlight_elements",
  "clear_highlights",
  "delegate_task",
  "memory_save",
  "memory_search",
  "memory_forget",
  "finish",
  "ask_user",
];

const KNOWN = new Set(BROWSER_TOOLS);

export const DEFAULT_SPECIALISTS = [
  {
    id: "researcher",
    name: "Researcher",
    description: "Searches the web and reads pages. Reports facts with sources. Never changes a page.",
    allowedTools: ["web_search", "web_data", "read_page", "get_page_text", "take_screenshot", "read_console", "finish"],
    maxSteps: 8,
    systemPrompt:
      "You are a research specialist. Search and read only. Return short, factual notes with the source addresses. Say clearly when you cannot find an answer.",
  },
  {
    id: "coder",
    name: "Coder",
    description: "Reads page code, console and network, and runs small scripts on the page to debug it.",
    allowedTools: [
      "read_page",
      "get_page_text",
      "read_console",
      "read_network",
      "run_javascript",
      "click_element",
      "type_text",
      "select_option",
      "press_keys",
      "scroll",
      "highlight_elements",
      "clear_highlights",
      "wait",
      "finish",
    ],
    maxSteps: 15,
    systemPrompt:
      "You are a coding specialist. Inspect the page, console and network. Make the smallest change that fixes the task. Report what you saw and what you changed.",
  },
  {
    id: "shopper",
    name: "Shopper",
    description: "Fills carts and forms on shops. Never pays, places an order or deletes anything.",
    allowedTools: [
      "read_page",
      "get_page_text",
      "click_element",
      "type_text",
      "select_option",
      "scroll",
      "navigate",
      "open_tab",
      "switch_tab",
      "wait",
      "highlight_elements",
      "clear_highlights",
      "finish",
    ],
    maxSteps: 15,
    systemPrompt:
      "You are a shopping specialist. Compare items and fill the cart or form. Stop before payment or order placement and report the final total so the user can confirm.",
  },
  {
    id: "writer",
    name: "Writer",
    description: "Reads pages and the user's notes, then writes text. Never changes a page.",
    allowedTools: ["read_page", "get_page_text", "web_search", "memory_search", "finish"],
    maxSteps: 6,
    systemPrompt:
      "You are a writing specialist. Read what you need, then write clear short text for the lead agent. Do not change any page.",
  },
];

// Optional built-in role packs that users can add from Settings. They are not
// in DEFAULT_SPECIALISTS because older saved lists and tests expect the four
// core roles as the default set. Each pack is a normal role object.
export { TRUSTFIVE_SPECIALIST } from "./trustfive-bridge.js";

// An MCP allow entry must be an exact tool name or a server prefix such as
// "mcp_github_*". A bare "*" or a broad "read_*" is refused on purpose.
export function isAllowedToolEntry(entry) {
  if (typeof entry !== "string") return false;
  const s = entry.trim();
  if (!s || s.length > 80) return false;
  if (s.endsWith("*")) {
    const prefix = s.slice(0, -1);
    return /^mcp_[a-zA-Z0-9_-]*$/.test(prefix);
  }
  if (KNOWN.has(s)) return true;
  return /^mcp_[a-zA-Z0-9_-]+$/.test(s);
}

function oneLine(value, max) {
  const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

function slugId(value) {
  return String(value == null ? "" : value)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

function cleanTools(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    if (!isAllowedToolEntry(raw)) continue;
    const name = raw.trim();
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= SPECIALIST_TOOLS_MAX) break;
  }
  // A role must always be able to end its run, or it would loop to the step cap.
  if (!seen.has("finish")) {
    if (out.length >= SPECIALIST_TOOLS_MAX) out.pop();
    out.push("finish");
  }
  return out;
}

// Shape one role. Returns null when there is nothing usable to name it.
export function normalizeSpecialist(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = oneLine(raw.name, SPECIALIST_NAME_MAX);
  const id = slugId(raw.id) || slugId(name);
  if (!id || !name) return null;
  const description = oneLine(raw.description, SPECIALIST_DESC_MAX);
  const steps = Number(raw.maxSteps);
  const maxSteps = Number.isFinite(steps) ? Math.max(1, Math.min(SPECIALIST_STEPS_MAX, Math.round(steps))) : 10;
  const prompt = String(raw.systemPrompt == null ? "" : raw.systemPrompt).trim().slice(0, SPECIALIST_PROMPT_MAX);
  return {
    id,
    name,
    description,
    allowedTools: cleanTools(raw.allowedTools),
    maxSteps,
    systemPrompt: prompt || `You are the ${name} specialist. ${description}`.trim(),
  };
}

// Stored config is untrusted input: junk roles are dropped, ids are deduped
// (first wins), and an empty or unusable list falls back to the built-in roles.
export function normalizeSpecialists(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const role = normalizeSpecialist(raw);
    if (!role || seen.has(role.id)) continue;
    seen.add(role.id);
    out.push(role);
    if (out.length >= SPECIALISTS_MAX) break;
  }
  return out.length ? out : DEFAULT_SPECIALISTS.map((r) => normalizeSpecialist(r));
}

export function defaultSpecialists() {
  return DEFAULT_SPECIALISTS.map((r) => normalizeSpecialist(r));
}

export function findSpecialist(specialists, id) {
  const roles = normalizeSpecialists(specialists);
  return roles.find((r) => r.id === id) || null;
}

// Does this allowed entry cover the tool name? Exact match, or an MCP prefix.
function entryCovers(entry, toolName) {
  if (entry === toolName) return true;
  if (entry.endsWith("*")) return toolName.startsWith(entry.slice(0, -1));
  return false;
}

// `role` is a role object, or a role id looked up in the built-in list.
export function toolAllowed(role, toolName) {
  const name = typeof toolName === "string" ? toolName.trim() : "";
  if (!name || name.length > 80) return false;
  const r = typeof role === "string" ? findSpecialist(DEFAULT_SPECIALISTS, role) : normalizeSpecialist(role);
  if (!r) return false;
  if (name === "finish") return true;
  // A sub-agent has no user to ask and must not start more sub-agents.
  if (name === "ask_user" || name === "delegate_task") return false;
  return r.allowedTools.some((entry) => entryCovers(entry, name));
}

// Keep only the tools a role may use. Accepts tool objects ({name}) or names.
export function filterToolsForRole(role, tools) {
  const list = Array.isArray(tools) ? tools : [];
  return list.filter((t) => {
    const name = typeof t === "string" ? t : t && t.name;
    return toolAllowed(role, name);
  });
}

// The check every sub-agent tool call passes before it runs.
export function validateSubAgent(role, toolName) {
  const name = typeof toolName === "string" ? toolName.trim() : "";
  if (!name) return { ok: false, error: "No tool name given." };
  if (toolAllowed(role, name)) return { ok: true };
  const label = role && typeof role === "object" ? oneLine(role.name || role.id, 40) : oneLine(role, 40) || "This";
  return {
    ok: false,
    error: `${label} specialist is not allowed to use ${oneLine(name, 60)}. Use a tool from its scope or finish.`,
  };
}

export function delegatePlan(managerRole, subtasks, specialists) {
  const roles = normalizeSpecialists(specialists);
  // The lead agent may delegate; a role used as a manager must list delegate_task.
  if (managerRole != null) {
    const manager = typeof managerRole === "string" ? roles.find((r) => r.id === managerRole) : normalizeSpecialist(managerRole);
    if (!manager || !manager.allowedTools.includes("delegate_task")) {
      return { ok: false, error: "This role is not allowed to delegate work to specialists.", plan: [] };
    }
  }
  const raw = Array.isArray(subtasks) ? subtasks : subtasks != null ? [subtasks] : [];
  if (!raw.length) return { ok: false, error: "No sub-tasks given.", plan: [] };
  if (raw.length > 5) return { ok: false, error: "At most 5 sub-tasks can run at once.", plan: [] };
  const plan = [];
  const errors = [];
  raw.forEach((item, i) => {
    const task = oneLine(typeof item === "string" ? item : item && item.task, 1000);
    const wanted = typeof item === "object" && item ? slugId(item.role || item.specialistId) || "researcher" : "researcher";
    const role = roles.find((r) => r.id === wanted);
    if (!task) {
      errors.push({ index: i, error: "Sub-task text is empty." });
      return;
    }
    if (!role) {
      errors.push({ index: i, error: `Unknown specialist "${wanted}".` });
      return;
    }
    plan.push({
      task,
      specialistId: role.id,
      specialistName: role.name,
      allowedTools: [...role.allowedTools],
      maxSteps: role.maxSteps,
      systemPrompt: role.systemPrompt,
    });
  });
  if (errors.length) return { ok: false, error: errors[0].error, errors, plan: [] };
  return { ok: true, plan };
}

// Safe copy for the Settings page and backup export: never keeps extra fields.
export function publicSpecialists(specialists) {
  return normalizeSpecialists(specialists).map((r) => ({
    ...r,
    allowedTools: [...r.allowedTools],
    builtin: DEFAULT_SPECIALISTS.some((d) => d.id === r.id),
  }));
}
