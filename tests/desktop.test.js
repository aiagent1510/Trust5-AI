// Desktop control (v0.81.0): command parser, action checks, OS driver with
// fake runners, helper routes with a fake driver, desktop tools with a fake
// helper, tool gating and the agent approval flow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MAX_TYPE_TEXT,
  actionNote,
  cleanTarget,
  describeAction,
  formatWindows,
  normalizeKeys,
  parseLocalCommand,
  platformName,
  validateAction,
} from "../service/desktop/opensky.mjs";
import { createDesktop } from "../service/desktop/driver.mjs";
import {
  DESKTOP_OFF,
  DESKTOP_HELPER_NOT_CONNECTED,
  buildDesktopRequest,
  describeDesktopCall,
  desktopCallDetail,
  desktopConfigured,
  formatDesktopWindows,
  normalizeDesktopSettings,
  parsePcCommand,
} from "../src/common/desktop.js";
import { executeDesktopTool } from "../src/background/desktop-tools.js";
import { normalizeOrigin, originLabel } from "../src/common/approvals.js";

// ---------------------------------------------------------------------------
// opensky.mjs (pure)
// ---------------------------------------------------------------------------

test("local desktop commands parse into checked actions", () => {
  assert.deepEqual(parseLocalCommand("scroll down"), { type: "scroll", direction: "down", amount: 3 });
  assert.deepEqual(parseLocalCommand("scroll up 5"), { type: "scroll", direction: "up", amount: 5 });
  assert.deepEqual(parseLocalCommand("scroll left 2"), { type: "scroll", direction: "left", amount: 2 });
  assert.deepEqual(parseLocalCommand("open notepad"), { type: "open", target: "notepad" });
  assert.deepEqual(parseLocalCommand("open the Calculator app"), { type: "open", target: "calculator" });
  assert.deepEqual(parseLocalCommand("open downloads"), { type: "open", target: "downloads" });
  assert.deepEqual(parseLocalCommand("open https://example.com/a"), { type: "open", target: "https://example.com/a" });
  assert.deepEqual(parseLocalCommand("press ctrl+c"), { type: "key", keys: "ctrl+c" });
  assert.deepEqual(parseLocalCommand("press page down"), { type: "key", keys: "pagedown" });
  assert.deepEqual(parseLocalCommand("type hello world"), { type: "type", text: "hello world" });
  assert.equal(parseLocalCommand("do something random"), null);
  assert.equal(parseLocalCommand("open evil.exe"), null);
  assert.equal(parseLocalCommand("scroll down 99"), null);
  assert.equal(parseLocalCommand(""), null);
  assert.equal(parseLocalCommand("type   "), null);
  assert.equal(parseLocalCommand("open javascript:alert(1)"), null);
});

