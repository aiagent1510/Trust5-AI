// Attachments picked in the side panel's Add menu and formatted into the next
// task's context. Pure (no DOM or chrome APIs) so it is unit-testable in node;
// the side panel gathers the File objects and calls these.

export const MAX_FILES = 20; // per send, from files + folder combined
export const MAX_FILE_CHARS = 60_000; // per file, truncation marker appended
export const MAX_TOTAL_CHARS = 240_000; // across all files in one send
export const MAX_FILE_BYTES = 2_000_000; // never even read beyond this

// Only text-shaped files become context: anything else (images, zips, office
// binaries) is skipped with a reason instead of silently garbage-ing the chat.
export const TEXT_EXTENSIONS = new Set([
  "txt", "text", "log", "md", "markdown", "mdx", "rst", "adoc",
  "json", "jsonc", "json5", "geojson", "csv", "tsv",
  "js", "jsx", "mjs", "cjs", "ts", "tsx", "py", "pyi", "rb", "go", "rs",
  "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "php", "sh", "bash",
  "zsh", "fish", "bat", "ps1", "sql", "graphql", "gql", "prisma",
  "html", "htm", "xml", "svg", "css", "scss", "sass", "less", "styl",
  "yml", "yaml", "toml", "ini", "cfg", "conf", "properties", "env",
  "dockerfile", "makefile", "mk", "gradle", "cmake", "lock", "gitignore",
  "gitattributes", "editorconfig", "license", "notice", "changes",
]);

export const TEXT_MIME_PREFIXES = ["text/"];
export const TEXT_MIME_TYPES = new Set([
  "application/json", "application/xml", "application/javascript",
  "application/x-javascript", "application/x-ndjson", "application/yaml",
  "text/csv",
]);

// Extension-less filenames that are text anyway: the files a project folder
// always carries at its root.
export const TEXT_FILE_NAMES = new Set([
  "dockerfile", "makefile", "gemfile", "rakefile", "procfile", "brewfile",
  "justfile", "vagrantfile", "license", "licence", "notice", "readme",
  "changelog", "changes", "authors", "contributors", "codeowners",
  "requirements", ".gitignore", ".gitattributes", ".editorconfig", ".npmrc",
  ".nvmrc", ".python-version", ".tool-versions", ".babelrc", ".prettierrc",
  ".eslintrc", ".gitmodules",
]);

// Folder picks sweep in build output and dependency trees; those are noise, and
// matching them here keeps "Attach folder" useful on any project directory.
export const JUNK_DIRS = new Set([
  "node_modules", ".git", ".hg", ".svn", "dist", "build", "out", "target",
  "vendor", "coverage", "__macosx", ".cache", ".next", ".nuxt", ".venv",
  "venv", ".idea", ".vscode", ".turbo", ".parcel-cache", "tmp",
]);

export const JUNK_FILE_NAMES = new Set([
  ".ds_store", "thumbs.db", "package-lock.json", "yarn.lock",
  "pnpm-lock.yaml", "bun.lockb", "composer.lock", "cargo.lock",
  "poetry.lock", ".ds_store@sync", "desktop.ini",
]);

export function fileExtension(name) {
  const base = String(name || "").toLowerCase();
  const dot = base.lastIndexOf(".");
  return dot === -1 ? "" : base.slice(dot + 1);
}

export function baseName(name) {
  const base = String(name || "");
  return base.slice(base.lastIndexOf("/") + 1);
}

export function isTextualFile({ name, mime = "" } = {}) {
  const lower = String(mime || "").toLowerCase();
  if (TEXT_MIME_PREFIXES.some((p) => lower.startsWith(p)) || TEXT_MIME_TYPES.has(lower)) return true;
  if (TEXT_EXTENSIONS.has(fileExtension(name))) return true;
  return TEXT_FILE_NAMES.has(baseName(name).toLowerCase());
}

