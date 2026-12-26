// Key patterns, false-positive filters and context checks.
//
// Order matters: the most specific prefixes come first. The OpenAI pattern
// excludes sk-ant- and sk-or-v1- with a negative lookahead so an Anthropic or
// OpenRouter key is never reported twice.

import { readFileSync } from "node:fs";

export const MIN_ENTROPY_BITS = 3.5;

export const PATTERNS = [
  { provider: "anthropic", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, minLength: 27 },
  { provider: "openrouter", re: /\bsk-or-v1-[A-Za-z0-9]{32,}\b/g, minLength: 39 },
  { provider: "stripe", re: /\bsk_(?:live|test)_[A-Za-z0-9]{20,}\b/g, minLength: 28 },
  { provider: "google", re: /\bAIza[0-9A-Za-z_-]{35}\b/g, minLength: 39 },
  { provider: "openai", re: /\bsk-(?!ant-|or-v1-)(?:proj-)?[A-Za-z0-9_-]{20,}\b/g, minLength: 23 },
];

let knownFakes = null;
export function loadKnownFakes() {
  if (knownFakes) return knownFakes;
  try {
    const parsed = JSON.parse(readFileSync(new URL("../fixtures/known-fakes.json", import.meta.url), "utf8"));
    knownFakes = new Set((Array.isArray(parsed) ? parsed : []).map((v) => String(v).trim().toLowerCase()).filter(Boolean));
  } catch {
    knownFakes = new Set();
  }
  return knownFakes;
}

const BLOCKLIST_PATTERNS = [
  /^sk-(?:x{3,}|test(?:[-_]|$)|example|your)/i,
  /^sk-ant-(?:x{3,}|test(?:[-_]|$)|example|your)/i,
  /^sk_or/i,
  /^sk-or-v1-(?:0+|x+|test|example|your)/i,
  /^AIza(?:x{3,}|0{10,}|test|example|your)/i,
  /^sk_(?:live|test)_(?:0+|x+|test|example|your)/i,
  /\.\.\.|…/,
  /(.)\1{15,}/,
];

export function shannonEntropy(value) {
  const s = String(value || "");
  if (!s.length) return 0;
  const counts = new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) || 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

export function isBlockedValue(value) {
  const v = String(value || "").trim();
  if (!v) return true;
  const lower = v.toLowerCase();
  if (loadKnownFakes().has(lower)) return true;
  for (const re of BLOCKLIST_PATTERNS) {
    if (re.test(v)) return true;
  }
  // Ellipsis or placeholder words anywhere in a fake example.
  if (/\.\.\.|…/.test(v)) return true;
  return false;
}

export function hasKeyContext(text, start, end, radius = 200) {
  const from = Math.max(0, start - radius);
  const to = Math.min(text.length, end + radius);
  const around = text.slice(from, to);
  return /(api[_-]?key|apikey|token|secret|authorization|bearer|access[_-]?key|client[_-]?secret)/i.test(around);
}

function overlaps(ranges, start, end) {
  return ranges.some((r) => start < r.end && end > r.start);
}

/**
 * Extract key candidates from text. Each candidate has:
 * { provider, value, index, lowConfidence }.
 * Applied filters: length, example blocklist, entropy >= 3.5, context flag.
 */
export function extractCandidates(text) {
  const source = String(text || "");
  const out = [];
  const ranges = [];
  for (const pattern of PATTERNS) {
    const re = new RegExp(pattern.re.source, pattern.re.flags);
    let match;
    while ((match = re.exec(source)) !== null) {
      const value = match[0];
      const start = match.index;
      const end = start + value.length;
      if (overlaps(ranges, start, end)) continue;
      if (value.length < pattern.minLength) continue;
      if (isBlockedValue(value)) continue;
      if (shannonEntropy(value) < MIN_ENTROPY_BITS) continue;
      ranges.push({ start, end });
      out.push({
        provider: pattern.provider,
        value,
        index: start,
        lowConfidence: !hasKeyContext(source, start, end),
      });
      if (match[0].length === 0) re.lastIndex += 1;
    }
  }
  out.sort((a, b) => a.index - b.index);
  return out;
}

/**
 * High-entropy values near key-like names that match no known pattern.
 * These are only identified when a Kunji paste-mode interface is supplied.
 */
export function collectUnmatchedTokens(text, matchedRanges = []) {
  const source = String(text || "");
  const out = [];
  const seen = new Set();
  const re = /(?:[A-Za-z0-9_.-]*(?:key|token|secret|password)[A-Za-z0-9_.-]*)\s*[:=]\s*["']?([A-Za-z0-9_\-+/=]{20,})["']?/gi;
  let m;
  while ((m = re.exec(source)) !== null) {
    const value = m[1];
    const start = m.index + m[0].lastIndexOf(value);
    const end = start + value.length;
    if (seen.has(value)) continue;
    if (matchedRanges.some((r) => start < r.end && end > r.start)) continue;
    if (isBlockedValue(value)) continue;
    if (shannonEntropy(value) < MIN_ENTROPY_BITS) continue;
    seen.add(value);
    out.push({ provider: null, value, index: start, lowConfidence: false });
    if (out.length >= 100) break;
  }
  return out;
}

/** Replace any key-like value in a log line with <redacted:provider:hash8>. */
export function redactKeyValues(input, hashFn) {
  const text = String(input ?? "");
  let out = text;
  for (const c of extractCandidates(text)) {
    const hash = hashFn ? hashFn(c.value).slice(0, 8) : "redacted";
    out = out.split(c.value).join(`<redacted:${c.provider}:${hash}>`);
  }
  return out;
}
