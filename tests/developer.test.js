// Developer mode: allowlist and patch rules, version bump helpers, local
// self-code edits, GitHub test/coding/deploy actions (fake GitHub API and
// fake model), plus Settings, side panel, Developer page and workflow wiring.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SELF_DEV_TESTS_NAME,
  SELF_DEV_TESTS_WORKFLOW,
  applySelfCodeEdits,
  buildFileContext,
  bumpVersionTexts,
  canSelfDeploy,
  changedPaths,
  developerConfigured,
  extractJsonObject,
  isAllowedSelfCodePath,
  isHigherVersion,
  latestTestRunFor,
  normalizeDeveloperSettings,
  parseFileHints,
  parseVersion,
  prIsSelfDevPr,
  suggestNextVersion,
  taskKeywords,
  validateFilePick,
  validatePatch,
  workflowInputs,
} from "../src/common/developer.js";
import { encodeBase64, decodeBase64 } from "../src/common/github.js";
import {
  bumpVersionOnMain,
  deployPullRequest,
  dispatchWorkflow,
  listOpenPullRequests,
  listWorkflowRuns,
  mergePullRequest,
  runBugTests,
  runGithubBuilder,
  selfCodeWithActiveModel,
  testRepoConnection,
} from "../src/background/developer.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GH_ROOT = "/repos/aiagent1510/Trust5-AI";
const GH = { enabled: true, token: "ghp_fake_developer_test_token_1234567890", repo: "aiagent1510/Trust5-AI", branch: "main" };
const CONFIG = { github: GH, developer: { enabled: true, selfDeploy: true } };

function makeGithub(handler) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(String(url));
    const method = String(opts.method || "GET").toUpperCase();
    const raw = opts.body === undefined ? undefined : JSON.parse(opts.body);
    const call = { url: String(url), method, pathname: u.pathname, search: u.search, query: u.searchParams, body: raw, headers: opts.headers || {} };
    calls.push(call);
    const out = (await handler(call)) || { status: 500, json: { message: "unexpected route " + call.method + " " + call.pathname + call.search } };
    const status = out.status ?? 200;
    if (status === 204) return new Response(null, { status });
    return new Response(JSON.stringify(out.json ?? {}), { status, headers: { "content-type": "application/json" } });
  };
  return { calls, fetchImpl };
}

function versionRoutes(current = "1.6.0") {
  const files = {
    "manifest.json": JSON.stringify({ manifest_version: 3, name: "Trust5", version: current }, null, 2) + "\n",
    "apps/extension/manifest.json": JSON.stringify({ manifest_version: 3, name: "Trust5", version: current }, null, 2) + "\n",
    "package.json": JSON.stringify({ name: "trust5-agent", version: current }, null, 2) + "\n",
    "package-lock.json": JSON.stringify({ name: "trust5-agent", version: current, lockfileVersion: 3, packages: { "": { name: "trust5-agent", version: current } } }, null, 2) + "\n",
    "versions.lock.json": JSON.stringify({ extensionVersion: current, node: "24.22.1" }, null, 2) + "\n",
  };
  const blobShas = {};
  const tree = Object.keys(files).map((filePath) => {
    const sha = "blob-" + filePath.replace(/[^a-z0-9]/g, "");
    blobShas[sha] = files[filePath];
    return { path: filePath, type: "blob", mode: "100644", sha };
  });
  let blobs = 0;
  const routes = {
    "GET /git/ref/heads/main": () => ({ json: { object: { sha: "head1" } } }),
    "GET /git/commits/head1": () => ({ json: { tree: { sha: "tree1" } } }),
    "GET /git/trees/tree1": (call) => (call.query.get("recursive") === "1" ? { json: { tree, truncated: false } } : { json: { tree } }),
    "POST /git/blobs": () => { blobs++; return { json: { sha: "newblob" + blobs } }; },
    "POST /git/trees": () => ({ json: { sha: "newtree" } }),
    "POST /git/commits": () => ({ json: { sha: "newcommit" } }),
    "PATCH /git/refs/heads/main": () => ({ json: { object: { sha: "newcommit" } } }),
  };
  const handler = (call) => {
    if (call.method === "GET" && call.pathname.startsWith(GH_ROOT + "/git/blobs/")) {
      const sha = call.pathname.split("/").pop();
      return { json: { content: encodeBase64(blobShas[sha] || ""), encoding: "base64" } };
    }
    const rel = call.pathname.slice(GH_ROOT.length);
    const route = routes[`${call.method} ${rel}`];
    return route ? route(call) : null;
  };
  return { handler, files, blobShas };
}

