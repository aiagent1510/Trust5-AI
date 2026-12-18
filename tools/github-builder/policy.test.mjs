import test from "node:test";
import assert from "node:assert/strict";
import { changedPaths, isAllowedPath, validatePatch } from "./policy.mjs";

test("builder allows application source, tests, companion source, docs and README", () => {
  for (const file of [
    "extensions/chrome/src/chat/ChatBox.jsx",
    "extensions/chrome/tests/modelIntelligence.test.cjs",
    "tools/trust5-companion/src/worker.js",
    "docs/FEATURE_PARITY.md",
    "README.md",
  ]) assert.equal(isAllowedPath(file), true, file);
});

test("builder denies workflows, its own code, package changes and protected policy/security", () => {
  for (const file of [
    ".github/workflows/chrome-build.yml",
    "tools/github-builder/agent.mjs",
    "extensions/chrome/manifest.json",
    "extensions/chrome/package.json",
    "extensions/chrome/package-lock.json",
    "extensions/chrome/src/background/agent/policy/prompts.js",
    "extensions/chrome/src/services/security/encryption.js",
    "../../outside.txt",
    "/tmp/outside.txt",
  ]) assert.equal(isAllowedPath(file), false, file);
});

test("diff parser finds edited and new files, with duplicates removed", () => {
  const patch = [
    "diff --git a/extensions/chrome/src/a.js b/extensions/chrome/src/a.js",
    "--- a/extensions/chrome/src/a.js",
    "+++ b/extensions/chrome/src/a.js",
    "diff --git a/extensions/chrome/tests/new.test.js b/extensions/chrome/tests/new.test.js",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/extensions/chrome/tests/new.test.js",
  ].join("\n");
  assert.deepEqual(changedPaths(patch), ["extensions/chrome/src/a.js", "extensions/chrome/tests/new.test.js"]);
});

test("builder rejects disallowed, oversized, empty, too-many-file and rename patches", () => {
  assert.throws(() => validatePatch(""), /missing|exceeds/);
  assert.throws(() => validatePatch("diff --git a/.github/workflows/x.yml b/.github/workflows/x.yml"), /restricted/);
  assert.throws(() => validatePatch("x".repeat(100_001)), /missing|exceeds/);
  assert.throws(() => validatePatch("diff --git a/a b/b"), /Renames/);
  const many = Array.from({ length: 21 }, (_, i) => `diff --git a/extensions/chrome/src/${i}.js b/extensions/chrome/src/${i}.js`).join("\n");
  assert.throws(() => validatePatch(many), /1–20/);
});