test("action validation rejects bad positions, keys, text and targets", () => {
  assert.equal(validateAction({ type: "click", x: 10, y: 20 }).ok, true);
  assert.deepEqual(validateAction({ type: "click", x: "10.5", y: 20 }).ok, false);
  assert.equal(validateAction({ type: "click", x: -1, y: 20 }).ok, false);
  assert.equal(validateAction({ type: "click", x: 10, y: 20, button: "extra" }).ok, false);
  assert.equal(validateAction({ type: "click", x: 10, y: 20, clicks: 3 }).ok, false);
  assert.equal(validateAction({ type: "move", x: true, y: 2 }).ok, false);
  assert.equal(validateAction({ type: "scroll", direction: "sideways" }).ok, false);
  assert.equal(validateAction({ type: "scroll", amount: 11 }).ok, false);
  assert.equal(validateAction({ type: "scroll", amount: 0 }).ok, false);
  assert.equal(validateAction({ type: "scroll", direction: "up", x: 1 }).ok, false);
  assert.deepEqual(validateAction({ type: "scroll", direction: "up", amount: 2, x: 5, y: 6 }).action, {
    type: "scroll", direction: "up", amount: 2, x: 5, y: 6,
  });
  assert.equal(validateAction({ type: "type", text: "" }).ok, false);
  assert.equal(validateAction({ type: "type", text: "a".repeat(MAX_TYPE_TEXT + 1) }).ok, false);
  assert.equal(validateAction({ type: "type", text: "a".repeat(MAX_TYPE_TEXT) }).action.text.length, MAX_TYPE_TEXT);
  assert.equal(validateAction({ type: "type", text: "bad\u0007bell" }).ok, false);
  assert.deepEqual(validateAction({ type: "type", text: "hi", submit: true }).action, { type: "type", text: "hi", submit: true });
  assert.equal(validateAction({ type: "key", keys: "ctrl+shift+t" }).action.keys, "ctrl+shift+t");
  assert.equal(validateAction({ type: "key", keys: "nonsense+q" }).ok, false);
  assert.equal(validateAction({ type: "open", target: "ftp://x.test/a" }).ok, false);
  assert.equal(validateAction({ type: "open", target: "https://user:pw@x.test/" }).ok, false);
  assert.equal(validateAction({ type: "open", target: "cmd.exe" }).ok, false);
  assert.equal(validateAction({ type: "open", target: "downloads" }).ok, true);
  assert.equal(validateAction({ type: "focus", window: "" }).ok, false);
  assert.equal(validateAction({ type: "focus", window: "x".repeat(121) }).ok, false);
  assert.equal(validateAction({ type: "focus", window: "Notepad" }).ok, true);
  assert.equal(validateAction({ type: "dance" }).ok, false);
  assert.equal(validateAction(null).ok, false);
});

test("key chords and target names normalise", () => {
  assert.equal(normalizeKeys("Ctrl + Shift + T"), "ctrl+shift+t");
  assert.equal(normalizeKeys("ctrl shift t"), "ctrl+shift+t");
  assert.equal(normalizeKeys("return"), "enter");
  assert.equal(normalizeKeys("page down"), "pagedown");
  assert.equal(normalizeKeys("ctrl+ctrl+c"), "");
  assert.equal(cleanTarget("the Downloads folder"), "downloads");
  assert.equal(cleanTarget("  Paint App "), "paint");
});

test("notes never echo typed text", () => {
  const secret = "my-secret-password-123";
  const typed = validateAction({ type: "type", text: secret, submit: true }).action;
  const note = actionNote(typed);
  assert.equal(note, "Typed 22 characters and pressed Enter.");
  assert.ok(!note.includes(secret));
  assert.equal(describeAction(typed), note);
  assert.equal(actionNote({ type: "click", x: 5, y: 6, button: "right", clicks: 1 }), "Right-clicked at 5, 6.");
  assert.equal(actionNote({ type: "key", keys: "ctrl+c" }), "Pressed ctrl+c.");
  assert.equal(actionNote({ type: "open", target: "notepad" }), "Opened notepad.");
  assert.equal(platformName("win32"), "Windows");
});

test("window list formatting is shared by helper and extension", () => {
  const list = [
    { id: 1, title: "Untitled - Notepad", app: "notepad", active: true },
    { id: 2, title: "Downloads", app: "explorer", active: false },
  ];
  const text = formatWindows(list);
  assert.ok(text.includes("Untitled - Notepad — notepad (active)"));
  assert.ok(text.includes("Downloads — explorer"));
  assert.equal(formatWindows([]), "No visible windows found.");
  assert.equal(formatWindows(list), formatDesktopWindows(list));
  assert.equal(formatDesktopWindows([{ title: "" }]), "No visible windows found.");
});

// ---------------------------------------------------------------------------
// Driver with fake OS runners
// ---------------------------------------------------------------------------

function decodePayload(env) {
  return JSON.parse(Buffer.from(String(env.TRUST5_DESKTOP_ARGS), "base64").toString("utf8"));
}

function pngBuf(width, height) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

