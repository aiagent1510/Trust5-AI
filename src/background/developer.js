// Developer mode actions over the GitHub REST API: run bug tests, ask the
// GitHub builder for a change, self-code with the active model, review open
// self-dev pull requests, merge one and bump the version so the release
// workflow builds and (when store secrets exist) publishes the new version.
//
// The token is only ever placed in the Authorization header. Every result is
// plain data ({ ok, ... }), so the Developer page and node --test share it.

import {
  SELF_DEV_TESTS_WORKFLOW,
  SELF_DEV_BUILDER_WORKFLOW,
  SELF_DEV_RELEASE_WORKFLOW,
  SELF_DEV_VERSION_FILES,
  SELF_DEV_PICK_FILES,
  applySelfCodeEdits,
  buildFileContext,
  bumpVersionTexts,
  canSelfDeploy,
  decodeBase64,
  encodeBase64,
  extractJsonObject,
  isAllowedSelfCodePath,
  isHigherVersion,
  latestTestRunFor,
  normalizeDeveloperSettings,
  parseFileHints,
  parseVersion,
  prSummary,
  validateFilePick,
  validateSelfCodeTitle,
  workflowInputs,
  workflowRunSummary,
} from "../common/developer.js";
import { githubConfigured, normalizeGithubSettings, parseRepo } from "../common/github.js";
import { contentPath, gh as githubApi } from "./github-tools.js";
import { callModel } from "./providers.js";

function settingsOf(config) {
  const s = normalizeGithubSettings(config?.github);
  return githubConfigured(s) ? s : null;
}

function repoOf(settings) {
  return parseRepo(settings?.repo);
}

async function readRepoText(settings, path, ref, deps = {}) {
  const r = repoOf(settings);
  if (!r) return { ok: false, error: "Add the GitHub repo as owner/name in Settings > GitHub fixes." };
  const qs = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const out = await githubApi(settings, "GET", contentPath(r.owner, r.repo, path) + qs, undefined, deps);
  if (!out.ok) return out;
  const j = out.json;
  if (Array.isArray(j) || !j || j.type !== "file") return { ok: false, error: `${path} is not a file on ${ref || "the base branch"}.` };
  if (j.encoding === "none" || (!j.content && j.size > 0)) return { ok: false, error: `${path} is too large to read through the GitHub API.` };
  return { ok: true, text: decodeBase64(j.content || ""), sha: String(j.sha || "") };
}

/** Allowed text files on the base branch (a compact list for the model). */
export async function listRepoTextPaths(settings, ref, deps = {}) {
  const r = repoOf(settings);
  if (!r) return { ok: false, error: "Add the GitHub repo as owner/name in Settings > GitHub fixes." };
  const out = await githubApi(settings, "GET", `/repos/${r.owner}/${r.repo}/git/trees/${encodeURIComponent(ref || "main")}?recursive=1`, undefined, deps);
  if (!out.ok) return out;
  const entries = Array.isArray(out.json?.tree) ? out.json.tree : [];
  const paths = entries
    .filter((e) => e && e.type === "blob" && isAllowedSelfCodePath(e.path) && /\.(?:js|jsx|cjs|mjs|css|html|md|txt)$/.test(String(e.path)))
    .map((e) => String(e.path))
    .sort();
  if (!paths.length) return { ok: false, error: `No files that self-coding may change were found on ${ref || "main"}.` };
  return { ok: true, paths: paths.slice(0, 600), truncated: out.json?.truncated === true };
}

/** Connection check for the Developer page: repo details and current version. */
export async function testRepoConnection(settings, deps = {}) {
  const r = repoOf(settings);
  if (!r) return { ok: false, error: "Add the GitHub repo as owner/name in Settings > GitHub fixes." };
  const out = await githubApi(settings, "GET", `/repos/${r.owner}/${r.repo}`, undefined, deps);
  if (!out.ok) return out;
  const j = out.json || {};
  let version = "";
  const man = await readRepoText(settings, "manifest.json", settings.branch || "main", deps);
  if (man.ok) {
    try { version = String(JSON.parse(man.text).version || ""); } catch { version = ""; }
  }
  return {
    ok: true,
    repo: `${r.owner}/${r.repo}`,
    branch: settings.branch || "main",
    htmlUrl: String(j.html_url || ""),
    private: j.private === true,
    defaultBranch: String(j.default_branch || ""),
    canPush: j.permissions?.push === true,
    version,
  };
}

