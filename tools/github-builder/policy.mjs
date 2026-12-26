// The allowlist and patch checks live in src/common/developer.js, so the
// extension's Developer mode and the GitHub Actions builder enforce the same
// rules. This file keeps the builder's existing import path.

export {
  MAX_DIFF_CHARS,
  MAX_CHANGED_FILES,
  isAllowedSelfCodePath as isAllowedPath,
  changedPaths,
  validatePatch,
} from "../../src/common/developer.js";