test("Windows driver sends one PowerShell payload and returns notes", async () => {
  const calls = [];
  const run = async (file, args, opts) => {
    calls.push({ file, args, env: opts.env });
    const payload = decodePayload(opts.env);
    if (payload.type === "focus") return { stdout: JSON.stringify({ ok: true }), stderr: "" };
    return { stdout: JSON.stringify({ ok: true }), stderr: "" };
  };
  const desk = createDesktop({ platform: "win32", run });
  const st = await desk.status();
  assert.equal(st.supported, true);
  assert.equal(st.platform, "win32");

  const res = await desk.act({ type: "click", x: 100, y: 200, button: "left", clicks: 1 });
  assert.equal(res.ok, true);
  assert.equal(res.note, "Clicked at 100, 200.");
  const c = calls.at(-1);
  assert.equal(c.file, "powershell.exe");
  assert.ok(c.args.includes("-EncodedCommand"));
  const script = Buffer.from(c.args.at(-1), "base64").toString("utf16le");
  assert.ok(script.includes("[T5Desk]::Click"));
  assert.ok(script.includes("Open-Target"));
  assert.deepEqual(decodePayload(c.env), { type: "click", x: 100, y: 200, button: "left", clicks: 1 });

  // Typed text travels only in the base64 environment variable, never in argv.
  const typed = await desk.act({ type: "type", text: "hello world", submit: true });
  assert.equal(typed.note, "Typed 11 characters and pressed Enter.");
  const t = calls.at(-1);
  assert.ok(!t.args.join(" ").includes("hello world"));
  assert.deepEqual(decodePayload(t.env), { type: "type", text: "hello world", submit: true });

  // A PowerShell error reply becomes a friendly error, not a throw.
  const failRun = async () => ({ stdout: JSON.stringify({ ok: false, error: "No visible window matches: Oops" }), stderr: "" });
  const r2 = await createDesktop({ platform: "win32", run: failRun }).act({ type: "focus", window: "Oops" });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "No visible window matches: Oops");
});

test("Windows driver lists windows and captures a screenshot", async () => {
  const run = async (file, args, opts) => {
    const script = Buffer.from(args.at(-1), "base64").toString("utf16le");
    if (script.includes("T5Desk]::Windows")) {
      return {
        stdout: JSON.stringify({ ok: true, windows: [{ id: 42, active: true, app: "notepad", title: "Untitled - Notepad" }] }),
        stderr: "",
      };
    }
    if (script.includes("CopyFromScreen")) {
      assert.deepEqual(decodePayload(opts.env), { maxWidth: 2560 });
      return {
        stdout: JSON.stringify({ ok: true, width: 1280, height: 720, screenWidth: 2560, screenHeight: 1440, mime: "image/jpeg", data: "QUJD" }),
        stderr: "",
      };
    }
    throw new Error("unexpected script");
  };
  const desk = createDesktop({ platform: "win32", run });
  const w = await desk.windows();
  assert.deepEqual(w.windows, [{ id: 42, title: "Untitled - Notepad", app: "notepad", active: true }]);
  const cap = await desk.capture({ maxWidth: 50000 });
  assert.equal(cap.ok, true);
  assert.equal(cap.image, "data:image/jpeg;base64,QUJD");
  assert.equal(cap.width, 1280);
  assert.equal(cap.screenWidth, 2560);
});

