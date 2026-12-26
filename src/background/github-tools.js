// GitHub tools over the GitHub REST API: read files, search code, commit a
// file change on a branch and open a pull request. Every call returns
// { ok, text, ... } for the model, or { ok:false, error }.
// The token is only ever placed in the Authorization header.

import {
  GITHUB_FILE_MAX,
  GITHUB_SEARCH_MAX,
  GITHUB_TIMEOUT_MS,
  buildGithubRequest,
  decodeBase64,
  encodeBase64,
  githubConfigured,
  normalizeGithubSettings,
  parseRepo,
} from "../common/github.js";

function githubError(status, json, text) {
  const detail = String(json?.message || json?.errors?.[0]?.message || text || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (status === 401) return "GitHub rejected the token. Check the GitHub token in Settings (it may be expired or revoked).";
  if (status === 403) {
    if (/rate limit/i.test(detail)) return "GitHub rate limit reached. Try again later.";
    return `GitHub refused the request (403): ${detail || "forbidden"}. Check that the token has access to this repo.`;
  }
  if (status === 404) {
    return `GitHub says not found (404): ${detail || "not found"}. Check the repo name, the branch and the file path, and that the token has access.`;
  }
  if (status === 422) return `GitHub could not do that (422): ${detail || "invalid request"}.`;
  return `GitHub error ${status}: ${detail || "request failed"}`;
}

export async function gh(settings, method, path, body, { timeoutMs = GITHUB_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const req = buildGithubRequest(settings, method, path, body);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  let text = "";
  let json = null;
  try {
    res = await fetchImpl(req.url, { method: req.method, headers: req.headers, body: req.body, signal: ctrl.signal });
    text = await res.text();
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
  } catch (e) {
    clearTimeout(timer);
    if (e && e.name === "AbortError") return { ok: false, error: "GitHub did not answer in time. Try again." };
    return { ok: false, error: `Could not reach GitHub: ${String(e?.message || e).slice(0, 200)}` };
  }
  clearTimeout(timer);
  if (!res.ok) return { ok: false, status: res.status, error: githubError(res.status, json, text) };
  return { ok: true, json: json ?? {} };
}

// "/repos/{owner}/{repo}/contents/{path}" with each path part encoded and
// dot segments dropped, so a path from the model cannot walk out of the repo.
export function contentPath(owner, repo, path) {
  const clean = String(path || "")
    .replace(/\\/g, "/")
    .split("/")
    .map((p) => p.trim())
    .filter((p) => p && p !== "." && p !== "..")
    .map(encodeURIComponent)
    .join("/");
  return `/repos/${owner}/${repo}/contents${clean ? "/" + clean : ""}`;
}

function repoTarget(s, args) {
  const p = parseRepo(args?.repo || s.repo);
  if (!p) return { error: "No GitHub repo set. Add owner/repo in Settings > GitHub fixes, or pass repo as \"owner/name\"." };
  return { owner: p.owner, repo: p.repo };
}

export async function readGithubFile(settings, target, args = {}) {
  const { owner, repo } = target;
  const path = String(args.path || "").trim().slice(0, 400);
  // No ref means the base branch from Settings, the same branch that fixes
  // start from and pull requests go into.
  const ref = String(args.ref || settings.branch || "").trim().slice(0, 100);
  const qs = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const out = await gh(settings, "GET", contentPath(owner, repo, path) + qs);
  if (!out.ok) return out;
  const j = out.json;
  if (Array.isArray(j)) {
    const entries = j
      .slice(0, 300)
      .map((e) => `${e.type === "dir" ? "dir " : "file"} ${e.path}${e.size ? ` (${e.size} bytes)` : ""}`);
    return {
      ok: true,
      text: `Folder ${path || "/"} in ${owner}/${repo}${ref ? " at " + ref : ""}:\n${entries.join("\n") || "(empty folder)"}`,
    };
  }
  if (!j || typeof j !== "object") return { ok: false, error: "GitHub returned an unexpected reply." };
  if (j.type && j.type !== "file") return { ok: false, error: `${path || "That path"} is a ${j.type}, not a file.` };
  if (j.encoding === "none" || (!j.content && j.size > 0)) {
    return { ok: false, error: `${path} is too large to read through this tool (${j.size || "?"} bytes).` };
  }
  const content = decodeBase64(j.content || "");
  const clipped =
    content.length > GITHUB_FILE_MAX
      ? content.slice(0, GITHUB_FILE_MAX) + `\n\n[cut: showing ${GITHUB_FILE_MAX} of ${content.length} characters]`
      : content;
  return {
    ok: true,
    path: j.path || path,
    sha: j.sha || "",
    size: content.length,
    text: `File ${j.path || path} in ${owner}/${repo}${ref ? " at " + ref : ""} (sha ${j.sha || "?"}):\n\n${clipped}`,
  };
}

export async function writeGithubFile(settings, target, args = {}) {
  const { owner, repo } = target;
  const baseBranch = settings.branch || "main";
  const branch = String(args.branch || baseBranch).trim().slice(0, 100) || baseBranch;
  const path = String(args.path || "").trim().slice(0, 400);
  if (!path) return { ok: false, error: "Give the file path to write." };
  if (args.content === undefined || args.content === null) return { ok: false, error: "Give the new file content." };
  const content = String(args.content);
  const message = String(args.message || `Update ${path}`).trim().slice(0, 200) || `Update ${path}`;

  // A branch other than the base branch is created from the base branch head
  // when it does not exist yet, so fixes never land on the base branch.
  if (branch !== baseBranch) {
    const refOut = await gh(settings, "GET", `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
    if (!refOut.ok && refOut.status !== 404) return refOut;
    if (!refOut.ok) {
      const base = await gh(settings, "GET", `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`);
      if (!base.ok) return base;
      const baseSha = base.json?.object?.sha;
      if (!baseSha) return { ok: false, error: `Could not find the ${baseBranch} branch to start ${branch} from.` };
      const made = await gh(settings, "POST", `/repos/${owner}/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: baseSha });
      if (!made.ok && made.status !== 422) return made;
    }
  }

  let sha = String(args.sha || "").trim();
  if (!sha) {
    const cur = await gh(settings, "GET", contentPath(owner, repo, path) + `?ref=${encodeURIComponent(branch)}`);
    if (cur.ok && cur.json && !Array.isArray(cur.json) && cur.json.type === "file") sha = cur.json.sha || "";
  }

  const put = await gh(settings, "PUT", contentPath(owner, repo, path), {
    message,
    content: encodeBase64(content),
    branch,
    ...(sha ? { sha } : {}),
  });
  if (!put.ok) return put;
  const commit = put.json?.commit?.sha || "";
  const htmlUrl = put.json?.content?.html_url || "";
  return {
    ok: true,
    commit,
    branch,
    path,
    sha: put.json?.content?.sha || "",
    url: htmlUrl,
    text: `Committed ${path} to branch ${branch} in ${owner}/${repo} (commit ${commit || "?"}).${htmlUrl ? ` ${htmlUrl}` : ""}`,
  };
}

