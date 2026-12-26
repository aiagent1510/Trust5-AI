// The persistent goal from the Add menu: one line of intent that rides along
// with every task until the user clears it. Pure (no chrome APIs) so it is
// unit-testable in node; the side panel owns storage, the worker prepends the
// directive to the task it pushes into the conversation.

export const GOAL_MAX_CHARS = 240;

// Single line, whitespace collapsed, capped without splitting a surrogate
// pair (the same discipline as cleanLine in context.js).
export function normalizeGoal(text) {
  const one = String(text || "")
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!one) return "";
  if (one.length <= GOAL_MAX_CHARS) return one;
  const cut = one.slice(0, GOAL_MAX_CHARS - 1);
  const at = cut.lastIndexOf(" ");
  return (at > GOAL_MAX_CHARS * 0.6 ? cut.slice(0, at) : cut) + "…";
}

export function goalDirective(goal) {
  const g = normalizeGoal(goal);
  if (!g) return "";
  return `Persistent goal (set by the user; applies to every task in this chat until they clear it): ${g}`;
}

// The user message content for a task, goal first so weaker models don't lose it.
export function taskWithGoal(task, goal) {
  const g = goalDirective(goal);
  const t = String(task || "").trim();
  if (!g) return t;
  return `${g}\n\n${t}`;
}

// What the goal chip in the composer shows: short, with the ellipsis already
// baked in so CSS never has to.
export function goalChipLabel(goal) {
  const g = normalizeGoal(goal);
  if (!g) return "";
  return g.length > 80 ? g.slice(0, 79) + "…" : g;
}
