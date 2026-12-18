export const MAX_DIFF_CHARS = 100_000;
export const MAX_CHANGED_FILES = 20;

export function isAllowedPath(path) {
  const normalized = String(path || "").replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").includes("..")) return false;
  if (normalized.startsWith(".github/") || normalized.startsWith("tools/github-builder/")) return false;
  if (/^extensions\/chrome\/(manifest\.json|package(?:-lock)?\.json)$/.test(normalized)) return false;
  if (/^extensions\/chrome\/src\/background\/agent\/policy\//.test(normalized)) return false;
  if (/^extensions\/chrome\/src\/services\/security\//.test(normalized)) return false;
  return normalized.startsWith("extensions/chrome/src/") ||
    normalized.startsWith("extensions/chrome/tests/") ||
    normalized.startsWith("tools/trust5-companion/src/") ||
    normalized.startsWith("docs/") || normalized === "README.md";
}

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
  if (!paths.length || paths.length > MAX_CHANGED_FILES) throw new Error(`Patch must change 1–${MAX_CHANGED_FILES} files.`);
  const denied = paths.filter((path) => !isAllowedPath(path));
  if (denied.length) throw new Error("Patch contains restricted paths: " + denied.join(", "));
  return paths;
}