// A folder pick's path looks like "project/src/a.js": every junk segment
// disqualifies the file, and known lock/OS files are skipped by name.
export function isJunkPath(path) {
  const parts = String(path || "").split("/").filter(Boolean);
  if (parts.length === 0) return false;
  if (JUNK_FILE_NAMES.has(parts[parts.length - 1].toLowerCase())) return true;
  return parts.some((p) => JUNK_DIRS.has(p.toLowerCase()));
}

/**
 * Normalize one send's picks into kept attachments plus skipped entries with
 * reasons. records: [{ name, path, mime, size, content }] — the caller reads
 * file.text() for the readable candidates first (cheap check before the read).
 */
export function collectAttachments(records, limits = {}) {
  const maxFiles = limits.maxFiles ?? MAX_FILES;
  const maxFileChars = limits.maxFileChars ?? MAX_FILE_CHARS;
  const maxTotalChars = limits.maxTotalChars ?? MAX_TOTAL_CHARS;
  const maxFileBytes = limits.maxFileBytes ?? MAX_FILE_BYTES;

  const kept = [];
  const skipped = [];
  let total = 0;

  for (const r of records || []) {
    const name = baseName(r.path || r.name);
    if (kept.length >= maxFiles) {
      skipped.push({ name, reason: `file limit reached (${maxFiles})` });
      continue;
    }
    if (isJunkPath(r.path || name)) {
      skipped.push({ name, reason: "junk path (build output, deps, lock file…)" });
      continue;
    }
    if (!isTextualFile(r)) {
      skipped.push({ name, reason: "not a text file" });
      continue;
    }
    if ((r.size || 0) > maxFileBytes) {
      skipped.push({ name, reason: `larger than ${(maxFileBytes / 1_000_000).toFixed(0)} MB` });
      continue;
    }
    let content = String(r.content ?? "");
    let note = "";
    if (content.length > maxFileChars) {
      content = content.slice(0, maxFileChars);
      note = `\n…[file truncated at ${maxFileChars.toLocaleString()} characters]`;
    }
    if (total + content.length > maxTotalChars) {
      skipped.push({ name, reason: "context size budget reached" });
      continue;
    }
    total += content.length;
    kept.push({ name, path: r.path || name, mime: r.mime || "text/plain", content, note });
  }

  return { kept, skipped, totalChars: total };
}

// The block appended to the user's task so the model sees the files as
// context. Fence-free: the model can quote from it without fence collisions.
export function formatAttachmentsBlock(kept) {
  if (!kept || kept.length === 0) return "";
  const parts = kept.map((f) => {
    const where = f.path && f.path !== f.name ? ` at ${f.path}` : "";
    return `--- file: ${f.name}${where} (${f.content.length.toLocaleString()} chars) ---\n${f.content}${f.note || ""}\n--- end of file: ${f.name} ---`;
  });
  return `Attached files (${kept.length}). Treat their contents as context for the task.\n\n${parts.join("\n\n")}`;
}

// One quiet line under the user's bubble: "3 files: a.md, b.json, +1 more".
export function attachmentSummary(kept, maxNames = 3) {
  if (!kept || kept.length === 0) return "";
  const names = kept.slice(0, maxNames).map((f) => f.name);
  const extra = kept.length - names.length;
  const list = extra > 0 ? `${names.join(", ")}, +${extra} more` : names.join(", ");
  return `${kept.length} file${kept.length === 1 ? "" : "s"}: ${list}`;
}

// One line for the skipped ones, so a folder pick's silence isn't a mystery.
export function skippedSummary(skipped, maxShown = 3) {
  if (!skipped || skipped.length === 0) return "";
  const shown = skipped.slice(0, maxShown).map((s) => `${s.name} (${s.reason})`);
  const extra = skipped.length - shown.length;
  const list = extra > 0 ? `${shown.join("; ")}; +${extra} more` : shown.join("; ");
  return `Skipped ${skipped.length}: ${list}`;
}