// ---------------------------------------------------------------------------
// Workflows: bug tests and the GitHub builder.
// ---------------------------------------------------------------------------

export async function listWorkflowRuns(settings, workflowFile, { branch = "", perPage = 5 } = {}, deps = {}) {
  const r = repoOf(settings);
  if (!r) return { ok: false, error: "Add the GitHub repo as owner/name in Settings > GitHub fixes." };
  const qs = new URLSearchParams({ per_page: String(Math.min(20, Math.max(1, Number(perPage) || 5))) });
  if (branch) qs.set("branch", branch);
  const out = await githubApi(settings, "GET", `/repos/${r.owner}/${r.repo}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?${qs.toString()}`, undefined, deps);
  if (!out.ok) return out;
  const runs = (Array.isArray(out.json?.workflow_runs) ? out.json.workflow_runs : []).map(workflowRunSummary);
  return { ok: true, runs };
}

export async function listTestRunsForSha(settings, sha, deps = {}) {
  const r = repoOf(settings);
  if (!r) return { ok: false, error: "Add the GitHub repo as owner/name in Settings > GitHub fixes." };
  const qs = new URLSearchParams({ head_sha: String(sha || ""), per_page: "30" });
  const out = await githubApi(settings, "GET", `/repos/${r.owner}/${r.repo}/actions/runs?${qs.toString()}`, undefined, deps);
  if (!out.ok) return out;
  const runs = (Array.isArray(out.json?.workflow_runs) ? out.json.workflow_runs : []).map(workflowRunSummary);
  return { ok: true, runs };
}

export async function dispatchWorkflow(settings, workflowFile, { ref = "", inputs = {} } = {}, deps = {}) {
  const r = repoOf(settings);
  if (!r) return { ok: false, error: "Add the GitHub repo as owner/name in Settings > GitHub fixes." };
  const useRef = String(ref || settings.branch || "main");
  const payload = { ref: useRef };
  const filled = workflowInputs(inputs);
  if (Object.keys(filled).length) payload.inputs = filled;
  const out = await githubApi(settings, "POST", `/repos/${r.owner}/${r.repo}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`, payload, deps);
  if (!out.ok) return out;
  return {
    ok: true,
    workflow: workflowFile,
    ref: useRef,
    url: `https://github.com/${r.owner}/${r.repo}/actions/workflows/${workflowFile}`,
  };
}

export async function runBugTests(settings, opts = {}, deps = {}) {
  return dispatchWorkflow(settings, SELF_DEV_TESTS_WORKFLOW, { ref: opts.ref || "", inputs: {} }, deps);
}

export async function runGithubBuilder(settings, task, deps = {}) {
  const text = String(task || "").trim();
  if (text.length < 8) return { ok: false, error: "Describe the bug or change in a sentence or two." };
  if (text.length > 4000) return { ok: false, error: "Keep the task under 4000 characters." };
  return dispatchWorkflow(settings, SELF_DEV_BUILDER_WORKFLOW, { inputs: { task: text } }, deps);
}

// ---------------------------------------------------------------------------
// Review: open pull requests with the latest bug-test result per self-dev PR.
// ---------------------------------------------------------------------------

export async function listOpenPullRequests(settings, deps = {}) {
  const r = repoOf(settings);
  if (!r) return { ok: false, error: "Add the GitHub repo as owner/name in Settings > GitHub fixes." };
  const out = await githubApi(settings, "GET", `/repos/${r.owner}/${r.repo}/pulls?state=open&per_page=20&sort=updated&direction=desc`, undefined, deps);
  if (!out.ok) return out;
  const prs = (Array.isArray(out.json) ? out.json : []).slice(0, 12).map(prSummary);
  for (const pr of prs) {
    pr.tests = null;
    if (!pr.selfDev || !pr.sha) continue;
    const tests = await listTestRunsForSha(settings, pr.sha, deps).catch(() => null);
    pr.tests = tests && tests.ok ? latestTestRunFor(tests.runs, pr.sha) : null;
  }
  return { ok: true, prs };
}