test("Linux driver checks display and tools, then uses xdotool", async () => {
  const noDisplay = createDesktop({ platform: "linux", run: async () => ({ stdout: "", stderr: "" }), env: {} });
  assert.equal((await noDisplay.status()).supported, false);
  assert.equal((await noDisplay.act({ type: "key", keys: "enter" })).ok, false);

  const calls = [];
  const env = { DISPLAY: ":99", HOME: "/home/tester" };
  const run = async (file, args) => {
    calls.push([file, ...args]);
    if (file === "which") return { stdout: `/usr/bin/${args[0]}\n`, stderr: "" };
    return { stdout: "", stderr: "" };
  };
  const desk = createDesktop({ platform: "linux", run, env });
  assert.equal((await desk.status()).supported, true);
  await desk.act({ type: "click", x: 11, y: 22, button: "right", clicks: 2 });
  assert.deepEqual(calls.slice(-2), [
    ["xdotool", "mousemove", "11", "22"],
    ["xdotool", "click", "--repeat", "2", "--delay", "50", "3"],
  ]);
  await desk.act({ type: "type", text: "hello world", submit: true });
  assert.deepEqual(calls.slice(-2), [
    ["xdotool", "type", "--delay", "12", "--", "hello world"],
    ["xdotool", "key", "--", "Return"],
  ]);
  await desk.act({ type: "key", keys: "meta+c" });
  assert.deepEqual(calls.at(-1), ["xdotool", "key", "--", "super+c"]);
  await desk.act({ type: "open", target: "downloads" });
  assert.deepEqual(calls.at(-1), ["xdg-open", "/home/tester/Downloads"]);
  await desk.act({ type: "open", target: "https://example.com/" });
  assert.deepEqual(calls.at(-1), ["xdg-open", "https://example.com/"]);
  await desk.act({ type: "scroll", direction: "down", amount: 4, x: 3, y: 4 });
  assert.deepEqual(calls.slice(-2), [
    ["xdotool", "mousemove", "3", "4"],
    ["xdotool", "click", "--repeat", "4", "--delay", "25", "5"],
  ]);
});

test("Linux driver captures with the first available screenshot tool", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5desk-"));
  try {
    const run = async (file, args) => {
      if (file === "which") {
        if (args[0] === "scrot") return { stdout: "/usr/bin/scrot", stderr: "" };
        throw new Error("not found");
      }
      if (file === "scrot") {
        writeFileSync(args[1], pngBuf(800, 600));
        return { stdout: "", stderr: "" };
      }
      throw new Error("unexpected " + file);
    };
    const desk = createDesktop({ platform: "linux", run, env: { DISPLAY: ":1" }, tmp: dir });
    const cap = await desk.capture();
    assert.equal(cap.ok, true);
    assert.equal(cap.mime, "image/png");
    assert.equal(cap.width, 800);
    assert.equal(cap.height, 600);
    assert.ok(cap.image.startsWith("data:image/png;base64,"));

    const none = createDesktop({
      platform: "linux",
      run: async (file, args) => {
        if (file === "which") throw new Error("missing");
        return { stdout: "", stderr: "" };
      },
      env: { DISPLAY: ":1" },
      tmp: dir,
    });
    const bad = await none.capture();
    assert.equal(bad.ok, false);
    assert.ok(bad.error.includes("No screenshot tool"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("macOS driver uses osascript and asks for cliclick when missing", async () => {
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, ...args]);
    if (file === "which") throw new Error("not found");
    return { stdout: "", stderr: "" };
  };
  const desk = createDesktop({ platform: "darwin", run, env: { HOME: "/Users/me" } });
  const st = await desk.status();
  assert.equal(st.supported, true);
  assert.ok(st.note.includes("cliclick"));
  const typed = await desk.act({ type: "type", text: "hi there" });
  assert.equal(typed.ok, true);
  assert.ok(calls.some((c) => c[0] === "osascript" && c.includes("hi there")));
  const click = await desk.act({ type: "click", x: 5, y: 5, button: "left", clicks: 1 });
  assert.equal(click.ok, false);
  assert.ok(click.error.includes("cliclick"));
  const key = await desk.act({ type: "key", keys: "ctrl+c" });
  assert.equal(key.ok, true);
  assert.ok(calls.some((c) => c[0] === "osascript" && c.some((a) => a.includes("using {control down}"))));
});

test("driver turns runner failures into friendly errors and unsupported systems", async () => {
  const broken = createDesktop({
    platform: "win32",
    run: async () => {
      const e = new Error("spawn powershell.exe ENOENT");
      e.code = "ENOENT";
      throw e;
    },
  });
  const r = await broken.act({ type: "key", keys: "enter" });
  assert.equal(r.ok, false);
  assert.ok(r.error.includes("not installed"));
  const timeout = createDesktop({
    platform: "win32",
    run: async () => {
      const e = new Error("Command failed: timed out");
      e.killed = true;
      throw e;
    },
  });
  assert.ok((await timeout.capture()).error.includes("too long"));
  const other = createDesktop({ platform: "freebsd", run: async () => ({ stdout: "", stderr: "" }) });
  assert.equal((await other.status()).supported, false);
  assert.equal((await other.act({ type: "key", keys: "enter" })).ok, false);
});

// ---------------------------------------------------------------------------
// Extension helper module and desktop tools
// ---------------------------------------------------------------------------

test("desktop settings, /pc parsing and permission text", () => {
  assert.deepEqual(normalizeDesktopSettings(undefined), { enabled: false });
  assert.deepEqual(normalizeDesktopSettings({ enabled: true, extra: 1 }), { enabled: true });
  assert.deepEqual(normalizeDesktopSettings({ enabled: "yes" }), { enabled: false });
  assert.equal(desktopConfigured({ desktop: { enabled: true } }), true);
  assert.equal(desktopConfigured({}), false);
  assert.deepEqual(parsePcCommand("/pc scroll down"), { matched: true, command: "scroll down" });
  assert.deepEqual(parsePcCommand("  /PC"), { matched: true, command: "" });
  assert.equal(parsePcCommand("scroll down").matched, false);
  assert.equal(buildDesktopRequest({}).error, DESKTOP_HELPER_NOT_CONNECTED);
  assert.equal(buildDesktopRequest({ baseUrl: "http://127.0.0.1:47800/", token: "t" }).baseUrl, "http://127.0.0.1:47800");
  assert.equal(describeDesktopCall("desktop_type", { text: "secret" }).includes("secret"), false);
  const detail = desktopCallDetail("desktop_type", { text: "secret words", submit: true });
  assert.equal(detail, "Keyboard: type 12 characters and press Enter");
  assert.equal(desktopCallDetail("desktop_click", { x: 5, y: 6, button: "right", clicks: 1 }), "Mouse: click right at 5, 6");
  assert.equal(desktopCallDetail("desktop_open", { target: "notepad" }), "Open: notepad");
  assert.equal(desktopCallDetail("desktop_list_windows", {}), "");
  assert.equal(normalizeOrigin("this computer"), "this computer");
  assert.equal(originLabel("this computer"), "this computer");
});

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || "GET", headers: opts.headers || {}, body: opts.body ? JSON.parse(opts.body) : undefined });
    const key = `${opts.method || "GET"} ${url}`;
    const route = routes[key] || routes[url];
    if (!route) throw new Error("no route for " + key);
    if (route.throw) throw new Error("network down");
    return {
      ok: route.status ? route.status < 400 : true,
      status: route.status || 200,
      json: async () => route.body,
    };
  };
  return { fn, calls };
}

