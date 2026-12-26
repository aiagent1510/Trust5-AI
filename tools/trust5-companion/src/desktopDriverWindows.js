"use strict";
// Windows desktop driver for desktopExecutor.js and the Companion server.
//
// This file holds the Windows-only part: PowerShell scripts for the screen
// snapshot (active window, focused password field, pointer position), screen
// capture and approved mouse/keyboard input. Every method refuses to run on
// any platform other than win32 and returns an honest UNSUPPORTED error.
// The logic in desktopExecutor.js is tested on Linux with a fake driver; this
// driver still needs a test on a real Windows machine.
const { spawn } = require("node:child_process");
const { executePowerShellAction, KEY_MAP } = require("./desktopControl");

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

function codedError(message, code) { const error = new Error(message); error.code = code; return error; }

function encodedPowerShell(script) {
    return Buffer.from(script, "utf16le").toString("base64");
}

function buildSnapshotScript() {
    return [
        "$ErrorActionPreference='Stop'",
        "Add-Type -AssemblyName UIAutomationClient",
        "Add-Type -AssemblyName UIAutomationTypes",
        "Add-Type -AssemblyName System.Windows.Forms",
        "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Text; public static class Trust5Fg { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern int GetWindowThreadProcessId(IntPtr hWnd, out int pid); [DllImport(\"user32.dll\", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max); }'",
        "$h=[Trust5Fg]::GetForegroundWindow(); $pidOut=0; [void][Trust5Fg]::GetWindowThreadProcessId($h,[ref]$pidOut); $sb=New-Object System.Text.StringBuilder 512; [void][Trust5Fg]::GetWindowText($h,$sb,512)",
        "$proc=''; try { $proc=(Get-Process -Id $pidOut -ErrorAction Stop).ProcessName } catch {}",
        "$pwd=$false; try { $fe=[System.Windows.Automation.AutomationElement]::FocusedElement; if($fe){ $pwd=[bool]$fe.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsPasswordProperty) } } catch {}",
        "$cursor=[System.Windows.Forms.Cursor]::Position",
        "$obj=[pscustomobject]@{ activeWindow=@{ pid=[int]$pidOut; process=[string]$proc; title=[string]$sb.ToString() }; sensitiveField=$pwd; cursor=@{ x=[int]$cursor.X; y=[int]$cursor.Y }; fingerprint=(([string]$pidOut) + ':' + ([string]$sb.ToString())) }",
        "Write-Output ('TRUST5_RESULT:' + (ConvertTo-Json -InputObject $obj -Compress -Depth 4))",
    ].join("\r\n");
}

function buildCaptureScript() {
    return [
        "$ErrorActionPreference='Stop'",
        "Add-Type -AssemblyName System.Windows.Forms",
        "Add-Type -AssemblyName System.Drawing",
        "$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
        "$bmp=[System.Drawing.Bitmap]::new($b.Width,$b.Height)",
        "$g=[System.Drawing.Graphics]::FromImage($bmp)",
        "$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size)",
        "$ms=New-Object System.IO.MemoryStream",
        "$bmp.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png)",
        "$obj=@{ width=[int]$b.Width; height=[int]$b.Height; imageBase64=[Convert]::ToBase64String($ms.ToArray()) }",
        "Write-Output ('TRUST5_RESULT:' + (ConvertTo-Json -InputObject $obj -Compress))",
        "$ms.Dispose(); $g.Dispose(); $bmp.Dispose()",
    ].join("\r\n");
}

