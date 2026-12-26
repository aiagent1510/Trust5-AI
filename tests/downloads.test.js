// Tests for the pure download helpers (common/downloads.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import { sanitizeFilename, isDownloadableUrl } from "../src/common/downloads.js";

test("sanitizeFilename keeps a normal name", () => {
  assert.equal(sanitizeFilename("report.pdf"), "report.pdf");
});

test("sanitizeFilename strips directories and traversal", () => {
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("C:\\Users\\me\\report.pdf"), "report.pdf");
  assert.equal(sanitizeFilename("/tmp/secret.txt"), "secret.txt");
});

test("sanitizeFilename removes illegal characters", () => {
  assert.equal(sanitizeFilename('a<b>:c|"d?e*'), "abcde");
});

test("sanitizeFilename trims leading/trailing dots and spaces", () => {
  assert.equal(sanitizeFilename(" ..hidden.. "), "hidden");
  assert.equal(sanitizeFilename("  spaced  "), "spaced");
});

test("sanitizeFilename collapses whitespace", () => {
  assert.equal(sanitizeFilename("my   file\t name.pdf"), "my file name.pdf");
});

test("sanitizeFilename caps absurdly long names", () => {
  const out = sanitizeFilename("x".repeat(500) + ".pdf");
  assert.ok(out.length <= 120);
  assert.ok(out.endsWith("pdf"));
});

test("sanitizeFilename falls back when nothing is left", () => {
  assert.equal(sanitizeFilename(""), "download");
  assert.equal(sanitizeFilename("///"), "download");
  assert.equal(sanitizeFilename(null), "download");
});

test("isDownloadableUrl accepts http and https", () => {
  assert.equal(isDownloadableUrl("https://example.com/file.zip"), true);
  assert.equal(isDownloadableUrl("http://example.com/file.zip"), true);
});

test("isDownloadableUrl rejects other schemes and junk", () => {
  assert.equal(isDownloadableUrl("file:///etc/passwd"), false);
  assert.equal(isDownloadableUrl("chrome://settings"), false);
  assert.equal(isDownloadableUrl("javascript:alert(1)"), false);
  assert.equal(isDownloadableUrl(""), false);
  assert.equal(isDownloadableUrl(null), false);
  // Relative names are not addresses.
  assert.equal(isDownloadableUrl("report.pdf"), false);
  assert.equal(isDownloadableUrl("/docs/file.pdf"), false);
});
