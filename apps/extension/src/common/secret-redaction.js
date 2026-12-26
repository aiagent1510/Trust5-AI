// Secret redaction for strings shown in logs, activity entries and chat
// exports, plus a guard that keeps the agent away from secret form fields.
// Pure module (no chrome.*), unit-tested.
//
// Redaction keeps a short prefix/suffix (for example "sk-…9f") so a person can
// still recognise which key was involved, and never returns the full value.
// findSecrets lists only the kind and position of each match — never the value.

const PATTERNS = [
  {
    kind: "private_key",
    source: String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)`,
    flags: "g",
    replace: () => "[redacted private key]",
  },
  {
    kind: "url_credentials",
    source: String.raw`\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@]+):([^\s/@]+)@`,
    flags: "gi",
    replace: (m, scheme, user) => `${scheme}${user}:••••@`,
  },
  { kind: "anthropic_key", source: String.raw`\bsk-ant-[A-Za-z0-9_-]{16,}\b`, flags: "g" },
  { kind: "openai_key", source: String.raw`\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b`, flags: "g" },
  { kind: "stripe_key", source: String.raw`\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b`, flags: "g" },
  { kind: "google_key", source: String.raw`\bAIza[0-9A-Za-z_-]{30,}\b`, flags: "g" },
  { kind: "github_token", source: String.raw`\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b`, flags: "g" },
  { kind: "aws_key", source: String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`, flags: "g" },
  { kind: "slack_token", source: String.raw`\bxox[abprs]-[A-Za-z0-9-]{10,}\b`, flags: "g" },
  { kind: "huggingface_token", source: String.raw`\bhf_[A-Za-z0-9]{20,}\b`, flags: "g" },
  { kind: "jwt", source: String.raw`\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b`, flags: "g" },
  {
    kind: "bearer_token",
    source: String.raw`\bBearer\s+([A-Za-z0-9._~+/=-]{16,})`,
    flags: "gi",
    replace: (m) => "Bearer " + maskValue(m.replace(/^Bearer\s+/i, "")),
  },
  {
    kind: "basic_auth",
    source: String.raw`\bBasic\s+([A-Za-z0-9+/=]{12,})`,
    flags: "gi",
    replace: (m) => "Basic " + maskValue(m.replace(/^Basic\s+/i, "")),
  },
];

// key = value / key: value with a secret-looking key name and an 8+ char value.
const GENERIC_KEY_SOURCE = String.raw`\b(api[_-]?key|apikey|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|token|secret|password|passwd|pwd|passphrase)\b(["']?)(\s*[:=]\s*)(["']?)([A-Za-z0-9_\-./+=~!@#$%^&*]{8,})\4`;
const GENERIC_NOT_SECRET = new Set([
  "required", "optional", "minimum", "maximum", "enabled", "disabled", "hidden",
  "unknown", "example", "placeholder", "redacted", "string", "number", "true",
  "false", "null", "undefined", "pending", "default", "settings", "expired",
  "missing", "invalid", "unchanged",
]);

const CARD_CANDIDATE = /\b(?:\d[ -]?){12,18}\d\b/g;

function maskValue(value) {
  const s = String(value);
  if (s.length <= 4) return "••••";
  if (s.length <= 8) return s.slice(0, 1) + "…" + s.slice(-1);
  const keep = Math.min(4, Math.max(2, Math.floor(s.length / 8)));
  return s.slice(0, keep) + "…" + s.slice(-keep);
}

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

// Card-like: right length, Luhn passes, known network prefix, not one repeated digit.
function cardDigits(raw) {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return "";
  if (/^(\d)\1+$/.test(digits)) return "";
  if (!luhn(digits)) return "";
  const n = digits.length;
  const network =
    (/^4/.test(digits) && (n === 13 || n === 16 || n === 19)) ||
    (/^3[47]/.test(digits) && n === 15) ||
    (/^(?:5[1-5]|2(?:2(?:2[1-9]|[3-9]\d)|[3-6]\d\d|7(?:[01]\d|20)))/.test(digits) && n === 16) ||
    (/^6(?:011|5|4[4-9])/.test(digits) && (n === 16 || n === 19)) ||
    (/^35(?:2[89]|[3-8])/.test(digits) && n >= 16 && n <= 19);
  return network ? digits : "";
}

function overlaps(spans, start, end) {
  return spans.some((s) => start < s.end && end > s.start);
}

// All secret spans in text: [{ kind, start, end, replacement }], sorted.
function scan(text) {
  const input = typeof text === "string" ? text : "";
  if (!input) return [];
  const spans = [];
  const add = (kind, start, end, replacement) => {
    if (start >= end || overlaps(spans, start, end)) return;
    spans.push({ kind, start, end, replacement });
  };
  for (const p of PATTERNS) {
    const re = new RegExp(p.source, p.flags);
    let m;
    while ((m = re.exec(input))) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const replacement = p.replace ? p.replace(m[0], ...m.slice(1)) : maskValue(m[0]);
      add(p.kind, m.index, m.index + m[0].length, replacement);
    }
  }
  const gen = new RegExp(GENERIC_KEY_SOURCE, "gi");
  let g;
  while ((g = gen.exec(input))) {
    const value = g[5];
    if (GENERIC_NOT_SECRET.has(value.toLowerCase())) continue;
    const replacement = `${g[1]}${g[2]}${g[3]}${g[4]}${maskValue(value)}${g[4]}`;
    add("key_value", g.index, g.index + g[0].length, replacement);
  }
  CARD_CANDIDATE.lastIndex = 0;
  let c;
  while ((c = CARD_CANDIDATE.exec(input))) {
    const digits = cardDigits(c[0]);
    if (digits) add("card_number", c.index, c.index + c[0].length, "•••• " + digits.slice(-4));
  }
  spans.sort((a, b) => a.start - b.start);
  return spans;
}

