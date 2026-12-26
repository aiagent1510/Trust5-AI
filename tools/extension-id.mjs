// Chromium extension id for a manifest.json "key".
// The Windows launchers use it to ignore a stale saved extension id (from an
// older Trust5 extension) before they open a chrome-extension:// page.
//
// Usage:
//   node tools/extension-id.mjs [manifest.json]          print the id
//   node tools/extension-id.mjs --check <saved.txt> <manifest.json>
//                                                        exit 0 when they match
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The official Trust5 listing in the Chrome Web Store (unlisted). The store
// assigns its own id to the item, so it differs from the manifest key id.
export const STORE_EXTENSION_ID = "kephadopoalnodjmibogekilhfcoahbg";

export function extensionIdForKey(key) {
  if (typeof key !== "string" || !key.trim()) return "";
  const hash = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32);
  let id = "";
  for (const ch of hash) id += String.fromCharCode(97 + parseInt(ch, 16));
  return id;
}

export function extensionIdForManifest(file) {
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  return extensionIdForKey(manifest.key);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const args = process.argv.slice(2);
  try {
    if (args[0] === "--check") {
      const saved = readFileSync(args[1], "utf8").trim();
      const id = extensionIdForManifest(args[2]);
      process.exit(/^[a-p]{32}$/.test(saved) && (saved === id || saved === STORE_EXTENSION_ID) ? 0 : 1);
    }
    const manifest = args[0] || join(here, "..", "manifest.json");
    const id = extensionIdForManifest(manifest);
    if (!/^[a-p]{32}$/.test(id)) process.exit(1);
    process.stdout.write(id);
  } catch {
    process.exit(1);
  }
}
