// Desktop control: validated actions and fast local commands.
//
// Adapted from Opensky (https://github.com/saadkamal/opensky), MIT License,
// Copyright (c) 2026 Saad Kamal and Opensky contributors.
// See LICENSE-OPENSKY.txt in this folder. Changes for Trust5:
//   - trimmed to the helper's desktop actions (no Electron, no koffi);
//   - built-in commands run without a model, matched by parseLocalCommand;
//   - every action is checked here before the operating system sees it;
//   - typed text never goes into a note or a log line.
//
// This file is pure (no OS calls) so the Trust5 service and the tests share
// one definition of what a desktop action may do.

export const MAX_TYPE_TEXT = 2000;
export const MAX_COORD = 100000;
export const MAX_SCROLL_AMOUNT = 10;
export const MAX_WINDOW_TITLE = 120;
export const MAX_OPEN_TARGET = 300;

// Folders and apps the fast command "open X" may name. Opensky keeps the same
// kind of small allowlist so a spoken phrase cannot start any program at all.
export const OPEN_FOLDERS = ["downloads", "documents", "pictures", "music", "videos", "desktop", "home"];
export const OPEN_APPS = ["notepad", "calculator", "calc", "paint", "explorer", "files"];
export const ACTIONS = ["click", "move", "scroll", "type", "key", "open", "focus"];

const MODIFIERS = new Set(["ctrl", "alt", "shift", "meta"]);
const MOD_ALIAS = { control: "ctrl", ctl: "ctrl", option: "alt", command: "meta", cmd: "meta", super: "meta", windows: "meta", win: "meta" };
const KEY_ALIAS = {
  return: "enter",
  escape: "esc",
  del: "delete",
  ins: "insert",
  pgup: "pageup",
  pgdn: "pagedown",
  spacebar: "space",
};
const NAMED_KEYS = new Set([
  "enter", "esc", "tab", "space", "backspace", "delete", "insert", "home", "end",
  "pageup", "pagedown", "up", "down", "left", "right", "printscreen",
]);