// ------------------------------------------------------------- pure helpers

test("developer settings are off by default, self-deploy needs both switches and GitHub", () => {
  assert.deepEqual(normalizeDeveloperSettings(null), { enabled: false, selfDeploy: false });
  assert.deepEqual(normalizeDeveloperSettings({ enabled: false, selfDeploy: true }), { enabled: false, selfDeploy: false });
  assert.deepEqual(normalizeDeveloperSettings({ enabled: true, selfDeploy: true }), { enabled: true, selfDeploy: true });
  assert.equal(developerConfigured({ developer: { enabled: true }, github: { ...GH, enabled: false } }), false);
  assert.equal(developerConfigured({ developer: { enabled: true }, github: { ...GH, token: "" } }), false);
  assert.equal(developerConfigured({ developer: { enabled: true }, github: GH }), true);
  assert.equal(canSelfDeploy({ developer: { enabled: true, selfDeploy: false }, github: GH }), false);
  assert.equal(canSelfDeploy(CONFIG), true);
});

test("self-code allowlist permits main-line source and refuses workflows, manifests, packages, builder and security files", () => {
  for (const file of [
    "src/options/options.js",
    "src/common/developer.js",
    "tests/developer.test.js",
    "tools/trust5-companion/src/worker.js",
    "docs/DEVELOPER-MODE.md",
    "README.md",
    "START-HERE.txt",
  ]) assert.equal(isAllowedSelfCodePath(file), true, file);
  for (const file of [
    ".github/workflows/trust5-builder.yml",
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
    "extensions/chrome/src/background/agent/policy/prompts.js",
    "extensions/chrome/src/services/security/encryption.js",
    "../outside.js",
    "src/../../outside.js",
    "/etc/passwd",
    ".env",
    "src/.env.local",
    "",
  ]) assert.equal(isAllowedSelfCodePath(file), false, file);
  assert.equal(isAllowedSelfCodePath("src\\common\\developer.js"), true, "Windows separators are normalised");
});

test("patch validation shares the allowlist and still caps files and size", () => {
  assert.deepEqual(changedPaths("diff --git a/src/a.js b/src/a.js\n+++ b/src/a.js"), ["src/a.js"]);
  assert.equal(validatePatch("diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n").length, 1);
  assert.throws(() => validatePatch("diff --git a/manifest.json b/manifest.json"), /restricted/);
  assert.throws(() => validatePatch(""), /missing/);
  assert.throws(() => validatePatch("diff --git a/src/a.js b/src/b.js"), /Renames/);
});

test("version helpers suggest the next version and compare versions", () => {
  assert.deepEqual(parseVersion("v1.7.0"), { major: 1, minor: 7, patch: 0 });
  assert.equal(parseVersion("1.7"), null);
  assert.equal(suggestNextVersion("1.6.0"), "1.7.0");
  assert.equal(suggestNextVersion("1.6.0", "patch"), "1.6.1");
  assert.equal(suggestNextVersion("1.6.0", "major"), "2.0.0");
  assert.equal(suggestNextVersion("bad"), "");
  assert.equal(isHigherVersion("1.6.0", "1.7.0"), true);
  assert.equal(isHigherVersion("1.6.0", "1.6.1"), true);
  assert.equal(isHigherVersion("1.6.0", "1.6.0"), false);
  assert.equal(isHigherVersion("1.6.0", "1.5.9"), false);
  assert.equal(isHigherVersion("1.6.0", "nope"), false);
});

test("bumpVersionTexts updates every version file and keeps the rest of each file", () => {
  const { files } = versionRoutes("1.6.0");
  const out = bumpVersionTexts(files, "v1.7.0");
  assert.deepEqual(Object.keys(out).sort(), Object.keys(files).sort());
  assert.equal(JSON.parse(out["manifest.json"]).version, "1.7.0");
  assert.equal(JSON.parse(out["apps/extension/manifest.json"]).version, "1.7.0");
  assert.equal(JSON.parse(out["package.json"]).version, "1.7.0");
  const lock = JSON.parse(out["package-lock.json"]);
  assert.equal(lock.version, "1.7.0");
  assert.equal(lock.packages[""].version, "1.7.0");
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(JSON.parse(out["versions.lock.json"]).extensionVersion, "1.7.0");
  assert.equal(JSON.parse(out["versions.lock.json"]).node, "24.22.1");
  assert.ok(out["manifest.json"].endsWith("\n"));
  assert.ok(Object.values(out).every((text) => text.includes("1.7.0")));
  assert.throws(() => bumpVersionTexts({ "manifest.json": "{bad" }, "1.7.0"), /not valid JSON/);
  assert.throws(() => bumpVersionTexts({}, "1.7.0"), /No version files/);
  assert.throws(() => bumpVersionTexts(files, "bad"), /1\.7\.0/);
});