function runMarkerScript(script, options = {}) {
    const spawnImpl = options.spawn || spawn;
    const powershell = options.powershell || "powershell.exe";
    const timeoutMs = options.timeoutMs || 10000;
    return new Promise((resolve, reject) => {
        let child;
        let output = "";
        try {
            child = spawnImpl(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodedPowerShell(script)], {
                windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"],
            });
        } catch (_) {
            reject(codedError("Windows could not start the desktop action.", "ACTION_FAILED"));
            return;
        }
        let settled = false;
        const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value); } };
        const collect = (chunk) => {
            output += String(chunk);
            if (Buffer.byteLength(output, "utf8") > MAX_OUTPUT_BYTES) {
                try { child.kill && child.kill(); } catch (_) { /* ignore */ }
                finish(reject, codedError("Windows returned more data than allowed.", "ACTION_FAILED"));
            }
        };
        child.stdout && child.stdout.on("data", collect);
        child.stderr && child.stderr.on("data", collect);
        const timer = setTimeout(() => {
            try { child.kill && child.kill(); } catch (_) { /* ignore */ }
            finish(reject, codedError("Desktop action timed out.", "ACTION_TIMEOUT"));
        }, timeoutMs);
        child.once("error", () => finish(reject, codedError("Windows could not start the desktop action.", "ACTION_FAILED")));
        child.once("close", (code) => {
            if (code !== 0) return finish(reject, codedError("Windows rejected the desktop action.", "ACTION_FAILED"));
            const marker = "TRUST5_RESULT:";
            const start = output.lastIndexOf(marker);
            if (start < 0) return finish(reject, codedError("Windows returned no desktop result.", "ACTION_FAILED"));
            const raw = output.slice(start + marker.length).split(/\r?\n/)[0].trim();
            try { finish(resolve, JSON.parse(raw)); }
            catch (_) { finish(reject, codedError("Windows returned an invalid desktop result.", "ACTION_FAILED")); }
        });
    });
}

function createWindowsDesktopDriver(options = {}) {
    const platform = options.platform || process.platform;
    const spawnImpl = options.spawn || spawn;
    const powershell = options.powershell || "powershell.exe";
    const timeoutMs = options.timeoutMs || 10000;

    function ensureWindows() {
        if (platform !== "win32") throw codedError("Desktop executor is available only on Windows.", "UNSUPPORTED");
    }

    async function snapshot() {
        ensureWindows();
        const parsed = await runMarkerScript(buildSnapshotScript(), { spawn: spawnImpl, powershell, timeoutMs });
        if (!parsed || typeof parsed !== "object" || !parsed.activeWindow) {
            throw codedError("Windows returned an invalid desktop snapshot.", "ACTION_FAILED");
        }
        const win = parsed.activeWindow;
        return {
            activeWindow: {
                pid: Number.isInteger(win.pid) ? win.pid : parseInt(win.pid, 10) || 0,
                process: String(win.process || "").slice(0, 200),
                title: String(win.title || "").slice(0, 300),
            },
            sensitiveField: parsed.sensitiveField === true,
            cursor: parsed.cursor && Number.isFinite(Number(parsed.cursor.x)) && Number.isFinite(Number(parsed.cursor.y))
                ? { x: Number(parsed.cursor.x), y: Number(parsed.cursor.y) } : null,
            fingerprint: String(parsed.fingerprint || "").slice(0, 400),
        };
    }

    async function captureScreen() {
        ensureWindows();
        const parsed = await runMarkerScript(buildCaptureScript(), { spawn: spawnImpl, powershell, timeoutMs: Math.max(timeoutMs, 15000) });
        if (!parsed || typeof parsed.imageBase64 !== "string" || !parsed.imageBase64) {
            throw codedError("Windows did not return a valid screenshot.", "ACTION_FAILED");
        }
        return {
            imageBase64: parsed.imageBase64,
            width: Number(parsed.width) || 0,
            height: Number(parsed.height) || 0,
        };
    }

    function input(action) {
        ensureWindows();
        return executePowerShellAction(action, { platform, spawn: spawnImpl, powershell }).then(() => ({ ok: true }));
    }

    return {
        snapshot,
        captureScreen,
        async typeText(text) { ensureWindows(); return input({ action: "type_text", text: String(text) }); },
        async pressKey(keyName) {
            ensureWindows();
            const key = KEY_MAP[String(keyName || "").toUpperCase()];
            if (!key) throw codedError("That key is not on the approved key list.", "VALIDATION_ERROR");
            return input({ action: "key", key });
        },
        async click(x, y) { ensureWindows(); return input({ action: "click", x: Number(x), y: Number(y) }); },
        async moveMouse(x, y) { ensureWindows(); return input({ action: "move", x: Number(x), y: Number(y) }); },
    };
}

module.exports = {
    buildSnapshotScript,
    buildCaptureScript,
    createWindowsDesktopDriver,
};
