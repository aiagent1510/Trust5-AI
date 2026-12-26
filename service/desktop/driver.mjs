// Desktop driver: screenshots, window list and mouse/keyboard actions.
//
// Adapted from Opensky's desktop-control idea (https://github.com/saadkamal/opensky,
// MIT License — see LICENSE-OPENSKY.txt). Trust5's helper cannot ship Electron
// or a native add-on, so the driver uses each system's own tools:
//   Windows: PowerShell with Windows Forms/Drawing and user32 (works as is);
//   Linux:   xdotool, wmctrl and a screenshot tool (scrot, gnome-screenshot or
//            ImageMagick import);
//   macOS:   screencapture, osascript and (for clicks) cliclick.
// Nothing here runs a shell with user text: Windows gets one base64 JSON
// payload in an environment variable, other systems get argv arrays.
//
// All OS calls go through one injected run(file, args, opts) -> {stdout, stderr}
// so the tests can check every request on any machine.

import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { OPEN_FOLDERS, actionNote, platformName } from "./opensky.mjs";

const execFileAsync = promisify(execFile);
const DESKTOP_TIMEOUT_MS = 15000;
const CAPTURE_TIMEOUT_MS = 25000;

function defaultRun(file, args, opts = {}) {
  return execFileAsync(file, args, {
    timeout: opts.timeoutMs || DESKTOP_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    env: opts.env || process.env,
  }).then((r) => ({ stdout: String(r.stdout || ""), stderr: String(r.stderr || "") }));
}

function b64(text) {
  return Buffer.from(String(text), "utf8").toString("base64");
}

function parseJson(stdout) {
  const text = String(stdout || "").trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // PowerShell can print a warning line before our JSON: use the last line.
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("{") && l.endsWith("}"));
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        /* try the line before */
      }
    }
    return null;
  }
}

function pngSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!width || !height) return null;
  return { width, height };
}

function friendlyError(e) {
  if (!e) return "The desktop action failed.";
  if (e.code === "ENOENT") return "The program for this desktop action is not installed on this computer.";
  if (e.killed || e.signal === "SIGTERM" || /timed? ?out/i.test(String(e.message || ""))) return "The desktop action took too long and was stopped.";
  return String(e.message || e).split(/\r?\n/)[0].slice(0, 180) || "The desktop action failed.";
}

// ---------------------------------------------------------------------------
// Windows: one C# helper compiled by PowerShell on first use in each call.
// ---------------------------------------------------------------------------