test("workflow inputs, PR checks and test-run lookup", () => {
  assert.deepEqual(workflowInputs({ task: "Fix it", empty: "", ref: null }), { task: "Fix it" });
  assert.equal(prIsSelfDevPr({ head: { ref: "trust5/local-abc" } }), true);
  assert.equal(prIsSelfDevPr({ head: { ref: "trust5/agent-123" } }), true);
  assert.equal(prIsSelfDevPr({ head: { ref: "feature/my-branch" } }), false);
  const runs = [
    { name: SELF_DEV_TESTS_NAME, workflow: ".github/workflows/self-dev-tests.yml", status: "completed", conclusion: "success", sha: "abc", createdAt: "2026-12-26T10:00:00Z" },
    { name: SELF_DEV_TESTS_NAME, workflow: ".github/workflows/self-dev-tests.yml", status: "completed", conclusion: "failure", sha: "abc", createdAt: "2026-12-26T09:00:00Z" },
    { name: "Chrome extension build", workflow: ".github/workflows/chrome-build.yml", status: "completed", conclusion: "failure", sha: "abc", createdAt: "2026-12-26T11:00:00Z" },
  ];
  assert.equal(latestTestRunFor(runs, "abc").conclusion, "success");
  assert.equal(latestTestRunFor(runs, "zzz"), null);
});

test("JSON extraction, file picks, hints and local self-code edits", () => {
  assert.deepEqual(extractJsonObject("```json\n{\"files\":[\"src/a.js\"]}\n```"), { files: ["src/a.js"] });
  assert.equal(extractJsonObject("no json here"), null);
  assert.deepEqual(validateFilePick({ files: ["src/a.js", "src/a.js", "manifest.json", "docs/x.md"] }, ["src/a.js", "manifest.json", "docs/x.md"]).files, ["src/a.js", "docs/x.md"]);
  assert.equal(validateFilePick({ files: ["manifest.json"] }, ["manifest.json"]).ok, false);
  assert.deepEqual(parseFileHints("src/a.js, src/b.js", ["src/a.js", "src/b.js"]).files, ["src/a.js", "src/b.js"]);
  assert.match(parseFileHints("manifest.json", ["manifest.json"]).error, /outside the files/);
  assert.match(parseFileHints("src/missing.js", ["src/a.js"]).error, /not found/);

  const originals = { "src/a.js": "const x = 1;\nconst y = 2;\n", "src/b.js": "export const b = 1;\n" };
  const ok = applySelfCodeEdits(originals, [{ path: "src/a.js", find: "const x = 1;", replace: "const x = 42;" }]);
  assert.equal(ok.ok, true);
  assert.equal(ok.files.length, 1);
  assert.equal(ok.files[0].content, "const x = 42;\nconst y = 2;\n");
  assert.equal(originals["src/a.js"], "const x = 1;\nconst y = 2;\n", "input text is not changed");

  assert.match(applySelfCodeEdits(originals, [{ path: "src/a.js", find: "missing", replace: "x" }]).error, /not found/);
  assert.match(applySelfCodeEdits(originals, [{ path: "src/a.js", find: "const", replace: "let" }]).error, /more than once/);
  assert.match(applySelfCodeEdits(originals, [{ path: "src/a.js", find: "const x = 1;", replace: "const x = 1;" }]).error, /did not change/);
  assert.match(applySelfCodeEdits(originals, [{ path: "manifest.json", find: "a", replace: "b" }]).error, /not read/);
  assert.match(applySelfCodeEdits(originals, []).error, /no edits/i);
  const nine = Array.from({ length: 9 }, () => ({ path: "src/a.js", find: "const x = 1;", replace: "const x = 1;" }));
  assert.match(applySelfCodeEdits(originals, nine).error, /more than 8 edits/);
});

test("task keywords and long-file context show an outline and matching lines", () => {
  const keys = taskKeywords("The Telegram Test bot button does not answer");
  assert.ok(keys.includes("telegram"));
  assert.ok(!keys.includes("the"));
  const lines = [];
  for (let i = 0; i < 900; i++) lines.push(`  // filler line ${i}`);
  lines.push("export function testTelegramBot() { return 'telegram'; }");
  for (let i = 0; i < 400; i++) lines.push(`  const filler${i} = ${i};`);
  const big = lines.join("\n");
  assert.ok(big.length > 24_000);
  const context = buildFileContext("src/options/options.js", big, "Test Telegram bot button", 24_000);
  assert.ok(context.includes("excerpt"));
  assert.ok(context.includes("OUTLINE:"));
  assert.ok(context.includes("testTelegramBot"));
  assert.ok(context.includes("MATCHING LINES:"));
  assert.ok(context.includes("telegram"));
  assert.ok(context.length <= 24_000);
  const short = buildFileContext("src/small.js", "const a = 1;\n", "anything");
  assert.equal(short, "--- FILE src/small.js ---\nconst a = 1;\n");
});

