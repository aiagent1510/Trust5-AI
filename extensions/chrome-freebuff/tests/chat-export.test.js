// Tests for chat export (common/chat-export.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import { chatToMarkdown, chatFilename } from "../src/common/chat-export.js";

const DATE = new Date(2026, 11, 18, 9, 5, 0);

test("chatToMarkdown renders turns with headings and metadata", () => {
  const md = chatToMarkdown(
    [
      { role: "user", text: "Hello there" },
      { role: "assistant", text: "Hi! How can I help?" },
      { role: "user", text: "  Summarise the page  " },
    ],
    { model: "claude-sonnet-5.5", provider: "OpenRouter", date: DATE },
  );
  assert.match(md, /^# Trust5 chat\n/);
  assert.match(md, /Model: claude-sonnet-5\.5 · Provider: OpenRouter · Exported: /);
  assert.match(md, /## You\n\nHello there/);
  assert.match(md, /## Trust5\n\nHi! How can I help\?/);
  assert.match(md, /## You\n\nSummarise the page\n/);
});

test("chatToMarkdown drops empty and unknown turns", () => {
  const md = chatToMarkdown([
    { role: "user", text: "  " },
    { role: "system", text: "hidden" },
    { role: "assistant", text: "Only reply" },
    null,
  ]);
  assert.ok(md.includes("Only reply"));
  assert.ok(!md.includes("hidden"));
  assert.ok(!md.includes("## You"));
});

test("chatToMarkdown returns an empty string when there is nothing to export", () => {
  assert.equal(chatToMarkdown([]), "");
  assert.equal(chatToMarkdown(null), "");
  assert.equal(chatToMarkdown([{ role: "user", text: "   " }]), "");
});

test("chatFilename is dated and ends in .md", () => {
  assert.equal(chatFilename(DATE), "trust5-chat-2026-12-18-0905.md");
});

test("chatFilename pads single-digit months, days and minutes", () => {
  assert.equal(chatFilename(new Date(2026, 0, 3, 7, 4)), "trust5-chat-2026-01-03-0704.md");
});