export async function mergePullRequest(settings, number, deps = {}) {
  const r = repoOf(settings);
  if (!r) return { ok: false, error: "Add the GitHub repo as owner/name in Settings > GitHub fixes." };
  const n = Number(number);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, error: "Give the pull request number." };
  const out = await githubApi(settings, "PUT", `/repos/${r.owner}/${r.repo}/pulls/${n}/merge`, { merge_method: "squash" }, deps);
  if (!out.ok) return out;
  if (out.json?.merged !== true) return { ok: false, error: String(out.json?.message || "GitHub did not merge the pull request.") };
  return { ok: true, number: n, sha: String(out.json?.sha || "") };
}

// ---------------------------------------------------------------------------
// Deploy: one atomic version-bump commit on the base branch. The push then
// starts local-setup-release.yml (tests, Setup EXE, ZIPs, GitHub Release and
// the Chrome Web Store upload when the store secrets are set).
// ---------------------------------------------------------------------------

export async function bumpVersionOnMain(settings, version, deps = {}) {
  const r = repoOf(settings);
  if (!r) return { ok: false, error: "Add the GitHub repo as owner/name in Settings > GitHub fixes." };
  const clean = String(version ?? "").trim().replace(/^v/, "");
  if (!parseVersion(clean)) return { ok: false, error: "Version must look like 1.7.0." };
  const base = settings.branch || "main";
  const repoPath = `/repos/${r.owner}/${r.repo}`;
  const refOut = await githubApi(settings, "GET", `${repoPath}/git/ref/heads/${encodeURIComponent(base)}`, undefined, deps);
  if (!refOut.ok) return refOut;
  const headSha = String(refOut.json?.object?.sha || "");
  if (!headSha) return { ok: false, error: `Could not read the head of ${base}.` };
  const commitOut = await githubApi(settings, "GET", `${repoPath}/git/commits/${headSha}`, undefined, deps);
  if (!commitOut.ok) return commitOut;
  const treeSha = String(commitOut.json?.tree?.sha || "");
  if (!treeSha) return { ok: false, error: "Could not read the base tree for the version bump." };
  const treeOut = await githubApi(settings, "GET", `${repoPath}/git/trees/${treeSha}?recursive=1`, undefined, deps);
  if (!treeOut.ok) return treeOut;
  if (treeOut.json?.truncated === true) return { ok: false, error: "The repository tree is too large to bump the version safely." };
  const entries = new Map(
    (Array.isArray(treeOut.json?.tree) ? treeOut.json.tree : []).filter((e) => e && e.type === "blob").map((e) => [String(e.path), e]),
  );
  const texts = {};
  const modes = {};
  for (const path of SELF_DEV_VERSION_FILES) {
    const entry = entries.get(path);
    if (!entry) continue;
    const blobOut = await githubApi(settings, "GET", `${repoPath}/git/blobs/${entry.sha}`, undefined, deps);
    if (!blobOut.ok) return blobOut;
    texts[path] = decodeBase64(blobOut.json?.content || "");
    modes[path] = String(entry.mode || "100644");
  }
  let current = "";
  try { current = String(JSON.parse(texts["manifest.json"] || "{}").version || ""); } catch { current = ""; }
  if (!current) return { ok: false, error: "Could not read the current version from manifest.json." };
  if (!isHigherVersion(current, clean)) return { ok: false, error: `The new version ${clean} must be higher than the current ${current}.` };
  let bumped;
  try { bumped = bumpVersionTexts(texts, clean); } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  const treeEntries = [];
  for (const path of Object.keys(bumped)) {
    const blob = await githubApi(settings, "POST", `${repoPath}/git/blobs`, { content: encodeBase64(bumped[path]), encoding: "base64" }, deps);
    if (!blob.ok) return blob;
    const sha = String(blob.json?.sha || "");
    if (!sha) return { ok: false, error: `GitHub did not return a blob for ${path}.` };
    treeEntries.push({ path, mode: modes[path] || "100644", type: "blob", sha });
  }
  const tree = await githubApi(settings, "POST", `${repoPath}/git/trees`, { base_tree: treeSha, tree: treeEntries }, deps);
  if (!tree.ok) return tree;
  const newTree = String(tree.json?.sha || "");
  if (!newTree) return { ok: false, error: "GitHub did not return a new tree for the version bump." };
  const commit = await githubApi(settings, "POST", `${repoPath}/git/commits`, {
    message: `Release v${clean}: self-developed changes`,
    tree: newTree,
    parents: [headSha],
  }, deps);
  if (!commit.ok) return commit;
  const newCommit = String(commit.json?.sha || "");
  if (!newCommit) return { ok: false, error: "GitHub did not return a commit for the version bump." };
  const refUpdate = await githubApi(settings, "PATCH", `${repoPath}/git/refs/heads/${encodeURIComponent(base)}`, { sha: newCommit, force: false }, deps);
  if (!refUpdate.ok) return refUpdate;
  return { ok: true, version: clean, previous: current, commit: newCommit, files: Object.keys(bumped) };
}