// --------------------------------------------------------- GitHub background

test("dispatchWorkflow posts to the workflow dispatch endpoint with a JSON string input and masked errors", async () => {
  const gh = makeGithub((call) => {
    if (call.method === "POST" && call.pathname === `${GH_ROOT}/actions/workflows/self-dev-tests.yml/dispatches`) return { status: 204 };
    if (call.method === "POST" && call.pathname === `${GH_ROOT}/actions/workflows/trust5-builder.yml/dispatches`) return { status: 204 };
    if (call.method === "POST" && call.pathname === `${GH_ROOT}/actions/workflows/bad.yml/dispatches`) return { status: 422, json: { message: "Workflow does not have workflow_dispatch" } };
    return null;
  });
  const ok = await dispatchWorkflow(GH, SELF_DEV_TESTS_WORKFLOW, {}, { fetchImpl: gh.fetchImpl });
  assert.equal(ok.ok, true, ok.error);
  const first = gh.calls[0];
  assert.equal(first.method, "POST");
  assert.equal(first.url, "https://api.github.com" + GH_ROOT + "/actions/workflows/self-dev-tests.yml/dispatches");
  assert.deepEqual(first.body, { ref: "main" });
  assert.equal(first.headers.Authorization, "Bearer " + GH.token);
  assert.equal(first.url.includes(GH.token), false, "the token never goes in a URL");

  const builder = await runGithubBuilder(GH, "Fix the settings hint under the developer card", { fetchImpl: gh.fetchImpl });
  assert.equal(builder.ok, true, builder.error);
  assert.deepEqual(gh.calls[1].body, { ref: "main", inputs: { task: "Fix the settings hint under the developer card" } });

  const tests = await runBugTests(GH, {}, { fetchImpl: gh.fetchImpl });
  assert.equal(tests.ok, true, tests.error);
  assert.match(tests.url, /self-dev-tests\.yml$/);

  const bad = await dispatchWorkflow(GH, "bad.yml", {}, { fetchImpl: gh.fetchImpl });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.includes(GH.token), false);
  assert.match(bad.error, /github refuses|422|workflow/i);
});

test("listWorkflowRuns, testRepoConnection and listOpenPullRequests read GitHub replies", async () => {
  const gh = makeGithub((call) => {
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/actions/workflows/self-dev-tests.yml/runs`) {
      return { json: { workflow_runs: [{ id: 7, name: SELF_DEV_TESTS_NAME, path: ".github/workflows/self-dev-tests.yml", status: "completed", conclusion: "success", head_sha: "sha1", head_branch: "main", html_url: "https://github.com/x/runs/7", created_at: "2026-12-26T10:00:00Z" }] } };
    }
    if (call.method === "GET" && call.pathname === GH_ROOT) {
      return { json: { html_url: "https://github.com/aiagent1510/Trust5-AI", private: false, default_branch: "main", permissions: { push: true } } };
    }
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/contents/manifest.json`) {
      return { json: { type: "file", sha: "m1", encoding: "base64", content: encodeBase64(JSON.stringify({ version: "1.6.0" })) } };
    }
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/pulls`) {
      return {
        json: [
          { number: 12, title: "Fix hint", state: "open", draft: false, html_url: "https://github.com/x/pull/12", head: { ref: "trust5/local-abc", sha: "prsha1" }, base: { ref: "main" }, mergeable_state: "clean" },
          { number: 13, title: "Human branch", state: "open", draft: false, html_url: "https://github.com/x/pull/13", head: { ref: "feature/x", sha: "prsha2" }, base: { ref: "main" } },
        ],
      };
    }
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/actions/runs`) {
      if (call.query.get("head_sha") === "prsha1") {
        return { json: { workflow_runs: [{ id: 9, name: SELF_DEV_TESTS_NAME, path: ".github/workflows/self-dev-tests.yml", status: "completed", conclusion: "success", head_sha: "prsha1", created_at: "2026-12-26T10:00:00Z" }] } };
      }
      return { json: { workflow_runs: [] } };
    }
    return null;
  });
  const runs = await listWorkflowRuns(GH, SELF_DEV_TESTS_WORKFLOW, { branch: "main" }, { fetchImpl: gh.fetchImpl });
  assert.equal(runs.ok, true, runs.error);
  assert.equal(runs.runs[0].conclusion, "success");
  assert.equal(runs.runs[0].id, 7);

  const info = await testRepoConnection(GH, { fetchImpl: gh.fetchImpl });
  assert.equal(info.ok, true, info.error);
  assert.equal(info.repo, "aiagent1510/Trust5-AI");
  assert.equal(info.version, "1.6.0");
  assert.equal(info.canPush, true);

  const prs = await listOpenPullRequests(GH, { fetchImpl: gh.fetchImpl });
  assert.equal(prs.ok, true, prs.error);
  assert.equal(prs.prs.length, 2);
  assert.equal(prs.prs[0].selfDev, true);
  assert.equal(prs.prs[0].tests.conclusion, "success");
  assert.equal(prs.prs[1].selfDev, false);
  assert.equal(prs.prs[1].tests, null);
});

