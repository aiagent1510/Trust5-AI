import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collectAttachments,
  formatAttachmentsBlock,
  attachmentSummary,
  skippedSummary,
  isTextualFile,
  isJunkPath,
  fileExtension,
} from "../src/common/attachments.js";

const rec = (name, content, extra = {}) => ({
  name,
  path: extra.path ?? name,
  mime: extra.mime ?? "text/plain",
  size: extra.size ?? content.length,
  content,
  ...extra,
});

test("text files are kept, binaries skipped with a reason", () => {
  const { kept, skipped } = collectAttachments([
    rec("notes.md", "hello"),
    rec("app.js", "console.log(1)"),
    rec("photo.png", "\u0089PNG", { mime: "image/png" }),
    rec("data.csv", "a,b\n1,2", { mime: "text/csv" }),
  ]);
  assert.equal(kept.length, 3);
  assert.deepEqual(skipped, [{ name: "photo.png", reason: "not a text file" }]);
});

test("mime can make an extension-less file textual", () => {
  assert.equal(isTextualFile({ name: "noext", mime: "application/json" }), true);
  assert.equal(isTextualFile({ name: "noext", mime: "image/jpeg" }), false);
});

test("junk dirs and lock files are filtered from folder picks", () => {
  assert.equal(isJunkPath("proj/node_modules/left-pad/index.js"), true);
  assert.equal(isJunkPath("proj/.git/config"), true);
  assert.equal(isJunkPath("proj/package-lock.json"), true);
  assert.equal(isJunkPath("proj/src/main.py"), false);
});

test("file count limit stops collection and records the reason", () => {
  const many = Array.from({ length: 30 }, (_, i) => rec(`f${i}.txt`, "x"));
  const { kept, skipped } = collectAttachments(many, { maxFiles: 5 });
  assert.equal(kept.length, 5);
  assert.equal(skipped.length, 25);
  assert.ok(skipped[0].reason.includes("file limit reached"));
});

test("oversized files are truncated with a marker", () => {
  const { kept } = collectAttachments([rec("big.txt", "a".repeat(5000))], { maxFileChars: 1000 });
  assert.equal(kept.length, 1);
  assert.equal(kept[0].content.length, 1000);
  assert.ok(kept[0].note.includes("truncated"));
});

test("total budget skips an oversized file but still admits a later small one", () => {
  const { kept, skipped } = collectAttachments(
    [rec("a.txt", "x".repeat(100)), rec("b.txt", "y".repeat(100)), rec("c.txt", "z")],
    { maxTotalChars: 150 },
  );
  // a fills the budget; b is skipped as over budget, but a later small file
  // still fits, so greedy-with-skip keeps it.
  assert.deepEqual(kept.map((f) => f.name), ["a.txt", "c.txt"]);
  assert.deepEqual(skipped.map((s) => s.name), ["b.txt"]);
  assert.equal(skipped[0].reason, "context size budget reached");
});

test("files beyond the byte ceiling are skipped unread", () => {
  const { kept, skipped } = collectAttachments([rec("huge.log", "x", { size: 3_000_000 })]);
  assert.equal(kept.length, 0);
  assert.ok(skipped[0].reason.includes("MB"));
});

test("the context block names files, sizes and end markers", () => {
  const block = formatAttachmentsBlock([rec("a.md", "# hi"), rec("b.json", "{}", { mime: "application/json" })]);
  assert.ok(block.startsWith("Attached files (2)."));
  assert.ok(block.includes("--- file: a.md (4 chars) ---"));
  assert.ok(block.includes("--- end of file: a.md ---"));
  assert.ok(block.includes("--- file: b.json (2 chars) ---"));
  // Folder paths show where the file came from.
  const withPath = formatAttachmentsBlock([rec("a.js", "1;", { path: "proj/src/a.js" })]);
  assert.ok(withPath.includes("a.js at proj/src/a.js"));
});

test("empty input formats to empty strings", () => {
  assert.equal(formatAttachmentsBlock([]), "");
  assert.equal(formatAttachmentsBlock(undefined), "");
  assert.equal(attachmentSummary([]), "");
  assert.equal(skippedSummary([]), "");
});

test("summaries are short and count the rest", () => {
  assert.equal(attachmentSummary([rec("a.md", "x"), rec("b.json", "y")]), "2 files: a.md, b.json");
  const five = Array.from({ length: 5 }, (_, i) => rec(`f${i}.txt`, "x"));
  assert.equal(attachmentSummary(five, 3), "5 files: f0.txt, f1.txt, f2.txt, +2 more");
  assert.equal(attachmentSummary([rec("a.md", "x")]), "1 file: a.md");
  assert.ok(skippedSummary([{ name: "p.png", reason: "not a text file" }]).includes("p.png"));
});

test("extension lookup handles dotted and plain names", () => {
  assert.equal(fileExtension("A.MD"), "md");
  assert.equal(fileExtension("Dockerfile"), "");
  assert.equal(isTextualFile({ name: "Dockerfile" }), true);
  assert.equal(isTextualFile({ name: "run.Dockerfile" }), true);
});