export async function createGithubPr(settings, target, args = {}) {
  const { owner, repo } = target;
  const head = String(args.head || "").trim().slice(0, 100);
  const base = String(args.base || settings.branch || "main").trim().slice(0, 100) || "main";
  const title = String(args.title || "").trim().slice(0, 200);
  if (!head) return { ok: false, error: "Give the head branch with your changes." };
  if (!title) return { ok: false, error: "Give the pull request a title." };
  if (head === base) return { ok: false, error: "The head branch must be a new branch, different from the base branch." };
  const out = await gh(settings, "POST", `/repos/${owner}/${repo}/pulls`, {
    title,
    head,
    base,
    body: String(args.body || "").slice(0, 4000),
  });
  if (!out.ok) return out;
  const num = out.json?.number;
  const url = out.json?.html_url || "";
  return {
    ok: true,
    number: num,
    url,
    text: `Opened pull request #${num} in ${owner}/${repo} from ${head} into ${base}: ${url}`,
  };
}

export async function searchGithubCode(settings, target, args = {}) {
  const { owner, repo } = target;
  const query = String(args.query || "").trim().slice(0, 200);
  if (!query) return { ok: false, error: "Give words to search the code for." };
  const qs = new URLSearchParams({ q: `${query} repo:${owner}/${repo}`, per_page: String(GITHUB_SEARCH_MAX) });
  const out = await gh(settings, "GET", `/search/code?${qs.toString()}`);
  if (!out.ok) return out;
  const items = Array.isArray(out.json?.items) ? out.json.items : [];
  if (!items.length) return { ok: true, items: [], text: `No code matches for "${query}" in ${owner}/${repo}.` };
  const lines = items.map((it, i) => `${i + 1}. ${it.path}${it.html_url ? ` — ${it.html_url}` : ""}`);
  return {
    ok: true,
    items: items.map((it) => ({ path: it.path, name: it.name, url: it.html_url || "" })),
    text: `Code matches for "${query}" in ${owner}/${repo}:\n${lines.join("\n")}`,
  };
}

export async function createGithubIssue(settings, target, args = {}) {
  const { owner, repo } = target;
  const title = String(args.title || "").trim().slice(0, 200);
  if (!title) return { ok: false, error: "Give the issue a title." };
  const labels = (Array.isArray(args.labels) ? args.labels : String(args.labels || "").split(","))
    .map((s) => String(s || "").trim())
    .filter(Boolean)
    .slice(0, 10);
  const out = await gh(settings, "POST", `/repos/${owner}/${repo}/issues`, {
    title,
    body: String(args.body || "").slice(0, 8000),
    ...(labels.length ? { labels } : {}),
  });
  if (!out.ok) return out;
  const num = out.json?.number;
  const url = out.json?.html_url || "";
  return { ok: true, number: num, url, text: `Opened issue #${num} in ${owner}/${repo}: ${url}` };
}