test("bumpVersionOnMain makes one atomic version-bump commit and refuses a lower version", async () => {
  const vr = versionRoutes("1.6.0");
  const gh = makeGithub(vr.handler);
  const out = await bumpVersionOnMain(GH, "1.7.0", { fetchImpl: gh.fetchImpl });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.version, "1.7.0");
  assert.equal(out.previous, "1.6.0");
  assert.equal(out.commit, "newcommit");
  assert.equal(out.files.length, 5);
  const patchRef = gh.calls.find((c) => c.method === "PATCH" && c.pathname.endsWith("/git/refs/heads/main"));
  assert.deepEqual(patchRef.body, { sha: "newcommit", force: false });
  const blobs = gh.calls.filter((c) => c.method === "POST" && c.pathname.endsWith("/git/blobs"));
  assert.equal(blobs.length, 5);
  assert.ok(blobs.some((b) => decodeBase64(b.body.content).includes('"version": "1.7.0"')));
  const tree = gh.calls.find((c) => c.method === "POST" && c.pathname.endsWith("/git/trees"));
  assert.equal(tree.body.base_tree, "tree1");
  assert.equal(tree.body.tree.length, 5);
  const commit = gh.calls.find((c) => c.method === "POST" && c.pathname.endsWith("/git/commits"));
  assert.deepEqual(commit.body.parents, ["head1"]);
  assert.match(commit.body.message, /Release v1\.7\.0/);

  const low = await bumpVersionOnMain(GH, "1.6.0", { fetchImpl: gh.fetchImpl });
  assert.equal(low.ok, false);
  assert.match(low.error, /must be higher than the current 1\.6\.0/);
});