test("desktop tools check the switch and helper, then map replies", async () => {
  const off = await executeDesktopTool("desktop_list_windows", {}, { enabled: false });
  assert.equal(off.error, DESKTOP_OFF);
  const noHelper = await executeDesktopTool("desktop_list_windows", {}, { enabled: true, serviceSettings: {} });
  assert.equal(noHelper.error, DESKTOP_HELPER_NOT_CONNECTED);
  const settings = { baseUrl: "http://helper.test", token: "tok" };

  const f = fakeFetch({
    "GET http://helper.test/desktop/windows": { body: { ok: true, windows: [{ id: 1, title: "Notepad", app: "notepad", active: true }] } },
    "POST http://helper.test/desktop/capture": {
      body: { ok: true, image: "data:image/jpeg;base64,QUJD", width: 640, height: 360, screenWidth: 1280, screenHeight: 720 },
    },
    "POST http://helper.test/desktop/action": { body: { ok: true, note: "Clicked at 200, 100." } },
  });
  const desk = { enabled: true, serviceSettings: settings, fetchImpl: f.fn, lastShot: null };

  const w = await executeDesktopTool("desktop_list_windows", {}, desk);
  assert.equal(w.ok, true);
  assert.ok(w.text.includes("Notepad"));
  assert.equal(f.calls[0].headers.authorization, "Bearer tok");

  const cap = await executeDesktopTool("desktop_screenshot", { max_width: 640 }, desk);
  assert.equal(cap.ok, true);
  assert.deepEqual(cap.image, { mediaType: "image/jpeg", data: "QUJD" });
  assert.equal(cap.note, "Screenshot of this PC's screen (640x360).");
  assert.deepEqual(desk.lastShot, { width: 640, height: 360, screenWidth: 1280, screenHeight: 720 });
  assert.deepEqual(f.calls[1].body, { maxWidth: 640 });

  const click = await executeDesktopTool("desktop_click", { x: 100, y: 50, button: "left", clicks: 1 }, desk);
  assert.equal(click.ok, true);
  assert.equal(click.text, "Clicked at 200, 100.");
  // 100,50 in a 640x360 image of a 1280x720 screen becomes 200,100 on screen.
  assert.deepEqual(f.calls[2].body.action, { type: "click", x: 200, y: 100, button: "left", clicks: 1 });

  await executeDesktopTool("desktop_type", { text: "hello", submit: true }, desk);
  assert.deepEqual(f.calls.at(-1).body.action, { type: "type", text: "hello", submit: true });
  await executeDesktopTool("desktop_scroll", { direction: "up", amount: 2, x: 10, y: 20 }, desk);
  assert.deepEqual(f.calls.at(-1).body.action, { type: "scroll", direction: "up", amount: 2, x: 20, y: 40 });
  await executeDesktopTool("desktop_key", { keys: "ctrl+c" }, desk);
  assert.deepEqual(f.calls.at(-1).body.action, { type: "key", keys: "ctrl+c" });
  await executeDesktopTool("desktop_open", { target: "notepad" }, desk);
  assert.deepEqual(f.calls.at(-1).body.action, { type: "open", target: "notepad" });
  await executeDesktopTool("desktop_focus", { window: "Notepad" }, desk);
  assert.deepEqual(f.calls.at(-1).body.action, { type: "focus", window: "Notepad" });
});

