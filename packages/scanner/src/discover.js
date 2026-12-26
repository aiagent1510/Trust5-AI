// Stage 1 — discover files under consented roots.
//
// Size cap 2 MB, fixed extension list, skip build/dependency folders, skip
// symlinks so a link cannot escape the consented root or loop.

import { lstatSync, readdirSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const FILE_EXTENSIONS = [".env", ".json", ".yaml", ".yml", ".toml", ".ini", ".txt", ".js", ".ts", ".py", ".ps1", ".md"];
export const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "dist", "build", ".next", ".cache"]);

export function isAllowedFile(name) {
  const lower = String(name || "").toLowerCase();
  if (!lower) return false;
  if (lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".env")) return true;
  return FILE_EXTENSIONS.includes(extname(lower));
}

function isTempAppDataPath(path) {
  const p = String(path || "").replace(/\\/g, "/").toLowerCase();
  return p.includes("/appdata/local/temp");
}

export function discoverFiles({
  roots,
  maxFileBytes = MAX_FILE_BYTES,
  readdir = readdirSync,
  lstat = lstatSync,
} = {}) {
  const files = [];
  const seen = new Set();
  const skippedLarge = [];
  const skippedSymlinks = [];
  const skippedDirs = [];
  const rootErrors = [];
  const permissionErrors = [];

  const addFile = (filePath, root, size) => {
    const key = resolve(filePath).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    files.push({ path: resolve(filePath), root, size });
  };

  for (const rootInput of Array.isArray(roots) ? roots : []) {
    const root = resolve(String(typeof rootInput === "string" ? rootInput : rootInput.root || ""));
    let st;
    try {
      st = lstat(root);
    } catch (e) {
      rootErrors.push({ root, code: e.code || "ENOENT", message: "Root not found" });
      continue;
    }
    if (st.isSymbolicLink()) {
      skippedSymlinks.push(root);
      continue;
    }
    if (st.isFile()) {
      if (!isAllowedFile(basename(root))) continue;
      if (st.size > maxFileBytes) skippedLarge.push(root);
      else addFile(root, root, st.size);
      continue;
    }
    if (!st.isDirectory()) continue;

    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      let entries;
      try {
        entries = readdir(dir, { withFileTypes: true });
      } catch (e) {
        if (e && (e.code === "EACCES" || e.code === "EPERM")) {
          if (resolve(dir).toLowerCase() === root.toLowerCase()) rootErrors.push({ root, code: e.code, message: "skipped — permission denied" });
          else permissionErrors.push({ path: dir, code: e.code, message: "permission denied" });
        } else {
          permissionErrors.push({ path: dir, code: e?.code || "ERR", message: "could not read folder" });
        }
        continue;
      }
      for (const entry of entries) {
        const child = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          skippedSymlinks.push(child);
          continue;
        }
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name) || isTempAppDataPath(child)) {
            skippedDirs.push(child);
            continue;
          }
          stack.push(child);
          continue;
        }
        if (!entry.isFile()) continue;
        if (!isAllowedFile(entry.name)) continue;
        let fst;
        try {
          fst = lstat(child);
        } catch (e) {
          if (e && e.code === "EBUSY") continue;
          permissionErrors.push({ path: child, code: e?.code || "ERR", message: "could not stat file" });
          continue;
        }
        if (fst.isSymbolicLink()) {
          skippedSymlinks.push(child);
          continue;
        }
        if (fst.size > maxFileBytes) {
          skippedLarge.push(child);
          continue;
        }
        addFile(child, root, fst.size);
      }
    }
  }

  return { files, skippedLarge, skippedSymlinks, skippedDirs, rootErrors, permissionErrors };
}

export function filesUnderRoot(root) {
  return discoverFiles({ roots: [root] }).files;
}

export function pathIsInside(root, target) {
  const r = resolve(root).toLowerCase();
  const t = resolve(target).toLowerCase();
  return t === r || t.startsWith(r.endsWith(sep) ? r : `${r}${sep}`);
}
