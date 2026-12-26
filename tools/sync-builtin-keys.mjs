// Copy local API keys from .env into the git-ignored key file
// (src/common/builtin-key.json) that the unpacked extension reads.
//
// Usage: npm run sync-keys   (or: node tools/sync-builtin-keys.mjs)
//
// This script never prints key values. It only says which fields were set.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = join(ROOT, ".env");
const KEY_FILE = join(ROOT, "src", "common", "builtin-key.json");

function parseEnv(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

function readJson(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const env = existsSync(ENV_FILE) ? parseEnv(readFileSync(ENV_FILE, "utf8")) : {};
const current = readJson(KEY_FILE);
const next = {
  ...current,
  note: "Local keys for this unpacked extension. Git-ignored and not packaged. Copy values from .env with npm run sync-keys.",
};

const fields = [];
const router = String(env.FREE_LLM_ROUTER_API_KEY || "").trim();
if (router.length >= 8) {
  next.apiKey = router;
  fields.push("apiKey");
}
const aiml = String(env.AIMLAPI_API_KEY || "").trim();
if (aiml.length >= 8) {
  next.aimlapiKey = aiml;
  fields.push("aimlapiKey");
}
// LLM7 is not a free provider, so it is not copied into the built-in key file.
// Remove an old auto value from an earlier build.
delete next.llm7Key;

writeFileSync(KEY_FILE, JSON.stringify(next, null, 2) + "\n", "utf8");
console.log(
  fields.length
    ? `Updated ${KEY_FILE}: ${fields.join(", ")}.`
    : `No FREE_LLM_ROUTER_API_KEY or AIMLAPI_API_KEY in .env; ${KEY_FILE} left as it was.`,
);
