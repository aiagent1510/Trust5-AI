// Tests for the command palette logic (common/palette.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import { filterPalette, promptPaletteItems, paletteSummary } from "../src/common/palette.js";

const ITEMS = [
  { id: "new-chat", section: "Chat", label: "New chat", hint: "Start a fresh conversation", keywords: "clear reset" },
  { id: "export-chat", section: "Chat", label: "Export chat as Markdown", hint: "Save this conversation to a .md file", keywords: "download save" },
  { id: "models", section: "Chat", label: "Switch model", hint: "Pick a model or provider", keywords: "provider picker" },
  { id: "attach-files", section: "Add to this chat", label: "Attach files", hint: "Add text or code files", keywords: "upload paperclip" },
  { id: "settings", section: "Trust5", label: "Settings", hint: "Open the settings page", keywords: "options preferences" },
];

test("empty query keeps every item in original order", () => {
  const out = filterPalette(ITEMS, "   ");
  assert.equal(out.length, ITEMS.length);
  assert.deepEqual(out.map((i) => i.id), ITEMS.map((i) => i.id));
});

test("label match ranks above hint or keyword match", () => {
  const out = filterPalette(ITEMS, "chat");
  assert.equal(out[0].id, "new-chat");
  assert.ok(out.some((i) => i.id === "export-chat"));
});

test("every word must match somewhere", () => {
  const out = filterPalette(ITEMS, "export md");
  assert.deepEqual(out.map((i) => i.id), ["export-chat"]);
});

test("keyword-only match is found", () => {
  const out = filterPalette(ITEMS, "paperclip");
  assert.deepEqual(out.map((i) => i.id), ["attach-files"]);
});

test("no match returns an empty list", () => {
  assert.deepEqual(filterPalette(ITEMS, "zzzzzz"), []);
});

test("case does not matter", () => {
  const out = filterPalette(ITEMS, "SETTINGS");
  assert.equal(out[0].id, "settings");
});

test("promptPaletteItems maps saved prompts and skips empty ones", () => {
  const out = promptPaletteItems([
    { id: "p1", command: "/brief", text: "Summarise this page in five bullet points." },
    { id: "p2", command: "", text: "   " },
    { id: "p3", command: "letters", text: "Write a formal letter." },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].kind, "prompt");
  assert.equal(out[0].section, "Saved prompts");
  assert.equal(out[0].label, "/brief");
  assert.equal(out[1].label, "/letters");
  assert.equal(out[0].text, "Summarise this page in five bullet points.");
});

test("promptPaletteItems tolerates bad input", () => {
  assert.deepEqual(promptPaletteItems(null), []);
  assert.deepEqual(promptPaletteItems([null, 5, {}]), []);
});

test("prompts are searchable together with actions", () => {
  const all = [...ITEMS, ...promptPaletteItems([{ id: "p1", command: "/brief", text: "Summarise this page" }])];
  const out = filterPalette(all, "brief");
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "prompt:p1");
});

test("paletteSummary counts shown and total", () => {
  assert.equal(paletteSummary(3, 3), "3 commands");
  assert.equal(paletteSummary(2, 9), "2 of 9 commands");
  assert.equal(paletteSummary(0, 9), "No matching commands.");
  assert.equal(paletteSummary(0, 0), "No matching commands.");
});
