// Command palette logic (pure, unit-tested).
//
// A palette entry looks like:
//   { id, section, label, hint, keywords, kind?, text? }
// Actions come from the side panel; saved prompts are mapped with
// promptPaletteItems(). filterPalette() ranks entries for a typed query:
// every whitespace-separated word must match somewhere, and matches on the
// label beat matches on the hint or keywords. An empty query keeps the
// original order (grouped by section, as built).

function norm(value) {
  return String(value == null ? "" : value).toLowerCase();
}

export function filterPalette(items, query) {
  const list = Array.isArray(items) ? items : [];
  const q = norm(query).trim();
  if (!q) return list.slice();
  const words = q.split(/\s+/).filter(Boolean);
  const scored = [];
  list.forEach((item, index) => {
    if (!item || !item.label) return;
    const label = norm(item.label);
    const haystack = [label, item.section, item.hint, item.keywords].map(norm).join(" ");
    if (!words.every((w) => haystack.includes(w))) return;
    let score = 30;
    if (label === q) score = 100;
    else if (label.startsWith(q)) score = 80;
    else if (words.every((w) => label.includes(w))) score = 60;
    // A match at the start of a word in the label is slightly better than one
    // buried inside it.
    if (words.some((w) => label.startsWith(w) || label.includes(" " + w))) score += 5;
    scored.push({ item, score, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((s) => s.item);
}

function promptLabel(command) {
  const c = String(command || "").trim().replace(/^\/+/, "");
  return c ? `/${c}` : "Saved prompt";
}

function snippet(text, max = 80) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + "…" : flat;
}

// Saved prompts become palette entries: choosing one inserts its text into the
// composer, exactly like picking it from the "/" menu.
export function promptPaletteItems(prompts) {
  if (!Array.isArray(prompts)) return [];
  const out = [];
  prompts.forEach((p, i) => {
    if (!p || typeof p.text !== "string" || !p.text.trim()) return;
    out.push({
      id: `prompt:${p.id || i}`,
      kind: "prompt",
      section: "Saved prompts",
      label: promptLabel(p.command),
      hint: snippet(p.text),
      keywords: `${p.command || ""} prompt saved`,
      text: p.text,
    });
  });
  return out;
}

// Number of entries, for the palette's status line.
export function paletteSummary(shown, total) {
  const n = Number(shown) || 0;
  const t = Number(total) || 0;
  if (t === 0) return "No matching commands.";
  if (n === 0) return "No matching commands.";
  return n === t ? `${t} commands` : `${n} of ${t} commands`;
}