test("deployPullRequest needs self-deploy, a self-dev PR and a passing test run, then merges and bumps", async () => {
  const vr = versionRoutes("1.6.0");
  let prRun = { status: "completed", conclusion: "success" };
  const handler = (call) => {
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/pulls/12`) {
      return { json: { number: 12, title: "Fix hint", state: "open", draft: false, html_url: "https://github.com/x/pull/12", head: { ref: "trust5/local-abc", sha: "prsha1" }, base: { ref: "main" } } };
    }
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/pulls/14`) {
      return { json: { number: 14, title: "Other", state: "open", draft: false, head: { ref: "feature/x", sha: "prsha2" }, base: { ref: "main" } } };
    }
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/actions/runs` && call.query.get("head_sha") === "prsha1") {
      return { json: { workflow_runs: [{ id: 9, name: SELF_DEV_TESTS_NAME, path: ".github/workflows/self-dev-tests.yml", status: prRun.status, conclusion: prRun.conclusion, head_sha: "prsha1", created_at: "2026-12-26T10:00:00Z" }] } };
    }
    if (call.method === "PUT" && call.pathname === `${GH_ROOT}/pulls/12/merge`) return { json: { merged: true, sha: "merge1" } };
    return vr.handler(call);
  };

  const offGh = makeGithub(handler);
  const off = await deployPullRequest({ github: GH, developer: { enabled: true, selfDeploy: false } }, { number: 12, version: "1.7.0" }, { fetchImpl: offGh.fetchImpl });
  assert.equal(off.ok, false);
  assert.match(off.error, /Self-deploy is off/);

  const gh1 = makeGithub(handler);
  const wrongPr = await deployPullRequest(CONFIG, { number: 14, version: "1.7.0" }, { fetchImpl: gh1.fetchImpl });
  assert.equal(wrongPr.ok, false);
  assert.match(wrongPr.error, /Only pull requests from Trust5 self-dev/);

  prRun = { status: "in_progress", conclusion: null };
  const gh2 = makeGithub(handler);
  const running = await deployPullRequest(CONFIG, { number: 12, version: "1.7.0" }, { fetchImpl: gh2.fetchImpl });
  assert.equal(running.ok, false);
  assert.match(running.error, /in_progress/);

  prRun = { status: "completed", conclusion: "failure" };
  const gh3 = makeGithub(handler);
  const failed = await deployPullRequest(CONFIG, { number: 12, version: "1.7.0" }, { fetchImpl: gh3.fetchImpl });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /did not pass/);

  prRun = { status: "completed", conclusion: "success" };
  const gh4 = makeGithub(handler);
  const done = await deployPullRequest(CONFIG, { number: 12, version: "1.7.0" }, { fetchImpl: gh4.fetchImpl });
  assert.equal(done.ok, true, done.error);
  assert.equal(done.merged, true);
  assert.equal(done.version, "1.7.0");
  assert.match(done.actionsUrl, /local-setup-release\.yml$/);
  const merge = gh4.calls.find((c) => c.method === "PUT" && c.pathname.endsWith("/pulls/12/merge"));
  assert.deepEqual(merge.body, { merge_method: "squash" });
  const bumpTree = gh4.calls.find((c) => c.method === "POST" && c.pathname.endsWith("/git/trees"));
  assert.ok(bumpTree, "version bump ran after the merge");
  const order = gh4.calls.map((c) => c.method + " " + c.pathname);
  assert.ok(order.indexOf("PUT " + GH_ROOT + "/pulls/12/merge") < order.findIndex((x) => x.endsWith("/git/trees")), "merge happens before the version bump");
});

test("mergePullRequest reports a refused merge", async () => {
  const gh = makeGithub((call) => {
    if (call.method === "PUT" && call.pathname.endsWith("/pulls/9/merge")) return { json: { merged: false, message: "Pull Request is not mergeable" } };
    return null;
  });
  const out = await mergePullRequest(GH, 9, { fetchImpl: gh.fetchImpl });
  assert.equal(out.ok, false);
  assert.match(out.error, /not mergeable/);
});

test("selfCodeWithActiveModel picks a file, asks for exact edits and opens a trust5/local PR", async () => {
  const original = "export function value() {\n  return 1;\n}\n";
  const gh = makeGithub((call) => {
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/git/trees/main`) {
      return { json: { tree: [
        { path: "src/example.js", type: "blob" },
        { path: "src/common/other.js", type: "blob" },
        { path: "manifest.json", type: "blob" },
        { path: "src/common/builtin-key.json", type: "blob" },
      ] } };
    }
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/contents/src/example.js`) {
      return { json: { type: "file", path: "src/example.js", sha: "file1", encoding: "base64", content: encodeBase64(original) } };
    }
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/git/ref/heads/main`) return { json: { object: { sha: "base1" } } };
    if (call.method === "POST" && call.pathname === `${GH_ROOT}/git/refs`) return { json: { ref: call.body.ref } };
    if (call.method === "PUT" && call.pathname === `${GH_ROOT}/contents/src/example.js`) return { json: { content: { sha: "new1" }, commit: { sha: "c1" } } };
    if (call.method === "POST" && call.pathname === `${GH_ROOT}/pulls`) return { json: { number: 12, html_url: "https://github.com/aiagent1510/Trust5-AI/pull/12" } };
    return null;
  });
  const turns = [];
  const chat = async (_provider, opts) => {
    turns.push(opts);
    if (turns.length === 1) {
      assert.match(opts.system, /pick source files/i);
      assert.ok(opts.messages[0].content.includes("src/example.js"));
      assert.equal(opts.messages[0].content.includes("manifest.json"), false, "restricted files are not offered");
      return "```json\n{\"files\":[\"src/example.js\"]}\n```";
    }
    assert.match(opts.system, /self-coding agent/i);
    assert.ok(opts.messages[0].content.includes("return 1;"));
    return JSON.stringify({
      title: "Return 2 from value",
      summary: "Changes value() to return 2.",
      edits: [{ path: "src/example.js", find: "return 1;", replace: "return 2;" }],
    });
  };
  const progress = [];
  const out = await selfCodeWithActiveModel(
    CONFIG,
    { id: "p1", name: "Fake model", model: "fake-model" },
    { task: "Make value() return 2", files: "" },
    { fetchImpl: gh.fetchImpl, chat, onProgress: (m) => progress.push(m) },
  );
  assert.equal(out.ok, true, out.error);
  assert.equal(out.number, 12);
  assert.match(out.branch, /^trust5\/local-/);
  assert.deepEqual(out.files, ["src/example.js"]);
  assert.ok(progress.length >= 3);
  const refs = gh.calls.find((c) => c.method === "POST" && c.pathname.endsWith("/git/refs"));
  assert.equal(refs.body.sha, "base1");
  const put = gh.calls.find((c) => c.method === "PUT" && c.pathname.endsWith("/contents/src/example.js"));
  assert.equal(decodeBase64(put.body.content), original.replace("return 1;", "return 2;"));
  assert.equal(put.body.sha, "file1");
  assert.equal(put.body.branch, out.branch);
  const pr = gh.calls.find((c) => c.method === "POST" && c.pathname === `${GH_ROOT}/pulls`);
  assert.equal(pr.body.head, out.branch);
  assert.equal(pr.body.base, "main");
  assert.match(pr.body.title, /Return 2 from value/);
  assert.match(pr.body.body, /Developer mode/);
});