/** Replace every secret in text with a masked version. Non-strings pass through. */
export function redactSecrets(text) {
  if (typeof text !== "string" || !text) return text;
  const spans = scan(text);
  if (!spans.length) return text;
  let out = "";
  let pos = 0;
  for (const s of spans) {
    out += text.slice(pos, s.start) + s.replacement;
    pos = s.end;
  }
  return out + text.slice(pos);
}

/** What kinds of secret text holds, and where. Values are never returned. */
export function findSecrets(text) {
  return scan(text).map((s) => ({ kind: s.kind, index: s.start }));
}

/** True when text holds something that looks like a secret. */
export function containsSecret(text) {
  return typeof text === "string" && scan(text).length > 0;
}

/**
 * Recursively redact strings inside plain objects/arrays. Keys are kept as-is;
 * cycles become "[circular]" and very deep values stop at maxDepth.
 */
export function redactDeep(value, { maxDepth = 8 } = {}) {
  const seen = new WeakSet();
  const walk = (v, depth) => {
    if (typeof v === "string") return redactSecrets(v);
    if (v == null || typeof v !== "object") return v;
    if (depth >= maxDepth) return v;
    if (seen.has(v)) return "[circular]";
    seen.add(v);
    let out;
    if (Array.isArray(v)) {
      out = v.map((item) => walk(item, depth + 1));
    } else {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return v; // Date, Map, class instances
      out = {};
      for (const [k, item] of Object.entries(v)) out[k] = walk(item, depth + 1);
    }
    return out;
  };
  return walk(value, 0);
}

// ── Secret form fields ───────────────────────────────────────────────────

const SECRET_WORD_RE =
  /\b(card|cvv2?|cvc2?|csc|security (code|answer)|pin|otp|2fa|one.?time|passcode|password|passwd|pwd|passphrase|secret|api.?key|private.?key|seed|mnemonic|recovery.?phrase|verification|sms code|auth(entication)? code|expir\w*|ccnum\w*|cc.?number|iban|account.?number|sort.?code|routing.?number)\b|mm ?\/ ?yy/i;
const SECRET_AUTOCOMPLETE_RE =
  /\b(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year|cc-type)\b/i;

function spaced(value) {
  return String(value || "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\-]+/g, " ");
}

/**
 * True when a form field likely takes a secret. Accepts an element-like object
 * ({ type, name, id, placeholder, autocomplete, ariaLabel, label, title }) or a
 * plain string of attributes. Password inputs always count.
 */
export function looksSecretField(input) {
  if (input == null) return false;
  if (typeof input === "string") return SECRET_WORD_RE.test(spaced(input)) || SECRET_AUTOCOMPLETE_RE.test(input);
  if (typeof input !== "object") return false;
  const type = String(input.type || "").toLowerCase();
  if (type === "password") return true;
  if (type === "email" || type === "search" || type === "tel" || type === "url" || type === "date" || type === "number") return false;
  const hints = [input.name, input.id, input.placeholder, input.autocomplete, input.ariaLabel, input.label, input.title, input.aria?.label];
  return hints.some((h) => typeof h === "string" && h && (SECRET_AUTOCOMPLETE_RE.test(h) || SECRET_WORD_RE.test(spaced(h))));
}

/** Broad CSS selectors that catch common secret fields on any page. */
export const SECRET_FIELD_SELECTORS = Object.freeze([
  'input[type="password"]',
  'input[autocomplete="current-password"]',
  'input[autocomplete="new-password"]',
  'input[autocomplete="one-time-code"]',
  'input[autocomplete="cc-number"]',
  'input[autocomplete="cc-csc"]',
  'input[autocomplete="cc-exp"]',
  'input[name*="password" i]',
  'input[name*="passwd" i]',
  'input[name*="passphrase" i]',
  'input[id*="password" i]',
  'input[name*="card" i]',
  'input[name*="cvv" i]',
  'input[name*="cvc" i]',
  'input[name*="otp" i]',
  'input[name*="one-time" i]',
  'input[name*="passcode" i]',
  'input[name*="secret" i]',
  'input[name*="token" i]',
]);

function cssAttr(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * With no argument: the broad selector list. With an array of field-like
 * objects: a selector for each field that looks secret (by id, else name, else
 * autocomplete, else type=password). Fields that do not look secret are left out.
 */
export function listSecretFieldSelectors(fields) {
  if (!Array.isArray(fields)) return [...SECRET_FIELD_SELECTORS];
  const out = [];
  for (const f of fields) {
    if (!looksSecretField(f)) continue;
    let sel = "";
    if (typeof f.id === "string" && f.id) sel = "#" + f.id.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
    else if (typeof f.name === "string" && f.name) sel = `input[name="${cssAttr(f.name)}"]`;
    else if (typeof f.autocomplete === "string" && f.autocomplete) sel = `input[autocomplete="${cssAttr(f.autocomplete)}"]`;
    else sel = 'input[type="password"]';
    if (!out.includes(sel)) out.push(sel);
  }
  return out;
}