function intIn(value, min, max) {
  if (typeof value === "boolean" || value === null || value === "" || typeof value === "undefined") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

function cleanText(value) {
  return String(value == null ? "" : value).replace(/\u0000/g, "");
}

/**
 * Normalise a key chord like "Ctrl + Shift + T", "ctrl+t" or "page down".
 * Returns "ctrl+shift+t" or "" when the chord is not one we can press.
 */
export function normalizeKeys(value) {
  let raw = String(value == null ? "" : value).trim().toLowerCase();
  if (!raw || raw.length > 80) return "";
  raw = raw.replace(/\s*\+\s*/g, "+");
  let parts = raw.split("+").map((p) => p.trim()).filter(Boolean);
  // Spoken form without plus signs: "ctrl shift t", "page down".
  if (parts.length === 1 && raw.includes(" ")) {
    const words = raw.split(/\s+/);
    const mods = [];
    while (words.length > 1 && MODIFIERS.has(MOD_ALIAS[words[0]] || words[0])) mods.push(words.shift());
    parts = [...mods, ...(words.length > 1 && words.join("") === "pagedown" ? ["pagedown"] : [words.join(" ")])];
  }
  if (!parts.length || parts.length > 5) return "";
  const keyRaw = parts.pop();
  const mods = [];
  for (const part of parts) {
    const m = MOD_ALIAS[part] || part;
    if (!MODIFIERS.has(m) || mods.includes(m)) return "";
    mods.push(m);
  }
  const key = KEY_ALIAS[keyRaw.replace(/\s+/g, "")] || keyRaw.replace(/\s+/g, "");
  const okKey =
    /^[a-z0-9]$/.test(key) ||
    /^f(?:[1-9]|1[0-2])$/.test(key) ||
    NAMED_KEYS.has(key) ||
    /^[.,;'/[\]\\=-]$/.test(key);
  if (!okKey) return "";
  return [...mods, key].join("+");
}

/** Clean a folder or app name: "the Calculator app" -> "calculator". */
export function cleanTarget(value) {
  let t = cleanText(value).trim().toLowerCase().replace(/\s+/g, " ");
  t = t.replace(/^(?:my|the)\s+/, "");
  t = t.replace(/\s+(?:app|application|folder)$/, "");
  return t;
}

/**
 * Run a fast, model-free desktop command, in the spirit of Opensky's bar:
 *   "scroll down", "scroll up 5", "open notepad", "open downloads",
 *   "open https://example.com", "press ctrl+c", "press enter", "type hello".
 * Returns an action object, or null when the text is not an exact command.
 */
export function parseLocalCommand(input) {
  const text = cleanText(input).trim();
  if (!text || text.length > MAX_TYPE_TEXT + 20) return null;

  const typed = /^type\s+([\s\S]+)$/i.exec(text);
  if (typed && typed[1].trim()) {
    const action = validateAction({ type: "type", text: typed[1] });
    return action.ok ? action.action : null;
  }

  const scroll = /^scroll(?:\s+(up|down|left|right))?(?:\s+(\d+))?$/i.exec(text);
  if (scroll) {
    const action = validateAction({
      type: "scroll",
      direction: (scroll[1] || "down").toLowerCase(),
      amount: scroll[2] ? Number(scroll[2]) : 3,
    });
    return action.ok ? action.action : null;
  }

  const open = /^open\s+([\s\S]+)$/i.exec(text);
  if (open) {
    const target = open[1].trim();
    const url = /^https?:\/\/\S+$/i.test(target) ? target : cleanTarget(target);
    const action = validateAction({ type: "open", target: url });
    return action.ok ? action.action : null;
  }

  const press = /^press\s+([\s\S]+)$/i.exec(text);
  if (press) {
    const action = validateAction({ type: "key", keys: press[1] });
    return action.ok ? action.action : null;
  }

  return null;
}

/**
 * Check and normalise one desktop action before it reaches the OS driver.
 * Returns { ok: true, action } with a clean copy, or { ok: false, error }.
 */
export function validateAction(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "A desktop action must be an object." };
  }
  const type = String(raw.type || "").trim().toLowerCase();
  if (!ACTIONS.includes(type)) {
    return { ok: false, error: `Unknown desktop action. Use one of: ${ACTIONS.join(", ")}.` };
  }

  if (type === "click") {
    const x = intIn(raw.x, 0, MAX_COORD);
    const y = intIn(raw.y, 0, MAX_COORD);
    if (x === null || y === null) return { ok: false, error: "Click needs whole-number x and y positions." };
    const button = String(raw.button || "left").toLowerCase();
    if (!["left", "right", "middle"].includes(button)) return { ok: false, error: "Click button must be left, right or middle." };
    const clicks = raw.clicks === undefined ? 1 : intIn(raw.clicks, 1, 2);
    if (clicks === null) return { ok: false, error: "Click count must be 1 or 2." };
    return { ok: true, action: { type, x, y, button, clicks } };
  }

  if (type === "move") {
    const x = intIn(raw.x, 0, MAX_COORD);
    const y = intIn(raw.y, 0, MAX_COORD);
    if (x === null || y === null) return { ok: false, error: "Move needs whole-number x and y positions." };
    return { ok: true, action: { type, x, y } };
  }

  if (type === "scroll") {
    const direction = String(raw.direction || "down").toLowerCase();
    if (!["up", "down", "left", "right"].includes(direction)) {
      return { ok: false, error: "Scroll direction must be up, down, left or right." };
    }
    const amount = raw.amount === undefined ? 3 : intIn(raw.amount, 1, MAX_SCROLL_AMOUNT);
    if (amount === null) return { ok: false, error: `Scroll amount must be a whole number from 1 to ${MAX_SCROLL_AMOUNT}.` };
    const out = { type, direction, amount };
    if (raw.x !== undefined || raw.y !== undefined) {
      const x = intIn(raw.x, 0, MAX_COORD);
      const y = intIn(raw.y, 0, MAX_COORD);
      if (x === null || y === null) return { ok: false, error: "Scroll position needs whole-number x and y (or leave both out)." };
      out.x = x;
      out.y = y;
    }
    return { ok: true, action: out };
  }

  if (type === "type") {
    const text = cleanText(raw.text).replace(/\r\n/g, "\n");
    if (!text.trim()) return { ok: false, error: "There is no text to type." };
    if (text.length > MAX_TYPE_TEXT) return { ok: false, error: `Text is too long (at most ${MAX_TYPE_TEXT} characters).` };
    // eslint-disable-next-line no-control-regex
    if (/[\u0001-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
      return { ok: false, error: "Text contains control characters that cannot be typed." };
    }
    const out = { type, text };
    if (raw.submit === true) out.submit = true;
    return { ok: true, action: out };
  }

  if (type === "key") {
    const keys = normalizeKeys(raw.keys);
    if (!keys) {
      return {
        ok: false,
        error: "Unknown key or key combination. Use keys like enter, esc, ctrl+c, alt+tab or page down.",
      };
    }
    return { ok: true, action: { type, keys } };
  }

  if (type === "open") {
    const target = cleanText(raw.target).trim();
    if (!target || target.length > MAX_OPEN_TARGET) return { ok: false, error: "Give an app name, a folder name or an http(s) address." };
    if (/^https?:\/\//i.test(target)) {
      let u;
      try {
        u = new URL(target);
      } catch {
        return { ok: false, error: "That web address is not valid." };
      }
      if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) {
        return { ok: false, error: "Only plain http(s) web addresses can be opened." };
      }
      return { ok: true, action: { type, target: u.href } };
    }
    const name = cleanTarget(target);
    if (!OPEN_FOLDERS.includes(name) && !OPEN_APPS.includes(name)) {
      return {
        ok: false,
        error: `Unknown app or folder "${name.slice(0, 40)}". Try notepad, calculator, paint, downloads, documents or an http(s) address.`,
      };
    }
    return { ok: true, action: { type, target: name } };
  }

  // focus
  const window = cleanText(raw.window).replace(/\s+/g, " ").trim();
  // eslint-disable-next-line no-control-regex
  if (!window || window.length > MAX_WINDOW_TITLE || /[\u0000-\u001f]/.test(window)) {
    return { ok: false, error: "Focus needs part of a window title (at most 120 characters)." };
  }
  return { ok: true, action: { type, window } };
}

