#!/usr/bin/env node
// One-time Trust5 local AI key setup.
//
// Asks for optional free provider keys with hidden typing, saves them to the
// local .env file (git-ignored), and marks setup as done so later starts are
// silent. No key needs to be typed: Enter keeps the free guest mode.
//
// Usage: node tools/setup-local-ai.mjs [--if-needed] [--force] [--no-input]
//
// Secrets are never printed. Only field names are logged.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnvFile } from "./start-local-ai.mjs";

export const SETUP_MARKER = "TRUST5_SETUP_DONE";

// Public AI Horde anonymous key: free fallback, no signup, queue-based and slow.
export const AI_HORDE_PUBLIC_KEY = "0000000000";

export const SETUP_FIELDS = Object.freeze([
  {
    key: "FREE_LLM_KEY_BAZAARLINK",
    label: "BazaarLink API key",
    hint: "free and fast; press Enter to skip and use slow free guest mode",
  },
  {
    key: "FREE_LLM_KEY_AI_HORDE",
    label: "AI Horde free fallback",
    hint: "slow, no signup; type yes to add, press Enter to skip",
    publicKey: AI_HORDE_PUBLIC_KEY,
  },
  {
    key: "AIMLAPI_API_KEY",
    label: "AI/ML API key",
    hint: "optional; press Enter to skip",
  },
  {
    key: "NGROK_AUTHTOKEN",
    label: "ngrok token",
    hint: "optional public tunnel; press Enter to skip",
  },
]);

function cleanValue(value) {
  return String(value ?? "").replace(/[\r\n]+/g, "").trim();
}

/** Replace existing KEY lines and append new KEY lines. Empty values do not overwrite. */
export function mergeEnvValues(text, values) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const pending = {};
  for (const [rawKey, rawValue] of Object.entries(values || {})) {
    const key = String(rawKey || "").trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    pending[key] = cleanValue(rawValue);
  }
  const seen = new Set();
  const out = lines.map((line) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!m) return line;
    const key = m[1];
    if (!Object.prototype.hasOwnProperty.call(pending, key)) return line;
    const value = pending[key];
    if (!value) return line; // keep an existing value when the answer is blank
    seen.add(key);
    return `${key}=${value}`;
  });
  while (out.length && out[out.length - 1] === "") out.pop();
  for (const [key, value] of Object.entries(pending)) {
    if (value && !seen.has(key)) out.push(`${key}=${value}`);
  }
  return out.join("\n") + "\n";
}

/** Hidden typing for keys. Uses raw mode when available; never echoes typed text. */
export function promptHidden(question, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve, reject) => {
    output.write(question);
    const chars = [];
    let done = false;
    const finish = (answer, error) => {
      if (done) return;
      done = true;
      try { input.removeListener("data", onData); } catch { /* ignore */ }
      try { if (typeof input.setRawMode === "function") input.setRawMode(false); } catch { /* ignore */ }
      try { input.pause(); } catch { /* ignore */ }
      output.write("\n");
      if (error) reject(error);
      else resolve(answer);
    };
    const onData = (chunk) => {
      const text = String(chunk);
      for (const ch of text) {
        if (ch === "\r" || ch === "\n") { finish(chars.join("").trim()); return; }
        if (ch === "\u0003") { finish(null, new Error("Setup cancelled.")); return; }
        if (ch === "\u007f" || ch === "\b") { chars.pop(); continue; }
        if (ch >= " ") chars.push(ch);
      }
    };
    try {
      if (typeof input.setRawMode === "function") input.setRawMode(true);
      input.resume();
      input.on("data", onData);
    } catch {
      finish("");
    }
  });
}

/**
 * Run the first-time key wizard. Returns which field names were saved.
 * Never returns or prints key values.
 */
export async function runSetup({
  rootDir,
  interactive = true,
  force = false,
  prompt = promptHidden,
  log = (line) => console.log(line),
} = {}) {
  if (!rootDir) throw new Error("rootDir is required.");
  const file = path.join(rootDir, ".env");
  let before = "";
  try { before = fs.readFileSync(file, "utf8"); } catch { /* new file */ }
  const parsed = parseEnvFile(before);
  if (!force && parsed[SETUP_MARKER] === "1") {
    return { saved: false, skipped: true, fields: [] };
  }
  if (!interactive) {
    return { saved: false, skipped: true, fields: [] };
  }

  log("Trust5 local AI setup");
  log("Paste a key and press Enter, or press Enter to skip. Typing is hidden.");
  const values = {};
  const fields = [];
  for (const field of SETUP_FIELDS) {
    const hasKey = !!cleanValue(parsed[field.key]);
    if (!force && hasKey) continue; // keep a key that is already set
    const hint = hasKey ? "already set; press Enter to keep" : field.hint;
    let answer = cleanValue(await prompt(`${field.label} (${hint}): `));
    if (field.publicKey) {
      if (/^(y|yes|on|true|1|add)$/i.test(answer)) answer = field.publicKey;
      else if (/^(n|no|off|false|0|skip)$/i.test(answer)) answer = "";
    }
    if (answer) {
      values[field.key] = answer;
      fields.push(field.key);
    }
  }
  values[SETUP_MARKER] = "1";
  const next = mergeEnvValues(before, values);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next, { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch { /* Windows ignores this */ }
  } catch (e) {
    log(`Could not write .env: ${e && e.message ? e.message : "file error"}. Trust5 will use the free guest mode.`);
    return { saved: false, skipped: false, fields: [], error: "write failed" };
  }
  if (fields.length) log(`Saved ${fields.join(", ")} to .env.`);
  else log("No keys added. Trust5 will use the free guest router mode.");
  log("This question does not appear again. Keep .env private.");
  return { saved: true, skipped: false, fields };
}

function parseArgs(argv) {
  const out = { force: false, noInput: false };
  for (const a of argv) {
    if (a === "--force") out.force = true;
    else if (a === "--no-input") out.noInput = true;
  }
  return out;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const interactive = !args.noInput && !!(process.stdin.isTTY && process.stdout.isTTY);
  try {
    const result = await runSetup({ rootDir, interactive, force: args.force });
    if (result.error) process.exitCode = 1;
  } catch (e) {
    console.error("Trust5 setup failed:", e && e.message ? e.message : e);
    process.exitCode = 1;
  }
}