export async function listGithubIssues(settings, target, args = {}) {
  const { owner, repo } = target;
  const state = ["open", "closed", "all"].includes(args.state) ? args.state : "open";
  const limit = Math.min(20, Math.max(1, Number.parseInt(args.limit, 10) || 10));
  // Pull requests share this endpoint, so ask for extra rows and drop them.
  const perPage = Math.min(100, limit * 3);
  const qs = new URLSearchParams({ state, per_page: String(perPage), sort: "updated", direction: "desc" });
  const out = await gh(settings, "GET", `/repos/${owner}/${repo}/issues?${qs.toString()}`);
  if (!out.ok) return out;
  const items = (Array.isArray(out.json) ? out.json : []).filter((it) => it && !it.pull_request).slice(0, limit);
  if (!items.length) return { ok: true, issues: [], text: `No ${state === "all" ? "" : state + " "}issues found in ${owner}/${repo}.` };
  const issues = items.map((it) => ({
    number: it.number,
    title: String(it.title || "").slice(0, 200),
    state: String(it.state || ""),
    labels: (Array.isArray(it.labels) ? it.labels : []).map((l) => String(l?.name || l || "")).filter(Boolean).slice(0, 10),
    url: String(it.html_url || ""),
  }));
  const lines = issues.map((it, i) => `${i + 1}. #${it.number} ${it.title} [${it.state}${it.labels.length ? `, ${it.labels.join(", ")}` : ""}] — ${it.url}`);
  return { ok: true, issues, text: `Issues in ${owner}/${repo} (${state}):\n${lines.join("\n")}` };
}

export async function githubCiStatus(settings, target, args = {}) {
  const { owner, repo } = target;
  const branch = String(args.branch || settings.branch || "main").trim().slice(0, 100) || "main";
  const qs = new URLSearchParams({ branch, per_page: "5" });
  const out = await gh(settings, "GET", `/repos/${owner}/${repo}/actions/runs?${qs.toString()}`);
  if (!out.ok) return out;
  const raw = Array.isArray(out.json?.workflow_runs) ? out.json.workflow_runs : [];
  const runs = raw.slice(0, 5).map((r) => ({
    name: String(r.name || r.display_title || "Workflow").slice(0, 120),
    status: String(r.status || ""),
    conclusion: String(r.conclusion || ""),
    branch: String(r.head_branch || ""),
    url: String(r.html_url || ""),
    at: String(r.created_at || ""),
  }));
  if (!runs.length) return { ok: true, runs: [], text: `No GitHub Actions runs found for branch ${branch} in ${owner}/${repo}.` };
  const lines = runs.map((r, i) => `${i + 1}. ${r.name}: ${r.status}${r.conclusion ? ` (${r.conclusion})` : ""}${r.at ? ` | ${r.at}` : ""}${r.url ? ` — ${r.url}` : ""}`);
  return { ok: true, branch, runs, text: `GitHub Actions runs for ${branch} in ${owner}/${repo}:\n${lines.join("\n")}` };
}

export async function commentGithub(settings, target, args = {}) {
  const { owner, repo } = target;
  const num = typeof args.number === "number" ? args.number : Number(String(args.number ?? "").trim());
  if (!Number.isInteger(num) || num <= 0 || num > 1_000_000_000) return { ok: false, error: "Give the pull request or issue number." };
  const body = String(args.body || "").trim().slice(0, 8000);
  if (!body) return { ok: false, error: "Give the comment text." };
  const out = await gh(settings, "POST", `/repos/${owner}/${repo}/issues/${num}/comments`, { body });
  if (!out.ok) return out;
  const url = out.json?.html_url || "";
  return { ok: true, id: out.json?.id, url, text: `Commented on #${num} in ${owner}/${repo}${url ? `: ${url}` : "."}` };
}

export async function executeGithubTool(name, args = {}, settings) {
  if (!githubConfigured(settings)) {
    return { ok: false, error: "GitHub tools are not set up. Switch them on and add a GitHub token and repo (owner/name) in Settings." };
  }
  const s = normalizeGithubSettings(settings);
  const target = repoTarget(s, args);
  if (target.error) return { ok: false, error: target.error };
  const a = args && typeof args === "object" ? args : {};
  switch (name) {
    case "github_read_file":
      return await readGithubFile(s, target, a);
    case "github_search_code":
      return await searchGithubCode(s, target, a);
    case "github_write_file":
      return await writeGithubFile(s, target, a);
    case "github_create_pr":
      return await createGithubPr(s, target, a);
    case "github_create_issue":
      return await createGithubIssue(s, target, a);
    case "github_list_issues":
      return await listGithubIssues(s, target, a);
    case "github_ci_status":
      return await githubCiStatus(s, target, a);
    case "github_comment":
      return await commentGithub(s, target, a);
    default:
      return { ok: false, error: `Unknown GitHub tool: ${name}` };
  }
}
