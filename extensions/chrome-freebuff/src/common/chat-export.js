// Chat export (pure, unit-tested): turn the visible conversation turns into a
// clean Markdown document, and name the file.
//
// Turns are the side panel's shape: { role: "user" | "assistant", text }.

export function chatToMarkdown(history, meta = {}) {
  const turns = (Array.isArray(history) ? history : []).filter(
    (m) => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim(),
  );
  if (!turns.length) return "";
  const when = meta.date instanceof Date ? meta.date : new Date();
  const details = [];
  if (meta.model) details.push(`Model: ${meta.model}`);
  if (meta.provider) details.push(`Provider: ${meta.provider}`);
  details.push(`Exported: ${when.toISOString()}`);
  const lines = ["# Trust5 chat", "", `_${details.join(" · ")}_`, ""];
  for (const m of turns) {
    lines.push(m.role === "user" ? "## You" : "## Trust5", "", m.text.trim(), "");
  }
  return lines.join("\n");
}

export function chatFilename(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const p = (n) => String(n).padStart(2, "0");
  return `trust5-chat-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.md`;
}