test("selfCodeWithActiveModel refuses when developer mode is off, a file hint is restricted, or an edit misses", async () => {
  const off = await selfCodeWithActiveModel({ github: GH, developer: { enabled: false } }, { model: "m" }, { task: "Make value() return 2" });
  assert.equal(off.ok, false);
  assert.match(off.error, /Developer mode is off/);

  const gh = makeGithub((call) => {
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/git/trees/main`) return { json: { tree: [{ path: "src/example.js", type: "blob" }] } };
    return null;
  });
  const restricted = await selfCodeWithActiveModel(CONFIG, { model: "m" }, { task: "Change the manifest", files: "manifest.json" }, { fetchImpl: gh.fetchImpl, chat: async () => "" });
  assert.equal(restricted.ok, false);
  assert.match(restricted.error, /outside the files/);

  const gh2 = makeGithub((call) => {
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/git/trees/main`) return { json: { tree: [{ path: "src/example.js", type: "blob" }] } };
    if (call.method === "GET" && call.pathname === `${GH_ROOT}/contents/src/example.js`) return { json: { type: "file", sha: "f1", encoding: "base64", content: encodeBase64("const a = 1;\n") } };
    return null;
  });
  let n = 0;
  const missed = await selfCodeWithActiveModel(CONFIG, { model: "m" }, { task: "Change the value", files: "src/example.js" }, {
    fetchImpl: gh2.fetchImpl,
    chat: async () => {
      n++;
      if (n === 1) return JSON.stringify({ title: "Bad edit", summary: "x", edits: [{ path: "src/example.js", find: "not there", replace: "x" }] });
      return "";
    },
  });
  assert.equal(missed.ok, false);
  assert.match(missed.error, /not found/);
  assert.equal(gh2.calls.some((c) => c.method === "POST" && c.pathname.endsWith("/pulls")), false, "no PR on a failed edit");
});

// ----------------------------------------------------- wiring and packaging

test("Settings has the Developer mode card and Telegram test buttons, and wires them", () => {
  const html = fs.readFileSync(path.join(root, "src/options/options.html"), "utf8");
  for (const id of ["sec-developer", "dv-enabled", "dv-self-deploy", "dv-status", "rm-tg-test", "rm-tg-send", "rm-tg-test-status"]) {
    assert.ok(html.includes(`id="${id}"`), `options.html has #${id}`);
  }
  assert.ok(html.includes('href="#sec-developer"'), "the rail links to Developer mode");
  const js = fs.readFileSync(path.join(root, "src/options/options.js"), "utf8");
  for (const bit of ["function wireDeveloper(", "wireDeveloper();", "function renderDeveloper(", "renderDeveloper();", "function testTelegramBot(", "function sendTelegramTest(", "MSG.REMOTE_TELEGRAM_TEST", "MSG.REMOTE_TELEGRAM_SEND"]) {
    assert.ok(js.includes(bit), `options.js has ${bit}`);
  }
  const constants = fs.readFileSync(path.join(root, "src/common/constants.js"), "utf8");
  assert.match(constants, /developer: \{\s*enabled: false,\s*selfDeploy: false,\s*\}/);
  assert.ok(constants.includes('REMOTE_TELEGRAM_TEST: "remote_telegram_test"'));
  assert.ok(constants.includes('REMOTE_TELEGRAM_SEND: "remote_telegram_send"'));
  const storage = fs.readFileSync(path.join(root, "src/background/storage.js"), "utf8");
  assert.ok(storage.includes("normalizeDeveloperSettings"));
  assert.ok(storage.includes("developer: normalizeDeveloperSettings(stored.developer)"));
  const sw = fs.readFileSync(path.join(root, "src/background/service-worker.js"), "utf8");
  for (const bit of ["MSG.REMOTE_TELEGRAM_TEST", "MSG.REMOTE_TELEGRAM_SEND", "telegramGetMe", "telegramConfigured"]) {
    assert.ok(sw.includes(bit), `service-worker.js has ${bit}`);
  }
});