test("desktop tools report helper failures in plain words", async () => {
  const settings = { baseUrl: "http://helper.test", token: "tok" };
  const down = await executeDesktopTool("desktop_key", { keys: "enter" }, {
    enabled: true, serviceSettings: settings, fetchImpl: async () => { throw new Error("refused"); },
  });
  assert.equal(down.ok, false);
  assert.ok(down.error.includes("Could not reach the Trust5 helper"));
  const unauth = await executeDesktopTool("desktop_key", { keys: "enter" }, {
    enabled: true, serviceSettings: settings, fetchImpl: fakeFetch({ "POST http://helper.test/desktop/action": { status: 401, body: {} } }).fn,
  });
  assert.equal(unauth.ok, false);
  assert.ok(unauth.error.includes("token"));
  const helperErr = await executeDesktopTool("desktop_key", { keys: "enter" }, {
    enabled: true, serviceSettings: settings, fetchImpl: fakeFetch({ "POST http://helper.test/desktop/action": { body: { ok: false, error: "No display" } } }).fn,
  });
  assert.equal(helperErr.error, "No display");
  const getter = await executeDesktopTool("desktop_list_windows", {}, {
    enabled: true,
    getServiceSettings: async () => settings,
    fetchImpl: fakeFetch({ "GET http://helper.test/desktop/windows": { body: { ok: true, windows: [] } } }).fn,
  });
  assert.equal(getter.ok, true);
  assert.equal(getter.text, "No visible windows found.");
});

// ---------------------------------------------------------------------------
// Helper routes with an injected fake desktop driver
// ---------------------------------------------------------------------------

