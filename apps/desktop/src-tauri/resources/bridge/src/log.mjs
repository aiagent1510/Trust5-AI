// Minimal bridge log. The bridge never logs key values, message bodies or
// vault blobs. Only event names and safe counts are written.

import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

function stamp(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

export function bridgeLog(dataDir, event, fields = {}) {
  if (!dataDir) return;
  try {
    const date = new Date();
    const dir = join(dataDir, "logs");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const parts = [`ts=${date.toISOString()}`, "level=INFO", "component=bridge", `event=${event}`];
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      if (/value|apikey|key|secret|token|password/i.test(key) && key !== "key_hash") continue;
      parts.push(`${key}=${JSON.stringify(String(value).replace(/[\r\n]+/g, " ").slice(0, 200))}`);
    }
    appendFileSync(join(dir, `agent-${stamp(date)}.log`), `${parts.join(" ")}\n`, { mode: 0o600 });
  } catch {
    /* logging is best effort */
  }
}