export async function deployPullRequest(config, args = {}, deps = {}) {
  const dev = normalizeDeveloperSettings(config?.developer);
  const settings = settingsOf(config);
  if (!dev.enabled) return { ok: false, error: "Developer mode is off. Switch it on in Settings > Extras > Developer mode." };
  if (!settings) return { ok: false, error: "Connect GitHub first: Settings > GitHub fixes needs a token and a repo (owner/name)." };
  if (!canSelfDeploy(config)) return { ok: false, error: "Self-deploy is off. Switch on Allow self-deploy in Settings > Extras > Developer mode first." };
  const r = repoOf(settings);
  const n = Number(args.number);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, error: "Give the pull request number." };
  const version = String(args.version ?? "").trim().replace(/^v/, "");
  if (!parseVersion(version)) return { ok: false, error: "Enter the next version, for example 1.7.0." };
  const base = settings.branch || "main";
  const prOut = await githubApi(settings, "GET", `/repos/${r.owner}/${r.repo}/pulls/${n}`, undefined, deps);
  if (!prOut.ok) return prOut;
  const pr = prSummary(prOut.json);
  if (pr.state !== "open") return { ok: false, error: "That pull request is not open." };
  if (pr.draft) return { ok: false, error: "That pull request is still a draft. Mark it ready first." };
  if (!pr.selfDev) return { ok: false, error: "Only pull requests from Trust5 self-dev branches (trust5/agent-* or trust5/local-*) can be deployed here." };
  if (pr.base && pr.base !== base) return { ok: false, error: `That pull request targets ${pr.base}, not ${base}.` };
  const testsOut = await listTestRunsForSha(settings, pr.sha, deps);
  if (!testsOut.ok) return testsOut;
  const test = latestTestRunFor(testsOut.runs, pr.sha);
  if (!test) {
    return { ok: false, error: "No bug-test run was found for this pull request yet. Press Run tests on it, wait for it to pass, then press Deploy again." };
  }
  if (test.status !== "completed") {
    return { ok: false, error: `The bug tests for this pull request are ${test.status || "still running"}. Wait for them to finish, then press Deploy again.`, run: test };
  }
  if (test.conclusion !== "success") {
    return { ok: false, error: `The latest bug tests for this pull request did not pass (${test.conclusion || "failed"}). Fix the code and run the tests again.`, run: test };
  }
  const merged = await mergePullRequest(settings, n, deps);
  if (!merged.ok) return merged;
  const bump = await bumpVersionOnMain(settings, version, deps);
  if (!bump.ok) {
    return {
      ok: false,
      merged: true,
      error: `Pull request #${n} was merged, but the version bump failed: ${bump.error || "unknown error"}. Bump the version by hand and run the release workflow.`,
    };
  }
  return {
    ok: true,
    merged: true,
    number: n,
    version: bump.version,
    previousVersion: bump.previous,
    commit: bump.commit,
    repo: `${r.owner}/${r.repo}`,
    actionsUrl: `https://github.com/${r.owner}/${r.repo}/actions/workflows/${SELF_DEV_RELEASE_WORKFLOW}`,
  };
}