test("helper desktop routes check token, validate actions and run commands", async () => {
  const { createService } = await import("../service/server.mjs");
  const dir = mkdtempSync(join(tmpdir(), "t5desk-svc-"));
  const acted = [];
  const fakeDesktop = {
    status: async () => ({ ok: true, platform: "win32", display: "Windows", supported: true, note: "ok" }),
    windows: async () => ({ ok: true, windows: [{ id: 1, title: "Notepad", app: "notepad", active: true }] }),
    capture: async ({ maxWidth }) => ({ ok: true, image: "data:image/jpeg;base64,QQ==", mime: "image/jpeg", width: 1280, height: 720, screenWidth: 1920, screenHeight: 1080, maxWidth }),
    act: async (action) => {
      acted.push(action);
      return { ok: true, action, note: actionNote(action) };
    },
  };
  const svc = createService({ dataDir: dir, token: "test-token", quiet: true, desktop: fakeDesktop });
  try {
    const { port } = await svc.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${port}`;
    const auth = { authorization: "Bearer test-token", "content-type": "application/json" };

    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.desktop, true);

    assert.equal((await fetch(`${base}/desktop/status`)).status, 401);
    const st = await (await fetch(`${base}/desktop/status`, { headers: { authorization: "Bearer test-token" } })).json();
    assert.equal(st.ok, true);
    assert.equal(st.supported, true);

    const win = await (await fetch(`${base}/desktop/windows`, { headers: auth })).json();
    assert.equal(win.windows[0].title, "Notepad");

    const cap = await (await fetch(`${base}/desktop/capture`, { method: "POST", headers: auth, body: JSON.stringify({ maxWidth: 800 }) })).json();
    assert.equal(cap.maxWidth, 800);

    const bad = await fetch(`${base}/desktop/action`, { method: "POST", headers: auth, body: JSON.stringify({ action: { type: "click", x: "no", y: 1 } }) });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.code, "bad_request");

    const ok = await (await fetch(`${base}/desktop/action`, { method: "POST", headers: auth, body: JSON.stringify({ action: { type: "type", text: "hi" } }) })).json();
    assert.equal(ok.ok, true);
    assert.equal(ok.note, "Typed 2 characters.");

    const cmd = await (await fetch(`${base}/desktop/command`, { method: "POST", headers: auth, body: JSON.stringify({ text: "scroll down" }) })).json();
    assert.equal(cmd.ok, true);
    assert.deepEqual(acted.at(-1), { type: "scroll", direction: "down", amount: 3 });

    const open = await (await fetch(`${base}/desktop/command`, { method: "POST", headers: auth, body: JSON.stringify({ text: "open downloads" }) })).json();
    assert.deepEqual(open.action, { type: "open", target: "downloads" });

    const unknown = await (await fetch(`${base}/desktop/command`, { method: "POST", headers: auth, body: JSON.stringify({ text: "make coffee" }) })).json();
    assert.equal(unknown.ok, false);
    assert.ok(unknown.error.includes("scroll down"));
  } finally {
    await svc.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Tool gating and the agent approval flow
// ---------------------------------------------------------------------------

test("desktop tools appear only when desktop control is on; screenshot needs vision", async () => {
  const { selectTools } = await import("../src/background/agent.js");
  const base = {
    settings: { enableVision: true, enableJsTool: false, enableCdp: false },
    providers: [],
    activeProviderId: "p1",
    activeModel: "m",
  };
  const names = (cfg) => selectTools(cfg, { cdpAvailable: false, jsAvailable: false, imageGenAvailable: false }).map((t) => t.name);
  const off = names(base);
  assert.ok(!off.some((n) => n.startsWith("desktop_")));
  const on = names({ ...base, desktop: { enabled: true } });
  assert.equal(on.filter((n) => n.startsWith("desktop_")).length, 8);
  assert.ok(on.includes("desktop_screenshot"));
  const noVision = names({ ...base, desktop: { enabled: true }, settings: { enableVision: false } });
  assert.equal(noVision.filter((n) => n.startsWith("desktop_")).length, 7);
  assert.ok(!noVision.includes("desktop_screenshot"));
  assert.ok(noVision.includes("desktop_click"));
});

const sse = (event) => `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`;
const toolCallSSE = (name, args, id = "call_d1") =>
  sse({
    choices: [
      {
        delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] },
        finish_reason: "tool_calls",
      },
    ],
  });
const textSSE = sse({ choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] });

function agentChrome() {
  globalThis.chrome = {
    runtime: { getManifest: () => ({ version: "0.81.0" }) },
    storage: { local: { get: async () => ({}), set: async () => {} } },
    tabs: {
      get: async (id) => ({ id, url: "https://example.com/page", title: "Example", windowId: 1 }),
      sendMessage: async () => ({ ok: true }),
      query: async () => [],
      update: async () => {},
      onUpdated: { addListener() {}, removeListener() {} },
      onRemoved: { addListener() {}, removeListener() {} },
    },
    scripting: { executeScript: async () => [{ result: { href: "https://example.com/page", text: "" } }] },
  };
}

async function runDesktopAgent({ choice, autonomy = "ask", unattended = false }) {
  agentChrome();
  const { runAgent } = await import("../src/background/agent.js");
  const originalFetch = globalThis.fetch;
  const helperCalls = [];
  let modelCalls = 0;
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url).startsWith("http://helper.test")) {
      helperCalls.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : undefined });
      return new Response(JSON.stringify({ ok: true, note: "Clicked at 5, 6.", action: JSON.parse(opts.body).action }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    modelCalls += 1;
    return new Response(modelCalls === 1 ? toolCallSSE("desktop_click", { x: 5, y: 6 }) : textSSE, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };
  const events = [];
  const permissions = [];
  const provider = { id: "p1", name: "Local", type: "openai", baseUrl: "https://fake.test/v1", apiKey: "k", model: "abliterated-vl" };
  const config = {
    settings: {
      autonomy,
      siteAccess: "all",
      maxSteps: 5,
      maxTokens: 100,
      temperature: 0,
      enableVision: true,
      autonomyProfiles: {},
    },
    providers: [provider],
    activeProviderId: "p1",
    activeModel: "abliterated-vl",
    sitePermissions: {},
    desktop: { enabled: true },
  };
  try {
    await runAgent({
      conversation: [{ role: "user", content: "Click on the desktop." }],
      config,
      provider,
      initialTabId: 1,
      signal: new AbortController().signal,
      emit: (ev) => events.push(ev),
      requestPermission: async (req) => {
        permissions.push(req);
        return choice;
      },
      requestPlanApproval: async () => true,
      requestContinue: async () => false,
      saveSitePermission: async () => {},
      groupTab: async () => null,
      getGroupId: () => null,
      unattended,
      getDesktopServiceSettings: async () => ({ baseUrl: "http://helper.test", token: "tok" }),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  return { events, permissions, helperCalls, modelCalls };
}

test("agent asks before a desktop action and runs it with 'Allow once'", async () => {
  const { events, permissions, helperCalls } = await runDesktopAgent({ choice: "once" });
  assert.equal(permissions.length, 1);
  const req = permissions[0];
  assert.equal(req.desktop, true);
  assert.equal(req.origin, "this computer");
  assert.equal(req.toolName, "desktop_click");
  assert.ok(req.label.includes("click"));
  assert.equal(req.unreachable, "decline");
  assert.equal(helperCalls.length, 1);
  assert.deepEqual(helperCalls[0].body, { action: { type: "click", x: 5, y: 6 } });
  const end = events.find((e) => e.kind === "tool_end" && e.name === "desktop_click");
  assert.equal(end.ok, true);
  assert.equal(end.summary, "Clicked at 5, 6.");
});

test("agent stops a desktop action when the user declines it", async () => {
  const { events, permissions, helperCalls } = await runDesktopAgent({ choice: "decline" });
  assert.equal(permissions.length, 1);
  assert.equal(helperCalls.length, 0);
  const end = events.find((e) => e.kind === "tool_end" && e.name === "desktop_click");
  assert.equal(end.ok, false);
  assert.ok(end.summary.includes("Declined"));
});

test("agent asks on the desktop even in Auto mode when unattended", async () => {
  const { permissions, helperCalls } = await runDesktopAgent({ choice: "decline", autonomy: "auto", unattended: true });
  assert.equal(permissions.length, 1);
  assert.equal(helperCalls.length, 0);
  const autoLocal = await runDesktopAgent({ choice: "decline", autonomy: "auto", unattended: false });
  assert.equal(autoLocal.permissions.length, 0);
  assert.equal(autoLocal.helperCalls.length, 1);
});
