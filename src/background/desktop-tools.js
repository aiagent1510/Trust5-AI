// Desktop control tools: run the 8 desktop_* tools through the local helper.
//
// The helper does the real OS work (screenshot, window list, mouse/keyboard).
// This module only checks the switch, builds requests, scales screenshot
// coordinates back to screen pixels and turns replies into tool results.
// Everything is injected (desktop.serviceSettings / getServiceSettings,
// desktop.fetchImpl) so tests run without a helper or a screen.

import {
  DESKTOP_HELPER_DOWN,
  DESKTOP_OFF,
  buildDesktopRequest,
  formatDesktopWindows,
} from "../common/desktop.js";

const DESKTOP_TIMEOUT_MS = 30000;

function intOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

function badToken() {
  return "The Trust5 helper did not accept the saved token. Open Get started in the side panel to pair it again.";
}

export async function executeDesktopTool(name, args, desktop = {}) {
  const opts = desktop && typeof desktop === "object" ? desktop : {};
  if (opts.enabled !== true) return { ok: false, error: DESKTOP_OFF };
  const a = args && typeof args === "object" ? args : {};

  let settings = opts.serviceSettings || null;
  if (!settings && typeof opts.getServiceSettings === "function") {
    try {
      settings = await opts.getServiceSettings();
    } catch {
      settings = null;
    }
  }
  const req = buildDesktopRequest(settings);
  if (!req.ok) return { ok: false, error: req.error };

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") return { ok: false, error: DESKTOP_HELPER_DOWN };

  const call = async (path, body) => {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), DESKTOP_TIMEOUT_MS) : null;
    let res;
    try {
      res = await fetchImpl(req.baseUrl + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${req.token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller ? controller.signal : undefined,
      });
    } catch {
      return { ok: false, error: DESKTOP_HELPER_DOWN };
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (res && res.status === 401) return { ok: false, error: badToken() };
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res || !res.ok || !data || typeof data !== "object") {
      const msg = data && data.error && data.error.message ? String(data.error.message) : "";
      return { ok: false, error: msg || DESKTOP_HELPER_DOWN };
    }
    return { ok: true, data };
  };

  // Screenshot coordinates are in the scaled image the model saw. Turn them
  // back into screen pixels using the size saved by the last desktop_screenshot.
  const scalePoint = (x, y) => {
    let px = intOr(x, NaN);
    let py = intOr(y, NaN);
    const shot = opts.lastShot;
    if (shot && Number(shot.width) > 0 && Number(shot.screenWidth) > 0) {
      const fx = Number(shot.screenWidth) / Number(shot.width);
      const fy = Number(shot.screenHeight || shot.screenWidth) / Number(shot.height || shot.width);
      if (Number.isFinite(px)) px = Math.round(px * fx);
      if (Number.isFinite(py)) py = Math.round(py * fy);
    }
    if (Number.isFinite(px) && px < 0) px = 0;
    if (Number.isFinite(py) && py < 0) py = 0;
    return { x: px, y: py };
  };

  if (name === "desktop_list_windows") {
    const r = await call("/desktop/windows");
    if (!r.ok) return r;
    if (r.data.ok === false) return { ok: false, error: String(r.data.error || "Could not list the open windows.") };
    const windows = Array.isArray(r.data.windows) ? r.data.windows : [];
    return { ok: true, windows, text: formatDesktopWindows(windows) };
  }

  if (name === "desktop_screenshot") {
    const maxWidth = Math.min(2560, Math.max(640, intOr(a.max_width, 1280)));
    const r = await call("/desktop/capture", { maxWidth });
    if (!r.ok) return r;
    const d = r.data;
    if (d.ok === false || !d.image) return { ok: false, error: String(d.error || "Could not take a screenshot.") };
    const m = /^data:([^;,]+);base64,(.+)$/s.exec(String(d.image));
    if (!m) return { ok: false, error: "The helper returned a screenshot in an unknown format." };
    const width = intOr(d.width, 0);
    const height = intOr(d.height, 0);
    const screenWidth = intOr(d.screenWidth, width);
    const screenHeight = intOr(d.screenHeight, height);
    opts.lastShot = { width, height, screenWidth, screenHeight };
    if (desktop && typeof desktop === "object") {
      try {
        desktop.lastShot = { width, height, screenWidth, screenHeight };
      } catch {
        /* ignore a frozen context */
      }
    }
    return {
      ok: true,
      image: { mediaType: m[1], data: m[2] },
      width,
      height,
      screenWidth,
      screenHeight,
      note: `Screenshot of this PC's screen (${width}x${height}).`,
    };
  }

  if (name === "desktop_click") {
    const p = scalePoint(a.x, a.y);
    const action = { type: "click", x: p.x, y: p.y };
    if (a.button !== undefined) action.button = a.button;
    if (a.clicks !== undefined) action.clicks = a.clicks;
    return finishAction(await call("/desktop/action", { action }));
  }
  if (name === "desktop_scroll") {
    const action = { type: "scroll", direction: a.direction, amount: a.amount };
    if (a.x !== undefined || a.y !== undefined) {
      const p = scalePoint(a.x, a.y);
      action.x = p.x;
      action.y = p.y;
    }
    return finishAction(await call("/desktop/action", { action }));
  }
  if (name === "desktop_type") {
    const action = { type: "type", text: a.text };
    if (a.submit === true) action.submit = true;
    return finishAction(await call("/desktop/action", { action }));
  }
  if (name === "desktop_key") {
    return finishAction(await call("/desktop/action", { action: { type: "key", keys: a.keys } }));
  }
  if (name === "desktop_open") {
    return finishAction(await call("/desktop/action", { action: { type: "open", target: a.target } }));
  }
  if (name === "desktop_focus") {
    return finishAction(await call("/desktop/action", { action: { type: "focus", window: a.window } }));
  }
  return { ok: false, error: "Unknown desktop tool." };
}

function finishAction(r) {
  if (!r.ok) return r;
  const d = r.data;
  if (d.ok === false) return { ok: false, error: String(d.error || "The desktop action failed.") };
  return { ok: true, text: String(d.note || "Done."), action: d.action };
}