const WIN_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
public static class T5Desk {
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] static extern short VkKeyScan(char ch);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr v);
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KEYBDINPUT ki; }
  public static void Dpi() { try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch {} }
  public static void Move(int x, int y) { Dpi(); SetCursorPos(x, y); }
  public static void Click(int x, int y, string button, int count) {
    Move(x, y);
    uint down = 0x0002; uint up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    else if (button == "middle") { down = 0x0020; up = 0x0040; }
    for (int i = 0; i < count; i++) {
      mouse_event(down, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(20);
      mouse_event(up, 0, 0, 0, UIntPtr.Zero);
      if (i + 1 < count) System.Threading.Thread.Sleep(60);
    }
  }
  public static void Scroll(int x, int y, string dir, int amount) {
    if (x >= 0 && y >= 0) Move(x, y);
    for (int i = 0; i < amount; i++) {
      if (dir == "up") mouse_event(0x0800, 0, 0, 120, UIntPtr.Zero);
      else if (dir == "down") mouse_event(0x0800, 0, 0, -120, UIntPtr.Zero);
      else if (dir == "right") mouse_event(0x1000, 0, 0, 120, UIntPtr.Zero);
      else mouse_event(0x1000, 0, 0, -120, UIntPtr.Zero);
      System.Threading.Thread.Sleep(25);
    }
  }
  static void Down(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); }
  static void Up(byte vk) { keybd_event(vk, 0, 2, UIntPtr.Zero); }
  static byte Vk(string name, out bool shift) {
    shift = false;
    switch (name) {
      case "enter": return 0x0D; case "esc": return 0x1B; case "tab": return 0x09; case "space": return 0x20;
      case "backspace": return 0x08; case "delete": return 0x2E; case "insert": return 0x2D;
      case "home": return 0x24; case "end": return 0x23; case "pageup": return 0x21; case "pagedown": return 0x22;
      case "left": return 0x25; case "up": return 0x26; case "right": return 0x27; case "down": return 0x28;
      case "printscreen": return 0x2C;
    }
    if (name.Length == 1) {
      short v = VkKeyScan(name[0]);
      if (v == -1) throw new Exception("Unknown key: " + name);
      shift = ((v >> 8) & 1) != 0;
      return (byte)(v & 0xFF);
    }
    if (name[0] == 'f' && name.Length >= 2) {
      int n = int.Parse(name.Substring(1));
      if (n >= 1 && n <= 12) return (byte)(0x70 + n - 1);
    }
    throw new Exception("Unknown key: " + name);
  }
  public static void Key(string chord) {
    Dpi();
    string[] parts = chord.Split('+');
    List<byte> mods = new List<byte>();
    for (int i = 0; i < parts.Length - 1; i++) {
      if (parts[i] == "ctrl") mods.Add(0x11);
      else if (parts[i] == "shift") mods.Add(0x10);
      else if (parts[i] == "alt") mods.Add(0x12);
      else if (parts[i] == "meta") mods.Add(0x5B);
      else throw new Exception("Unknown modifier: " + parts[i]);
    }
    bool shift = false;
    byte vk = Vk(parts[parts.Length - 1], out shift);
    if (shift && !mods.Contains(0x10)) mods.Add(0x10);
    foreach (byte m in mods) { Down(m); System.Threading.Thread.Sleep(10); }
    Down(vk); System.Threading.Thread.Sleep(20); Up(vk);
    for (int i = mods.Count - 1; i >= 0; i--) { Up(mods[i]); System.Threading.Thread.Sleep(10); }
  }
  static void Uni(char ch, bool up) {
    INPUT[] a = new INPUT[1];
    a[0].type = 1;
    a[0].ki.wVk = 0;
    a[0].ki.wScan = (ushort)ch;
    a[0].ki.dwFlags = up ? 6u : 4u;
    a[0].ki.time = 0;
    a[0].ki.dwExtraInfo = IntPtr.Zero;
    SendInput(1, a, 40);
  }
  public static void Type(string text) {
    Dpi();
    foreach (char ch in text) {
      if (ch == '\\r') continue;
      if (ch == '\\n') { Down(0x0D); System.Threading.Thread.Sleep(15); Up(0x0D); continue; }
      if (ch == '\\t') { Down(0x09); System.Threading.Thread.Sleep(15); Up(0x09); continue; }
      Uni(ch, false); Uni(ch, true);
      System.Threading.Thread.Sleep(4);
    }
  }
  public static bool Focus(string part) {
    Dpi();
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr p) {
      if (!IsWindowVisible(h) || IsIconic(h)) return true;
      int len = GetWindowTextLength(h);
      if (len <= 0) return true;
      StringBuilder sb = new StringBuilder(len + 1);
      GetWindowText(h, sb, sb.Capacity);
      if (sb.ToString().IndexOf(part, StringComparison.OrdinalIgnoreCase) >= 0) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    if (found == IntPtr.Zero) return false;
    ShowWindow(found, 9);
    SetForegroundWindow(found);
    return true;
  }
  public static string[] Windows() {
    Dpi();
    List<string> list = new List<string>();
    IntPtr fg = GetForegroundWindow();
    EnumWindows(delegate(IntPtr h, IntPtr p) {
      if (!IsWindowVisible(h)) return true;
      int len = GetWindowTextLength(h);
      if (len <= 0) return true;
      StringBuilder sb = new StringBuilder(len + 1);
      GetWindowText(h, sb, sb.Capacity);
      string t = sb.ToString().Trim();
      if (t.Length == 0) return true;
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      list.Add(h.ToInt64() + "|" + pid + "|" + (h == fg ? "1" : "0") + "|" + t);
      return list.Count < 60;
    }, IntPtr.Zero);
    return list.ToArray();
  }
}
`;

function winPreamble() {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$utf8 = New-Object System.Text.UTF8Encoding($false)",
    "[Console]::OutputEncoding = $utf8",
    "try {",
    "  Add-Type -TypeDefinition @'",
    WIN_CS,
    "'@",
  ].join("\n");
}

function winActionScript() {
  return [
    winPreamble(),
    "  function Open-Target([string]$target) {",
    "    if ($target -match '^https?://') { Start-Process $target; return }",
    "    $folders = @{ downloads = 'Downloads'; documents = 'Documents'; pictures = 'Pictures'; music = 'Music'; videos = 'Videos'; desktop = 'Desktop'; home = '' }",
    "    if ($folders.ContainsKey($target)) {",
    "      $sub = $folders[$target]",
    "      if ($sub) { $path = Join-Path $env:USERPROFILE $sub } else { $path = $env:USERPROFILE }",
    "      if (-not (Test-Path $path)) { throw ('Folder not found: ' + $target) }",
    "      Start-Process explorer.exe $path",
    "      return",
    "    }",
    "    $map = @{ notepad = 'notepad.exe'; calculator = 'calc.exe'; calc = 'calc.exe'; paint = 'mspaint.exe'; explorer = 'explorer.exe'; files = 'explorer.exe' }",
    "    if ($map.ContainsKey($target)) { Start-Process $map[$target]; return }",
    "    throw ('Unknown app or folder: ' + $target)",
    "  }",
    "  $json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TRUST5_DESKTOP_ARGS))",
    "  $a = $json | ConvertFrom-Json",
    "  switch ([string]$a.type) {",
    "    'move' { [T5Desk]::Move([int]$a.x, [int]$a.y) }",
    "    'click' { [T5Desk]::Click([int]$a.x, [int]$a.y, [string]$a.button, [int]$a.clicks) }",
    "    'scroll' { [T5Desk]::Scroll([int]$a.x, [int]$a.y, [string]$a.direction, [int]$a.amount) }",
    "    'type' { [T5Desk]::Type([string]$a.text); if ($a.submit) { [T5Desk]::Key('enter') } }",
    "    'key' { [T5Desk]::Key([string]$a.keys) }",
    "    'open' { Open-Target ([string]$a.target) }",
    "    'focus' { if (-not [T5Desk]::Focus([string]$a.window)) { throw ('No visible window matches: ' + $a.window) } }",
    "    default { throw ('Unknown action: ' + $a.type) }",
    "  }",
    "  @{ ok = $true } | ConvertTo-Json -Compress",
    "} catch {",
    "  @{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress",
    "}",
  ].join("\n");
}

function winScreenScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$utf8 = New-Object System.Text.UTF8Encoding($false)",
    "[Console]::OutputEncoding = $utf8",
    "try {",
    "  Add-Type -AssemblyName System.Windows.Forms",
    "  Add-Type -AssemblyName System.Drawing",
    "  Add-Type -TypeDefinition @'",
    "using System; using System.Runtime.InteropServices;",
    "public static class T5Dpi { [DllImport(\"user32.dll\")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr v); public static void Set() { try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch {} } }",
    "'@",
    "  [T5Dpi]::Set()",
    "  $a = ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TRUST5_DESKTOP_ARGS))) | ConvertFrom-Json",
    "  $max = [int]$a.maxWidth",
    "  if ($max -lt 320) { $max = 1280 }",
    "  if ($max -gt 2560) { $max = 2560 }",
    "  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
    "  $sw = [int]$b.Width; $sh = [int]$b.Height",
    "  $full = New-Object System.Drawing.Bitmap $sw, $sh",
    "  $g = [System.Drawing.Graphics]::FromImage($full)",
    "  $g.CopyFromScreen($b.X, $b.Y, 0, 0, (New-Object System.Drawing.Size $sw, $sh))",
    "  $g.Dispose()",
    "  $w = $sw; $h = $sh",
    "  if ($sw -gt $max) { $h = [int][Math]::Round($sh * $max / $sw); $w = $max }",
    "  if ($w -ne $sw) {",
    "    $bmp = New-Object System.Drawing.Bitmap $w, $h",
    "    $g2 = [System.Drawing.Graphics]::FromImage($bmp)",
    "    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic",
    "    $g2.DrawImage($full, 0, 0, $w, $h)",
    "    $g2.Dispose(); $full.Dispose()",
    "  } else { $bmp = $full }",
    "  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }",
    "  $ep = New-Object System.Drawing.Imaging.EncoderParameters 1",
    "  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality, [long]80)",
    "  $ms = New-Object System.IO.MemoryStream",
    "  $bmp.Save($ms, $codec, $ep)",
    "  $bmp.Dispose()",
    "  $data = [Convert]::ToBase64String($ms.ToArray())",
    "  @{ ok = $true; width = $w; height = $h; screenWidth = $sw; screenHeight = $sh; mime = 'image/jpeg'; data = $data } | ConvertTo-Json -Compress",
    "} catch {",
    "  @{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress",
    "}",
  ].join("\n");
}

function winWindowsScript() {
  return [
    winPreamble(),
    "  $lines = [T5Desk]::Windows()",
    "  $rows = @()",
    "  foreach ($line in $lines) {",
    "    $p = $line.Split('|', 4)",
    "    $app = ''",
    "    try { $app = (Get-Process -Id ([int]$p[1]) -ErrorAction Stop).ProcessName } catch {}",
    "    $rows += @{ id = [long]$p[0]; active = ($p[2] -eq '1'); app = $app; title = $p[3] }",
    "  }",
    "  @{ ok = $true; windows = @($rows) } | ConvertTo-Json -Compress -Depth 4",
    "} catch {",
    "  @{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress",
    "}",
  ].join("\n");
}

function psEncoded(script) {
  return Buffer.from(script, "utf16le").toString("base64");
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

/**
 * Create a desktop driver. All IO is injected so tests can run on any system:
 *   createDesktop({ platform: "win32", run: fakeRun })
 */
export function createDesktop({ platform = process.platform, run = defaultRun, env = process.env, tmp = tmpdir() } = {}) {
  const baseEnv = env || {};
  const toolCache = new Map();

  async function has(cmd) {
    if (toolCache.has(cmd)) return toolCache.get(cmd);
    let ok = false;
    try {
      await run("which", [cmd], { env: baseEnv, timeoutMs: 4000 });
      ok = true;
    } catch {
      ok = false;
    }
    toolCache.set(cmd, ok);
    return ok;
  }

  function psScriptEnv(payload) {
    return { ...baseEnv, TRUST5_DESKTOP_ARGS: b64(JSON.stringify(payload || {})) };
  }

  async function runPs(script, payload, timeoutMs) {
    return run("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", psEncoded(script)], {
      env: psScriptEnv(payload),
      timeoutMs,
    });
  }

  async function status() {
    if (platform === "win32") {
      return {
        ok: true,
        platform,
        display: "Windows",
        supported: true,
        note: "Uses Windows PowerShell. No extra tools are needed.",
        actions: ["screenshot", "windows", "click", "move", "scroll", "type", "key", "open", "focus"],
      };
    }
    if (platform === "linux") {
      const display = !!(baseEnv.DISPLAY || baseEnv.WAYLAND_DISPLAY);
      if (!display) {
        return { ok: true, platform, display: "Linux", supported: false, error: "No graphical display is available to control." };
      }
      if (!(await has("xdotool"))) {
        return {
          ok: true,
          platform,
          display: "Linux",
          supported: false,
          error: "Desktop control on Linux needs xdotool. Install it with: sudo apt install xdotool",
        };
      }
      return {
        ok: true,
        platform,
        display: "Linux",
        supported: true,
        note: "Uses xdotool and a screenshot tool (scrot, gnome-screenshot or ImageMagick import).",
        actions: ["screenshot", "windows", "click", "move", "scroll", "type", "key", "open", "focus"],
      };
    }
    if (platform === "darwin") {
      const clic = await has("cliclick");
      return {
        ok: true,
        platform,
        display: "macOS",
        supported: true,
        note: clic ? "Uses screencapture and cliclick." : "Screenshots, typing and opening apps work. For clicking and scrolling, install cliclick: brew install cliclick",
        actions: ["screenshot", "windows", "click", "scroll", "type", "key", "open", "focus"],
      };
    }
    return { ok: true, platform, display: platformName(platform), supported: false, error: `Desktop control is not available on ${platformName(platform)}.` };
  }

  async function windows() {
    try {
      if (platform === "win32") {
        const res = parseJson((await runPs(winWindowsScript(), {}, CAPTURE_TIMEOUT_MS)).stdout);
        if (!res || !res.ok) return { ok: false, error: (res && res.error) || "Could not list the open windows." };
        const list = Array.isArray(res.windows) ? res.windows : [];
        return {
          ok: true,
          windows: list.map((w) => ({ id: w.id, title: String(w.title || ""), app: String(w.app || ""), active: w.active === true })),
        };
      }
      if (platform === "linux") {
        if (!(baseEnv.DISPLAY || baseEnv.WAYLAND_DISPLAY)) return { ok: false, error: "No graphical display is available to control." };
        if (!(await has("wmctrl"))) return { ok: false, error: "Listing windows on Linux needs wmctrl. Install it with: sudo apt install wmctrl" };
        const out = (await run("wmctrl", ["-l"], { env: baseEnv, timeoutMs: 6000 })).stdout;
        const list = String(out || "")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const parts = line.split(/\s+/);
            const title = parts.slice(3).join(" ");
            return { id: parts[0] || "", title, app: "", active: false };
          })
          .filter((w) => w.title);
        return { ok: true, windows: list };
      }
      if (platform === "darwin") {
        const lines = [
          'tell application "System Events" to get name of every process whose visible is true',
        ];
        const out = (await run("osascript", lines.flatMap((l) => ["-e", l]), { env: baseEnv, timeoutMs: 8000 })).stdout;
        const list = String(out || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((name, i) => ({ id: String(i + 1), title: name, app: name, active: false }));
        return { ok: true, windows: list };
      }
      return { ok: false, error: `Desktop control is not available on ${platformName(platform)}.` };
    } catch (e) {
      return { ok: false, error: friendlyError(e) };
    }
  }

  async function capture({ maxWidth = 1280 } = {}) {
    const width = Math.min(2560, Math.max(640, Number.isFinite(Number(maxWidth)) ? Math.round(Number(maxWidth)) : 1280));
    try {
      if (platform === "win32") {
        const res = parseJson((await runPs(winScreenScript(), { maxWidth: width }, CAPTURE_TIMEOUT_MS)).stdout);
        if (!res || !res.ok || !res.data) return { ok: false, error: (res && res.error) || "Could not take a screenshot." };
        const w = Number(res.width) || 0;
        const h = Number(res.height) || 0;
        return {
          ok: true,
          image: `data:${res.mime || "image/jpeg"};base64,${res.data}`,
          mime: res.mime || "image/jpeg",
          width: w,
          height: h,
          screenWidth: Number(res.screenWidth) || w,
          screenHeight: Number(res.screenHeight) || h,
        };
      }
      if (platform === "linux" || platform === "darwin") {
        if (platform === "linux" && !(baseEnv.DISPLAY || baseEnv.WAYLAND_DISPLAY)) {
          return { ok: false, error: "No graphical display is available to control." };
        }
        const file = join(tmp, `trust5-desktop-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.png`);
        const commands =
          platform === "darwin"
            ? [["screencapture", ["-x", "-t", "png", file]]]
            : [["scrot", ["-o", file]], ["gnome-screenshot", ["-f", file]], ["import", ["-window", "root", file]]];
        for (const [cmd, args] of commands) {
          if (!(await has(cmd))) continue;
          try {
            await run(cmd, args, { env: baseEnv, timeoutMs: CAPTURE_TIMEOUT_MS });
            const buf = await readFile(file);
            await rm(file, { force: true }).catch(() => {});
            if (!buf || !buf.length) continue;
            const size = pngSize(buf) || { width: 0, height: 0 };
            return {
              ok: true,
              image: `data:image/png;base64,${buf.toString("base64")}`,
              mime: "image/png",
              width: size.width,
              height: size.height,
              screenWidth: size.width,
              screenHeight: size.height,
            };
          } catch {
            await rm(file, { force: true }).catch(() => {});
          }
        }
        return {
          ok: false,
          error:
            platform === "darwin"
              ? "Could not take a screenshot with screencapture."
              : "No screenshot tool found. Install one of: scrot, gnome-screenshot or imagemagick (import).",
        };
      }
      return { ok: false, error: `Desktop control is not available on ${platformName(platform)}.` };
    } catch (e) {
      return { ok: false, error: friendlyError(e) };
    }
  }

  function done(action) {
    return { ok: true, action, note: actionNote(action) };
  }

  async function linuxAct(action) {
    if (!(baseEnv.DISPLAY || baseEnv.WAYLAND_DISPLAY)) return { ok: false, error: "No graphical display is available to control." };
    if (!(await has("xdotool"))) return { ok: false, error: "Desktop control on Linux needs xdotool. Install it with: sudo apt install xdotool" };
    const x = (...args) => run("xdotool", args, { env: baseEnv, timeoutMs: DESKTOP_TIMEOUT_MS });
    const button = { left: "1", middle: "2", right: "3" }[action.button] || "1";
    switch (action.type) {
      case "move":
        await x("mousemove", String(action.x), String(action.y));
        break;
      case "click":
        await x("mousemove", String(action.x), String(action.y));
        await x("click", "--repeat", String(action.clicks), "--delay", "50", button);
        break;
      case "scroll": {
        if (action.x !== undefined && action.y !== undefined) await x("mousemove", String(action.x), String(action.y));
        const wheel = action.direction === "up" ? "4" : action.direction === "down" ? "5" : action.direction === "left" ? "6" : "7";
        await x("click", "--repeat", String(action.amount), "--delay", "25", wheel);
        break;
      }
      case "type":
        await x("type", "--delay", "12", "--", action.text);
        if (action.submit) await x("key", "--", "Return");
        break;
      case "key":
        await x("key", "--", action.keys.replace(/meta\+/g, "super+"));
        break;
      case "open": {
        if (/^https?:\/\//i.test(action.target)) {
          await run("xdg-open", [action.target], { env: baseEnv, timeoutMs: 8000 });
          break;
        }
        if (OPEN_FOLDERS.includes(action.target)) {
          const home = baseEnv.HOME || "";
          if (!home) return { ok: false, error: "Could not find your home folder." };
          const sub = action.target === "home" ? "" : action.target.charAt(0).toUpperCase() + action.target.slice(1);
          await run("xdg-open", [sub ? join(home, sub) : home], { env: baseEnv, timeoutMs: 8000 });
          break;
        }
        const map = { notepad: "gedit", calculator: "gnome-calculator", calc: "gnome-calculator", paint: "gimp", explorer: "nautilus", files: "nautilus" };
        const cmd = map[action.target];
        if (!cmd) return { ok: false, error: `App "${action.target}" is not set up on this system.` };
        await run(cmd, [], { env: baseEnv, timeoutMs: 8000 });
        break;
      }
      case "focus":
        await x("search", "--name", action.window, "windowactivate");
        break;
      default:
        return { ok: false, error: `Unknown desktop action: ${action.type}.` };
    }
    return done(action);
  }

  async function osa(lines, args = []) {
    return run("osascript", [...lines.flatMap((l) => ["-e", l]), ...args], { env: baseEnv, timeoutMs: DESKTOP_TIMEOUT_MS });
  }

  async function macAct(action) {
    const clic = await has("cliclick");
    const needClic = () => ({ ok: false, error: "Clicks and scrolling on macOS need cliclick. Install it with: brew install cliclick" });
    switch (action.type) {
      case "move":
        if (!clic) return needClic();
        await run("cliclick", [`m:${action.x},${action.y}`], { env: baseEnv, timeoutMs: 6000 });
        break;
      case "click": {
        if (!clic) return needClic();
        const cmd = action.clicks === 2 ? "dc" : action.button === "right" ? "rc" : action.button === "middle" ? "mc" : "c";
        await run("cliclick", [`${cmd}:${action.x},${action.y}`], { env: baseEnv, timeoutMs: 6000 });
        break;
      }
      case "scroll": {
        if (!clic) return needClic();
        if (action.direction !== "up" && action.direction !== "down") return { ok: false, error: "Scrolling left or right is not supported on macOS." };
        const cmd = action.direction === "up" ? "su" : "sd";
        await run("cliclick", [`${cmd}:${action.amount}`], { env: baseEnv, timeoutMs: 6000 });
        break;
      }
      case "type":
        await osa(["on run argv", 'tell application "System Events" to keystroke (item 1 of argv)', "end run"], [action.text]);
        if (action.submit) await osa(["on run argv", 'tell application "System Events" to key code 36', "end run"]);
        break;
      case "key": {
        const parts = action.keys.split("+");
        const key = parts.pop();
        const using = parts.map((m) => ({ ctrl: "control down", alt: "option down", shift: "shift down", meta: "command down" }[m] || "control down"));
        const usingClause = using.length ? ` using {${using.join(", ")}}` : "";
        if (/^[a-z0-9]$/.test(key)) {
          await osa(["on run argv", `tell application "System Events" to keystroke (item 1 of argv)${usingClause}`, "end run"], [key]);
        } else {
          const codes = { enter: 36, tab: 48, space: 49, esc: 53, backspace: 51, delete: 117, home: 115, end: 119, pageup: 116, pagedown: 121, left: 123, right: 124, down: 125, up: 126 };
          if (codes[key] === undefined) return { ok: false, error: `The key "${key}" is not supported on macOS.` };
          await osa(["on run argv", `tell application "System Events" to key code ${codes[key]}${usingClause}`, "end run"]);
        }
        break;
      }
      case "open": {
        if (/^https?:\/\//i.test(action.target)) {
          await run("open", [action.target], { env: baseEnv, timeoutMs: 8000 });
          break;
        }
        if (OPEN_FOLDERS.includes(action.target)) {
          const home = baseEnv.HOME || "";
          if (!home) return { ok: false, error: "Could not find your home folder." };
          const sub = action.target === "home" ? "" : action.target.charAt(0).toUpperCase() + action.target.slice(1);
          await run("open", [sub ? join(home, sub) : home], { env: baseEnv, timeoutMs: 8000 });
          break;
        }
        const apps = { notepad: "TextEdit", calculator: "Calculator", calc: "Calculator", paint: "Preview", explorer: "Finder", files: "Finder" };
        const app = apps[action.target];
        if (!app) return { ok: false, error: `App "${action.target}" is not set up on this system.` };
        await run("open", ["-a", app], { env: baseEnv, timeoutMs: 8000 });
        break;
      }
      case "focus":
        await osa(["on run argv", 'tell application "System Events" to set frontmost of (first process whose name contains (item 1 of argv)) to true', "end run"], [action.window]);
        break;
      default:
        return { ok: false, error: `Unknown desktop action: ${action.type}.` };
    }
    return done(action);
  }

  async function act(action) {
    try {
      if (platform === "win32") {
        const res = parseJson((await runPs(winActionScript(), action, CAPTURE_TIMEOUT_MS)).stdout);
        if (!res || !res.ok) return { ok: false, error: (res && res.error) || "The desktop action failed." };
        return done(action);
      }
      if (platform === "linux") return await linuxAct(action);
      if (platform === "darwin") return await macAct(action);
      return { ok: false, error: `Desktop control is not available on ${platformName(platform)}.` };
    } catch (e) {
      return { ok: false, error: friendlyError(e) };
    }
  }

  return { platform, status, windows, capture, act };
}