// ---------------------------------------------------------------------------
// Local self-coding with the active model: pick files, read them, ask for
// exact search/replace edits, then open a PR from a trust5/local-* branch.
// No repository secrets are needed; the user's GitHub token does the writes.
// ---------------------------------------------------------------------------

const PICK_SYSTEM =
  "You pick source files for a coding task in the Trust5 Chrome extension repository. " +
  "Reply with exactly one JSON object and nothing else: {\"files\":[\"src/path/file.js\"]}. " +
  "Pick 1 to 4 files from the list that most likely contain the code to change. " +
  "Do not pick docs, tests or release notes unless the task is about them.";

const CODE_SYSTEM = [
  "You are the Trust5 self-coding agent. Implement the requested change in the Trust5 Chrome extension.",
  "Reply with exactly one JSON object and nothing else:",
  "{\"title\":\"short PR title\",\"summary\":\"what changed and why\",\"edits\":[{\"path\":\"src/...\",\"find\":\"exact existing text\",\"replace\":\"new text\"}]}",
  "Rules:",
  "- Use 1 to 8 edits across 1 to 3 files from the files you were given. Use the exact file paths.",
  "- Each find must copy an exact, unique block of the current code (include enough lines to be unique).",
  "- Both find and replace use the plain file text. Keep the existing indentation and line endings.",
  "- Keep the change small. Do not refactor unrelated code. Never weaken or delete tests.",
  "- Do not change manifest.json, package files, workflows, the GitHub builder, security modules, secrets or keys.",
  "- Do not claim tests were run. No markdown fences or commentary outside the JSON.",
].join("\n");

async function askChat(chat, provider, { system, user, maxTokens = 4096 }) {
  const out = await chat(provider, { model: provider.model, system, messages: [{ role: "user", content: user }], maxTokens });
  const text = typeof out === "string" ? out : String(out?.content ?? "");
  if (!text.trim()) throw new Error("The model returned no text.");
  return text;
}