test("side panel has the Developer rail icon and opens the Developer page", () => {
  const html = fs.readFileSync(path.join(root, "src/sidepanel/sidepanel.html"), "utf8");
  assert.match(html, /id="rail-developer"[^>]*title="Developer mode/);
  assert.ok(html.includes('href="#ic-code"'));
  const js = fs.readFileSync(path.join(root, "src/sidepanel/sidepanel.js"), "utf8");
  for (const bit of [
    'railDeveloper: document.getElementById("rail-developer")',
    'els.railDeveloper?.addEventListener("click", () => toggleDeveloperPage()',
    'developer: "src/developer/developer.html"',
    "async function toggleDeveloperPage()",
    "toggleDeveloperPage()",
  ]) assert.ok(js.includes(bit), `sidepanel.js has ${bit}`);
});

test("Developer page and background module expose the expected controls", () => {
  const html = fs.readFileSync(path.join(root, "src/developer/developer.html"), "utf8");
  for (const id of ["dev-enabled", "dev-self-deploy", "dev-repo-status", "dev-run-tests", "dev-tests-status", "dev-task", "dev-files", "dev-code", "dev-builder", "dev-code-status", "dev-version", "dev-deploy-status", "dev-prs"]) {
    assert.ok(html.includes(`id="${id}"`), `developer.html has #${id}`);
  }
  const js = fs.readFileSync(path.join(root, "src/developer/developer.js"), "utf8");
  for (const bit of ["selfCodeWithActiveModel", "runBugTests", "runGithubBuilder", "deployPullRequest", "listOpenPullRequests", "window.confirm", "canSelfDeploy"]) {
    assert.ok(js.includes(bit), `developer.js has ${bit}`);
  }
  const css = fs.readFileSync(path.join(root, "src/developer/developer.css"), "utf8");
  assert.ok(css.includes(".dev-card"));
  const bg = fs.readFileSync(path.join(root, "src/background/developer.js"), "utf8");
  for (const bit of ["SELF_DEV_VERSION_FILES", "Only pull requests from Trust5 self-dev", "deployPullRequest", "selfCodeWithActiveModel", "bumpVersionOnMain"]) {
    assert.ok(bg.includes(bit), `background/developer.js has ${bit}`);
  }
});

test("workflows and docs cover the self-dev tests, the retargeted builder and the current version", () => {
  const testsYml = fs.readFileSync(path.join(root, ".github/workflows/self-dev-tests.yml"), "utf8");
  for (const bit of ["workflow_dispatch", "pull_request", "npm test", "node --test tools/trust5-companion/src/*.test.cjs", "node --test tools/github-builder/*.test.mjs", "node scripts/verify-pins.mjs"]) {
    assert.ok(testsYml.includes(bit), `self-dev-tests.yml has ${bit}`);
  }
  const builderYml = fs.readFileSync(path.join(root, ".github/workflows/trust5-builder.yml"), "utf8");
  assert.ok(builderYml.includes("node tools/github-builder/agent.mjs"));
  assert.ok(builderYml.includes("src tests tools/trust5-companion/src docs README.md START-HERE.txt"));
  assert.ok(builderYml.includes("npm test"));
  const policy = fs.readFileSync(path.join(root, "tools/github-builder/policy.mjs"), "utf8");
  assert.ok(policy.includes("src/common/developer.js"));
  const readme = fs.readFileSync(path.join(root, "tools/github-builder/README.md"), "utf8");
  assert.match(readme, /main-line Trust5 root extension/);
  const start = fs.readFileSync(path.join(root, "START-HERE.txt"), "utf8");
  assert.ok(start.includes("NEW IN v1.7.0"));
  assert.ok(start.includes("Test bot"));
  const current = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")).version;
  for (const [file, pick] of [
    ["manifest.json", (j) => j.version],
    ["apps/extension/manifest.json", (j) => j.version],
    ["package.json", (j) => j.version],
    ["package-lock.json", (j) => j.packages[""].version],
    ["versions.lock.json", (j) => j.extensionVersion],
  ]) {
    assert.equal(pick(JSON.parse(fs.readFileSync(path.join(root, file), "utf8"))), current, `${file} is ${current}`);
  }
});
