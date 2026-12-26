// Desktop control: shared helpers for the side panel, options, agent and tests.
//
// The heavy rules (what a desktop action may do) live in the helper at
// service/desktop/opensky.mjs, adapted from Opensky (MIT). The extension keeps
// its own small copy of the names and text helpers so the chrome zip stays
// self-contained even when only the extension is loaded.
//
// Desktop tools act on this computer, outside the browser tab. Every action
// tool asks the user first (unless Auto mode is on), through the same
// permission card as browser actions.

import { serviceUrlOf, serviceTokenOf } from "./auto-scan.js";

export const DESKTOP_MUTATING = new Set([
  "desktop_click",
  "desktop_scroll",
  "desktop_type",
  "desktop_key",
  "desktop_open",
  "desktop_focus",
]);

export const DESKTOP_READ = new Set(["desktop_list_windows", "desktop_screenshot"]);

export const DESKTOP_TOOLS = [...DESKTOP_READ, ...DESKTOP_MUTATING];

export const DESKTOP_HELPER_NOT_CONNECTED =
  "The Trust5 helper is not connected. Open Get started in the side panel to start it, or run Install-Trust5.cmd once.";

export const DESKTOP_HELPER_DOWN =
  "Could not reach the Trust5 helper on this PC. Press Get started in the side panel to start it, or run Start-Trust5.cmd. If that still fails, run Install-Trust5.cmd once.";

export const DESKTOP_OFF =
  "Desktop control is off. Switch it on in Settings → Extras → Desktop control.";

export const DESKTOP_COMMAND_HINT =
  "I don't know that desktop command. Try scroll down, open notepad, open downloads, press ctrl+c, or type hello.";

export function normalizeDesktopSettings(raw) {
  return { enabled: !!(raw && raw.enabled === true) };
}

export function desktopConfigured(config) {
  return !!(config && config.desktop && config.desktop.enabled === true);
}

/**
 * Read a /pc fast command typed in the side panel: "/pc scroll down" or "/pc".
 * Returns { matched, command }.
 */
export function parsePcCommand(text) {
  const m = /^\s*\/pc(?:\s+([\s\S]*))?$/i.exec(String(text == null ? "" : text));
  if (!m) return { matched: false, command: "" };
  return { matched: true, command: String(m[1] || "").trim() };
}

/**
 * Build the request for the local helper's desktop routes.
 * Returns { ok:true, baseUrl, token } or { ok:false, error }.
 */
export function buildDesktopRequest(serviceSettings) {
  const baseUrl = serviceUrlOf(serviceSettings);
  const token = serviceTokenOf(serviceSettings);
  if (!/^https?:\/\//i.test(baseUrl) || !token) return { ok: false, error: DESKTOP_HELPER_NOT_CONNECTED };
  return { ok: true, baseUrl, token };
}

function clip(value, max = 80) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * One line that says what a desktop tool call will do. Safe to log or show on
 * the permission card: typed text is never included here.
 */
export function describeDesktopCall(name, args) {
  const a = args && typeof args === "object" ? args : {};
  switch (name) {
    case "desktop_list_windows":
      return "list its open windows";
    case "desktop_screenshot":
      return "take a screenshot of its screen";
    case "desktop_click": {
      const button = a.button === "right" ? "right-click" : a.button === "middle" ? "middle-click" : a.clicks === 2 ? "double-click" : "click";
      return `${button} on its screen`;
    }
    case "desktop_scroll":
      return `scroll ${a.direction || "down"} on its screen`;
    case "desktop_type":
      return a.submit ? "type text and press Enter on it" : "type text on it";
    case "desktop_key":
      return "press keys on it";
    case "desktop_open":
      return "open an app, folder or web address on it";
    case "desktop_focus":
      return "switch focus to one of its windows";
    default:
      return "control this computer";
  }
}

/** Detail line for the permission card. Never includes typed text. */
export function desktopCallDetail(name, args) {
  const a = args && typeof args === "object" ? args : {};
  switch (name) {
    case "desktop_click": {
      const button = a.button === "right" ? "right" : a.button === "middle" ? "middle" : "left";
      const clicks = Number(a.clicks) === 2 ? 2 : 1;
      return `Mouse: click ${button} at ${Number(a.x) || 0}, ${Number(a.y) || 0}${clicks === 2 ? " (double click)" : ""}`;
    }
    case "desktop_scroll":
      return `Mouse: scroll ${a.direction === "up" || a.direction === "left" || a.direction === "right" ? a.direction : "down"} ${Math.min(10, Math.max(1, Number(a.amount) || 3))} step(s)`;
    case "desktop_type": {
      const len = String(a.text == null ? "" : a.text).length;
      return `Keyboard: type ${len} character${len === 1 ? "" : "s"}${a.submit ? " and press Enter" : ""}`;
    }
    case "desktop_key":
      return `Keyboard: press ${clip(a.keys, 40) || "keys"}`;
    case "desktop_open":
      return `Open: ${clip(a.target, 120) || "an app or folder"}`;
    case "desktop_focus":
      return `Window: switch to a window titled like "${clip(a.window, 80)}"`;
    default:
      return "";
  }
}

export function formatDesktopWindows(windows, limit = 25) {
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
