// Developer mode: pure helpers for self-development (bug tests, self-coding,
// review and deploy). No chrome.* APIs and no DOM, so Settings, the Developer
// page, the background worker, the GitHub builder and node --test share one
// definition.
//
// Safety: the allowlist below is the single source of truth for which files
// the self-coding agent may change. Workflows, manifests, package files, the
// builder itself, security modules and secret files are always refused.

import { encodeBase64, decodeBase64, githubConfigured, normalizeGithubSettings, parseRepo } from "./github.js";

export const DEVELOPER_DEFAULTS = Object.freeze({ enabled: false, selfDeploy: false });

export const SELF_DEV_TESTS_WORKFLOW = "self-dev-tests.yml";
export const SELF_DEV_TESTS_NAME = "Trust5 self-dev tests";
export const SELF_DEV_BUILDER_WORKFLOW = "trust5-builder.yml";
export const SELF_DEV_RELEASE_WORKFLOW = "local-setup-release.yml";
export const SELF_DEV_BRANCH_PREFIXES = ["trust5/agent-", "trust5/local-"];
export const SELF_DEV_VERSION_FILES = [
  "manifest.json",
  "apps/extension/manifest.json",
  "package.json",
  "package-lock.json",
  "versions.lock.json",
];

export const MAX_DIFF_CHARS = 100_000;
export const MAX_CHANGED_FILES = 20;

export const SELF_DEV_PICK_FILES = 4;
export const SELF_DEV_CONTEXT_CHARS = 24_000;
export const SELF_DEV_MAX_EDITS = 8;
export const SELF_DEV_MAX_EDIT_FILES = 3;
export const SELF_DEV_MAX_FILE_CHARS = 400_000;

const ALLOWED_PREFIXES = [
  "src/",
  "tests/",
  "tools/trust5-companion/src/",
  "docs/",
];
const ALLOWED_EXACT = new Set(["README.md", "START-HERE.txt"]);
const DENIED_PREFIXES = [
  ".github/",
  "tools/github-builder/",
  "src/services/security/",
  "extensions/chrome/src/background/agent/policy/",
  "extensions/chrome/src/services/security/",
];
const DENIED_EXACT = new Set([
  "src/background/safety.js",
  "src/background/permissions.js",
  "src/common/backup-crypto.js",
  "src/common/secret-redaction.js",
  "src/common/builtin-key.json",
]);
const PACKAGE_FILES = /^(?:manifest\.json|package\.json|package-lock\.json|versions\.lock\.json)$/;

export function normalizeDeveloperSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const enabled = r.enabled === true;
  return { enabled, selfDeploy: enabled && r.selfDeploy === true };
}

/** Developer mode is on and GitHub fixes has a token and a repo. */
export function developerConfigured(config) {
  const dev = normalizeDeveloperSettings(config?.developer);
  const gh = normalizeGithubSettings(config?.github);
  return dev.enabled && githubConfigured(gh);
}

/** Self-deploy also needs the explicit allow switch. */
export function canSelfDeploy(config) {
  return developerConfigured(config) && normalizeDeveloperSettings(config?.developer).selfDeploy === true;
}