/** One short line about what an action did. Never includes typed text. */
export function actionNote(action) {
  const a = action || {};
  switch (a.type) {
    case "click": {
      const what = a.clicks === 2 ? "Double-clicked" : a.button === "right" ? "Right-clicked" : a.button === "middle" ? "Middle-clicked" : "Clicked";
      return `${what} at ${a.x}, ${a.y}.`;
    }
    case "move":
      return `Moved the pointer to ${a.x}, ${a.y}.`;
    case "scroll":
      return `Scrolled ${a.direction || "down"} ${a.amount || 3}.`;
    case "type":
      return `Typed ${a.text ? a.text.length : 0} character${a.text && a.text.length === 1 ? "" : "s"}${a.submit ? " and pressed Enter" : ""}.`;
    case "key":
      return `Pressed ${a.keys}.`;
    case "open":
      return `Opened ${a.target}.`;
    case "focus":
      return `Focused the window "${a.window}".`;
    default:
      return "Done.";
  }
}

/** Human words for an approval card. */
export function describeAction(action) {
  return actionNote(action);
}

/** Format the window list for the model and for people. */
export function formatWindows(windows, limit = 25) {
  const list = Array.isArray(windows) ? windows.filter((w) => w && w.title) : [];
  if (!list.length) return "No visible windows found.";
  const shown = list.slice(0, limit);
  const lines = shown.map((w) => {
    const app = w.app ? ` — ${w.app}` : "";
    const active = w.active ? " (active)" : "";
    return `- ${String(w.title).slice(0, 100)}${app}${active}`;
  });
  if (list.length > shown.length) lines.push(`- … and ${list.length - shown.length} more`);
  return `Open windows:\n${lines.join("\n")}`;
}

/** Friendly names used by /desktop/status. */
export function platformName(platform) {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  return String(platform || "this system");
}