export async function openSelfCodePullRequest(settings, { base, title, summary, files }, deps = {}) {
  const r = repoOf(settings);
  if (!r) return { ok: false, error: "Add the GitHub repo as owner/name in Settings > GitHub fixes." };
  const repoPath = `/repos/${r.owner}/${r.repo}`;
  const cleanTitle = String(title || "Trust5 self-code change").replace(/[\r\n]/g, " ").trim().slice(0, 120) || "Trust5 self-code change";
  const list = Array.isArray(files) ? files.filter((f) => f && isAllowedSelfCodePath(f.path) && typeof f.content === "string") : [];
  if (!list.length) return { ok: false, error: "There are no allowed file changes to commit." };
  const branch = `trust5/local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const refOut = await githubApi(settings, "GET", `${repoPath}/git/ref/heads/${encodeURIComponent(base)}`, undefined, deps);
  if (!refOut.ok) return refOut;
  const baseSha = String(refOut.json?.object?.sha || "");
  if (!baseSha) return { ok: false, error: `Could not find the head of ${base}.` };
  const made = await githubApi(settings, "POST", `${repoPath}/git/refs`, { ref: `refs/heads/${branch}`, sha: baseSha }, deps);
  if (!made.ok) return made;
  let committed = 0;
  for (const file of list) {
    const cur = await githubApi(settings, "GET", contentPath(r.owner, r.repo, file.path) + `?ref=${encodeURIComponent(branch)}`, undefined, deps);
    let sha = "";
    if (cur.ok && cur.json && !Array.isArray(cur.json) && cur.json.type === "file") {
      if (decodeBase64(cur.json.content || "") === file.content) continue;
      sha = String(cur.json.sha || "");
    } else if (!cur.ok && cur.status !== 404) {
      return cur;
    }
    const put = await githubApi(settings, "PUT", contentPath(r.owner, r.repo, file.path), {
      message: `Trust5 self-code: ${cleanTitle} (${file.path})`,
      content: encodeBase64(file.content),
      branch,
      ...(sha ? { sha } : {}),
    }, deps);
    if (!put.ok) return put;
    committed++;
  }
  if (!committed) return { ok: false, error: "The code did not differ from the base branch, so no pull request was opened." };
  const body = [
    String(summary || "Self-coded change.").slice(0, 4000),
    "",
    "---",
    "Made by Trust5 Developer mode with the active model. Review the diff, wait for the bug tests, then merge and release from the Developer page.",
  ].join("\n");
  const pr = await githubApi(settings, "POST", `${repoPath}/pulls`, {
    title: `Trust5 self-code: ${cleanTitle}`.slice(0, 200),
    head: branch,
    base,
    body: body.slice(0, 6000),
  }, deps);
  if (!pr.ok) return { ok: false, error: `The branch ${branch} has the code, but the pull request failed: ${pr.error || "GitHub error"}`, branch };
  return {
    ok: true,
    branch,
    number: Number(pr.json?.number) || 0,
    url: String(pr.json?.html_url || ""),
    files: list.map((f) => f.path),
    title: cleanTitle,
    summary: String(summary || ""),
  };
}

export async function selfCodeWithActiveModel(config, provider, { task, files } = {}, deps = {}) {
  const dev = normalizeDeveloperSettings(config?.developer);
  const settings = settingsOf(config);
  if (!dev.enabled) return { ok: false, error: "Developer mode is off. Switch it on in Settings > Extras > Developer mode." };
  if (!settings) return { ok: false, error: "Connect GitHub first: Settings > GitHub fixes needs a token and a repo (owner/name)." };
  if (!provider || !provider.model) return { ok: false, error: "No active AI model is set up. Add a provider and model in Settings first." };
  const text = String(task || "").trim();
  if (text.length < 8) return { ok: false, error: "Describe the bug or change in a sentence or two." };
  if (text.length > 2000) return { ok: false, error: "Keep the task under 2000 characters." };
  const base = String(settings.branch || "main");
  const progress = typeof deps.onProgress === "function" ? deps.onProgress : () => {};
  const chat = deps.chat || (async (p, opts) => await callModel(p, opts));
  const tree = await listRepoTextPaths(settings, base, deps);
  if (!tree.ok) return tree;
  const hints = parseFileHints(files, tree.paths);
  if (!hints.ok) return hints;
  let picked = hints.files.slice(0, SELF_DEV_PICK_FILES);
  if (!picked.length) {
    progress("Asking the model which files to read…");
    let pickRaw = null;
    try {
      pickRaw = extractJsonObject(await askChat(chat, provider, {
        system: PICK_SYSTEM,
        user: `Task:\n${text}\n\nAllowed repository files on ${base}:\n${tree.paths.join("\n")}`,
        maxTokens: 1024,
      }));
    } catch (e) {
      return { ok: false, error: "The model call failed: " + String(e?.message || e).slice(0, 240) };
    }
    const pick = validateFilePick(pickRaw, tree.paths);
    if (!pick.ok) return pick;
    picked = pick.files;
  }
  progress("Reading the files from GitHub…");
  const originals = {};
  for (const path of picked) {
    const file = await readRepoText(settings, path, base, deps);
    if (!file.ok) return { ok: false, error: `Could not read ${path}: ${file.error || "GitHub error"}` };
    originals[path] = file.text;
  }
  const context = picked.map((path) => buildFileContext(path, originals[path], text)).join("\n\n");
  progress("Asking the model for code edits…");
  let codeRaw = null;
  try {
    codeRaw = extractJsonObject(await askChat(chat, provider, {
      system: CODE_SYSTEM,
      user: `Task:\n${text}\n\nFiles you may edit (use the exact path):\n${picked.join("\n")}\n\nCurrent code:\n${context}\n\nReturn the JSON object with title, summary and edits.`,
      maxTokens: 4096,
    }));
  } catch (e) {
    return { ok: false, error: "The model call failed: " + String(e?.message || e).slice(0, 240) };
  }
  if (!codeRaw) return { ok: false, error: "The model reply was not the JSON object with edits. Try again, or write a smaller task." };
  const applied = applySelfCodeEdits(originals, codeRaw.edits);
  if (!applied.ok) return applied;
  const meta = validateSelfCodeTitle(codeRaw);
  progress("Creating a branch, committing the files and opening a pull request…");
  return await openSelfCodePullRequest(settings, { base, title: meta.title, summary: meta.summary, files: applied.files }, deps);
}
