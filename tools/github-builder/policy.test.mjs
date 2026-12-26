import test from "node:test";
import assert from "node:assert/strict";
import { changedPaths, isAllowedPath, validatePatch } from "./policy.mjs";

test("builder allows main-line application source, tests, companion source, docs and release notes", () => {
  for (const file of [
    "src/options/options.js",
    "src/common/developer.js",
    "tests/developer.test.js",
    "tools/trust5-companion/src/worker.js",
    "docs/FEATURE_PARITY.md",
    "README.md",
    "START-HERE.txt",
  ]) assert.equal(isAllowedPath(file), true, file);
});

test("builder denies workflows, its own code, package changes and protected policy/security", () => {
  for (const file of [
    ".github/workflows/chrome-build.yml",
    "tools/github-builder/agent.mjs",
    "tools/github-builder/policy.mjs",
    "manifest.json",
    "apps/extension/manifest.json",
    "package.json",
    "package-lock.json",
    "versions.lock.json",
    "src/common/builtin-key.json",
    "src/background/safety.js",
    "src/background/permissions.js",
    "src/common/backup-crypto.js",
    "src/common/secret-redaction.js",
    "extensions/chrome/manifest.json",
    "extensions/chrome/package.json",
    "extensions/chrome/package-lock.json",
    "extensions/chrome/src/background/agent/policy/prompts.js",
    "extensions/chrome/src/services/security/encryption.js",
    "../../outside.txt",
    "/tmp/outside.txt",
    ".env",
  ]) assert.equal(isAllowedPath(file), false, file);
});

test("diff parser finds edited and new files, with duplicates removed", () => {
  const patch = [
    "diff --git a/src/a.js b/src/a.js",
    "--- a/src/a.js",
    "+++ b/src/a.js",
    "diff --git a/tests/new.test.js b/tests/new.test.js",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/tests/new.test.js",
  ].join("\n");
  assert.deepEqual(changedPaths(patch), ["src/a.js", "tests/new.test.js"]);
});

test("builder rejects disallowed, oversized, empty, too-many-file and rename patches", () => {
  assert.throws(() => validatePatch(""), /missing|exceeds/);
  assert.throws(() => validatePatch("diff --git a/.github/workflows/x.yml b/.github/workflows/x.yml"), /restricted/);
  assert.throws(() => validatePatch("x".repeat(100_001)), /missing|exceeds/);
  assert.throws(() => validatePatch("diff --git a/a b/b"), /Renames/);
  const many = Array.from({ length: 21 }, (_, i) => `diff --git a/src/${i}.js b/src/${i}.js`).join("\n");
  assert.throws(() => validatePatch(many), /1-20/);
});