/** May the self-coding agent change this repo path? */
export function isAllowedSelfCodePath(path) {
  const normalized = String(path || "").replaceAll("\\", "/").replace(/^\.\//, "");
  if (!normalized || normalized.startsWith("/") || normalized.includes("\0")) return false;
  const parts = normalized.split("/");
  if (parts.some((p) => p === ".." || p === "." || p === "")) return false;
  if (normalized.includes("builtin-key") || /(^|\/)\.env(?:\.|$)/.test(normalized)) return false;
  const base = parts[parts.length - 1];
  if (PACKAGE_FILES.test(base)) return false;
  if (DENIED_EXACT.has(normalized)) return false;
  if (DENIED_PREFIXES.some((p) => normalized.startsWith(p))) return false;
  if (ALLOWED_EXACT.has(normalized)) return true;
  return ALLOWED_PREFIXES.some((p) => normalized.startsWith(p));
}

// ---------------------------------------------------------------------------
// Unified-diff checks for the GitHub Actions builder (tools/github-builder).
// ---------------------------------------------------------------------------

export function changedPaths(patch) {
  const paths = [];
  for (const line of String(patch || "").split(/\r?\n/)) {
    const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (match) {
      if (match[1] !== match[2]) throw new Error("Renames are not accepted by the Trust5 builder.");
      paths.push(match[2]);
    }
    const newFile = /^\+\+\+ b\/(.+)$/.exec(line);
    if (newFile && newFile[1] !== "/dev/null") paths.push(newFile[1]);
  }
  return [...new Set(paths)];
}

export function validatePatch(patch) {
  if (typeof patch !== "string" || !patch.trim() || patch.length > MAX_DIFF_CHARS) {
    throw new Error("Model patch is missing or exceeds the 100 KB limit.");
  }
  const paths = changedPaths(patch);
  if (!paths.length || paths.length > MAX_CHANGED_FILES) throw new Error(`Patch must change 1-${MAX_CHANGED_FILES} files.`);
  const denied = paths.filter((path) => !isAllowedSelfCodePath(path));
  if (denied.length) throw new Error("Patch contains restricted paths: " + denied.join(", "));
  return paths;
}

// ---------------------------------------------------------------------------
// Versions for self-deploy.
// ---------------------------------------------------------------------------

export function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(text ?? "").trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function suggestNextVersion(current, level = "minor") {
  const v = parseVersion(current);
  if (!v) return "";
  if (level === "major") return `${v.major + 1}.0.0`;
  if (level === "patch") return `${v.major}.${v.minor}.${v.patch + 1}`;
  return `${v.major}.${v.minor + 1}.0`;
}

export function isHigherVersion(current, next) {
  const a = parseVersion(current);
  const b = parseVersion(next);
  if (!a || !b) return false;
  if (b.major !== a.major) return b.major > a.major;
  if (b.minor !== a.minor) return b.minor > a.minor;
  return b.patch > a.patch;
}

function bumpJson(text, change, label) {
  let value;
  try {
    value = JSON.parse(String(text ?? ""));
  } catch {
    throw new Error(`${label} is not valid JSON, so the version was not changed.`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} is not a JSON object, so the version was not changed.`);
  }
  change(value);
  return JSON.stringify(value, null, 2) + "\n";
}

/**
 * New text for every version file. `texts` maps path -> current text; pass
 * only the files that exist in the repository. Returns path -> new text.
 */
export function bumpVersionTexts(texts, version) {
  if (!parseVersion(version)) throw new Error("Version must look like 1.7.0.");
  const v = String(version).replace(/^v/, "");
  const src = texts && typeof texts === "object" ? texts : {};
  const out = {};
  if (typeof src["manifest.json"] === "string") {
    out["manifest.json"] = bumpJson(src["manifest.json"], (j) => { j.version = v; }, "manifest.json");
  }
  if (typeof src["apps/extension/manifest.json"] === "string") {
    out["apps/extension/manifest.json"] = bumpJson(src["apps/extension/manifest.json"], (j) => { j.version = v; }, "apps/extension/manifest.json");
  }
  if (typeof src["package.json"] === "string") {
    out["package.json"] = bumpJson(src["package.json"], (j) => { j.version = v; }, "package.json");
  }
  if (typeof src["package-lock.json"] === "string") {
    out["package-lock.json"] = bumpJson(src["package-lock.json"], (j) => {
      j.version = v;
      if (j.packages && typeof j.packages === "object" && j.packages[""] && typeof j.packages[""] === "object") {
        j.packages[""].version = v;
      }
    }, "package-lock.json");
  }
  if (typeof src["versions.lock.json"] === "string") {
    out["versions.lock.json"] = bumpJson(src["versions.lock.json"], (j) => { j.extensionVersion = v; }, "versions.lock.json");
  }
  if (!Object.keys(out).length) throw new Error("No version files were found in the repository.");
  return out;
}

// ---------------------------------------------------------------------------
// GitHub API payloads and review views.
// ---------------------------------------------------------------------------

/** GitHub Actions inputs must be strings. */
export function workflowInputs(inputs) {
  const out = {};
  for (const [key, value] of Object.entries(inputs && typeof inputs === "object" ? inputs : {})) {
    if (value === undefined || value === null || value === "") continue;
    out[key] = String(value);
  }
  return out;
}

export function prIsSelfDevPr(pr) {
  const ref = String(pr?.head?.ref || "");
  return SELF_DEV_BRANCH_PREFIXES.some((prefix) => ref.startsWith(prefix));
}

export function prSummary(pr) {
  const head = pr?.head && typeof pr.head === "object" ? pr.head : {};
  const base = pr?.base && typeof pr.base === "object" ? pr.base : {};
  return {
    number: Number(pr?.number) || 0,
    title: String(pr?.title || "").slice(0, 200),
    url: String(pr?.html_url || ""),
    branch: String(head.ref || ""),
    base: String(base.ref || ""),
    sha: String(head.sha || ""),
    state: String(pr?.state || ""),
    draft: pr?.draft === true,
    mergeableState: String(pr?.mergeable_state || ""),
    selfDev: prIsSelfDevPr(pr),
    updatedAt: String(pr?.updated_at || ""),
  };
}

export function workflowRunSummary(run) {
  return {
    id: Number(run?.id) || 0,
    name: String(run?.name || ""),
    workflow: String(run?.path || ""),
    status: String(run?.status || ""),
    conclusion: String(run?.conclusion || ""),
    branch: String(run?.head_branch || ""),
    sha: String(run?.head_sha || ""),
    event: String(run?.event || ""),
    url: String(run?.html_url || ""),
    createdAt: String(run?.created_at || ""),
    updatedAt: String(run?.updated_at || ""),
  };
}

/** Latest self-dev test run for one commit, or null. */
export function latestTestRunFor(runs, sha) {
  const wanted = String(sha || "");
  if (!wanted) return null;
  const matches = (Array.isArray(runs) ? runs : [])
    .filter((r) => r && r.sha === wanted && (r.name === SELF_DEV_TESTS_NAME || r.workflow.endsWith("/" + SELF_DEV_TESTS_WORKFLOW) || r.workflow === SELF_DEV_TESTS_WORKFLOW))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return matches[0] || null;
}

// ---------------------------------------------------------------------------
// Local self-coding: file picks, edits and context windows.
// ---------------------------------------------------------------------------

/** First balanced JSON object in a model reply. Returns null when absent. */
export function extractJsonObject(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const start = s.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;
  try {
    const value = JSON.parse(s.slice(start, end + 1));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Keep only allowed, existing repo paths from the model's file pick. */
export function validateFilePick(raw, allowedPaths, max = SELF_DEV_PICK_FILES) {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const list = Array.isArray(value.files) ? value.files : [];
  const allowed = new Set(Array.isArray(allowedPaths) ? allowedPaths : []);
  const picked = [];
  for (const item of list) {
    const path = String(item || "").replaceAll("\\", "/").replace(/^\.\//, "").trim();
    if (!path || !allowed.has(path) || !isAllowedSelfCodePath(path) || picked.includes(path)) continue;
    picked.push(path);
    if (picked.length >= max) break;
  }
  if (!picked.length) {
    return { ok: false, error: "The model did not pick any files it is allowed to change. Add the file paths in the optional box and try again." };
  }
  return { ok: true, files: picked };
}

/** User-typed file hints: "src/a.js, src/b.js" or new lines. */
export function parseFileHints(text, allowedPaths) {
  const raw = String(text ?? "").trim();
  if (!raw) return { ok: true, files: [] };
  const allowed = new Set(Array.isArray(allowedPaths) ? allowedPaths : []);
  const files = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const path = String(part || "").replaceAll("\\", "/").replace(/^\.\//, "").trim();
    if (!path) continue;
    if (!isAllowedSelfCodePath(path)) {
      return { ok: false, error: `The file "${path.slice(0, 80)}" is outside the files self-coding may change (src/, tests/, docs/, tools/trust5-companion/src/).` };
    }
    if (!allowed.has(path)) {
      return { ok: false, error: `The file "${path.slice(0, 80)}" was not found in the repository on this branch.` };
    }
    if (!files.includes(path)) files.push(path);
  }
  if (files.length > SELF_DEV_PICK_FILES) {
    return { ok: false, error: `Give at most ${SELF_DEV_PICK_FILES} files.` };
  }
  return { ok: true, files };
}

/**
 * Apply the model's exact search/replace edits to the full file texts.
 * Every find must match exactly once. Returns path -> full new content.
 */
export function applySelfCodeEdits(originals, edits) {
  const source = originals && typeof originals === "object" ? originals : {};
  const list = Array.isArray(edits) ? edits : [];
  if (!list.length) return { ok: false, error: "The model returned no edits." };
  if (list.length > SELF_DEV_MAX_EDITS) return { ok: false, error: `The model returned more than ${SELF_DEV_MAX_EDITS} edits. Try a smaller task.` };
  const working = {};
  for (const [path, content] of Object.entries(source)) working[path] = String(content ?? "");
  for (let i = 0; i < list.length; i++) {
    const edit = list[i] && typeof list[i] === "object" ? list[i] : {};
    const path = String(edit.path || "").replaceAll("\\", "/").replace(/^\.\//, "").trim();
    const find = typeof edit.find === "string" ? edit.find : "";
    const replace = typeof edit.replace === "string" ? edit.replace : "";
    if (!path || !(path in working)) {
      return { ok: false, error: `Edit ${i + 1} names a file that was not read for this task: "${path.slice(0, 80)}".` };
    }
    if (!isAllowedSelfCodePath(path)) return { ok: false, error: `Edit ${i + 1} targets a restricted file: ${path}` };
    if (!find) return { ok: false, error: `Edit ${i + 1} for ${path} has no text to find.` };
    if (find.length > 6000) return { ok: false, error: `Edit ${i + 1} for ${path} is too long to find.` };
    if (replace.length > 12_000) return { ok: false, error: `Edit ${i + 1} for ${path} writes too much text at once.` };
    const text = working[path];
    const first = text.indexOf(find);
    if (first === -1) {
      return { ok: false, error: `Edit ${i + 1} for ${path}: the text to find was not found. Try again and copy the exact code.` };
    }
    if (text.indexOf(find, first + 1) !== -1) {
      return { ok: false, error: `Edit ${i + 1} for ${path}: the text to find appears more than once. Include more lines so it is unique.` };
    }
    working[path] = text.slice(0, first) + replace + text.slice(first + find.length);
  }
  const changed = Object.keys(working).filter((path) => working[path] !== String(source[path] ?? ""));
  if (!changed.length) return { ok: false, error: "The model's edits did not change any file." };
  if (changed.length > SELF_DEV_MAX_EDIT_FILES) {
    return { ok: false, error: `The model changed ${changed.length} files. Self-coding may change at most ${SELF_DEV_MAX_EDIT_FILES}.` };
  }
  for (const path of changed) {
    if (working[path].length > SELF_DEV_MAX_FILE_CHARS) {
      return { ok: false, error: `${path} would grow beyond the ${SELF_DEV_MAX_FILE_CHARS} character limit.` };
    }
  }
  return { ok: true, files: changed.map((path) => ({ path, content: working[path] })) };
}

export function validateSelfCodeTitle(raw) {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const title = String(value.title ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || "Trust5 self-code change";
  const summary = String(value.summary ?? "").trim().slice(0, 4000);
  return { title, summary };
}

const STOP_WORDS = new Set([
  "this", "that", "with", "from", "have", "when", "then", "into", "your", "there", "where", "which",
  "should", "would", "could", "about", "button", "clicks", "click", "please", "make", "need", "needs",
  "change", "changes", "fix", "the", "and", "for", "but", "not", "add", "new", "can", "you", "our",
  "its", "it's", "does", "doesn't", "working", "work", "want", "app", "trust5",
]);

export function taskKeywords(task) {
  const words = String(task || "").toLowerCase().match(/[a-z0-9_$-]{4,}/g) || [];
  const out = [];
  for (const word of words) {
    if (STOP_WORDS.has(word) || out.includes(word)) continue;
    out.push(word);
    if (out.length >= 10) break;
  }
  return out;
}

/**
 * Compact text for the model: full text for short files; for long files an
 * outline plus windows around the task's words, so large files still fit.
 */
export function buildFileContext(path, content, task, maxChars = SELF_DEV_CONTEXT_CHARS) {
  const text = String(content ?? "");
  if (text.length <= maxChars) return `--- FILE ${path} ---\n${text}`;
  const lines = text.split("\n");
  const keys = taskKeywords(task);
  const outline = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^(export\s+)?(async\s+)?function\s+[A-Za-z_$]|^(export\s+)?(const|let)\s+[A-Za-z_$][\w$]*\s*=\s*(async\s*)?\(|^export\s+(const|class|default)/.test(lines[i])) {
      outline.push(`${i + 1}: ${lines[i].trim().slice(0, 110)}`);
    }
  }
  const windows = [];
  if (keys.length) {
    for (let i = 0; i < lines.length && windows.length < 12; i++) {
      const lower = lines[i].toLowerCase();
      if (!keys.some((k) => lower.includes(k))) continue;
      const from = Math.max(0, i - 4);
      const to = Math.min(lines.length, i + 5);
      windows.push(lines.slice(from, to).map((line, j) => `${from + j + 1}: ${line}`).join("\n"));
      i = to;
    }
  }
  let out = `--- FILE ${path} (${text.length} chars, ${lines.length} lines; excerpt) ---\n`;
  if (outline.length) out += `OUTLINE:\n${outline.slice(0, 60).join("\n")}\n`;
  if (windows.length) out += `MATCHING LINES:\n${windows.join("\n...\n")}\n`;
  if (!windows.length) {
    out += `FIRST ${Math.min(100, lines.length)} LINES:\n${lines.slice(0, 100).map((line, i) => `${i + 1}: ${line}`).join("\n")}\n`;
  }
  return out.slice(0, maxChars);
}

// Re-exported so callers that only need base64 helpers do not import github.js.
export { encodeBase64, decodeBase64, parseRepo };
