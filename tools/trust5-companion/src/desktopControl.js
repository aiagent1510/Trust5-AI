"use strict";
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");

const KEY_MAP = Object.freeze({
    ENTER: "{ENTER}", TAB: "{TAB}", ESC: "{ESC}", BACKSPACE: "{BACKSPACE}",
    DELETE: "{DELETE}", SPACE: " ", UP: "{UP}", DOWN: "{DOWN}", LEFT: "{LEFT}", RIGHT: "{RIGHT}",
    HOME: "{HOME}", END: "{END}", PAGEUP: "{PGUP}", PAGEDOWN: "{PGDN}",
    CTRL_A: "^a", CTRL_C: "^c", CTRL_V: "^v", CTRL_S: "^s", CTRL_Z: "^z", CTRL_Y: "^y",
    ALT_F4: "%{F4}", F1: "{F1}", F2: "{F2}", F3: "{F3}", F4: "{F4}", F5: "{F5}",
    F6: "{F6}", F7: "{F7}", F8: "{F8}", F9: "{F9}", F10: "{F10}", F11: "{F11}", F12: "{F12}",
});
const MAX_TEXT = 2000;
const MAX_SESSION_MS = 10 * 60 * 1000;

function codedError(message, code) { const error = new Error(message); error.code = code; return error; }
function normalizeAction(input) {
    if (!input || typeof input !== "object") throw codedError("Desktop action must be an object.", "VALIDATION_ERROR");
    if (input.action === "screenshot") return { action: "screenshot" };
    if (input.action === "type_text") {
        if (typeof input.text !== "string" || !input.text.length || input.text.length > MAX_TEXT || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(input.text)) {
            throw codedError("Text must be 1–2,000 characters and contain no control characters.", "VALIDATION_ERROR");
        }
        return { action: "type_text", text: input.text };
    }
    if (input.action === "key") {
        const key = String(input.key || "").toUpperCase();
        if (!Object.prototype.hasOwnProperty.call(KEY_MAP, key)) throw codedError("That key is not on the approved key list.", "FORBIDDEN");
        return { action: "key", key: KEY_MAP[key], keyName: key };
    }
    if (input.action === "click" || input.action === "move") {
        const x = Number(input.x), y = Number(input.y);
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 10000 || y > 10000) {
            throw codedError("Mouse coordinates must be whole numbers between 0 and 10,000.", "VALIDATION_ERROR");
        }
        return { action: input.action, x, y };
    }
    throw codedError("Only type_text, key, click and move desktop actions are available.", "FORBIDDEN");
}
function buildPowerShellCommand(action) {
    const payload = Buffer.from(JSON.stringify(action), "utf8").toString("base64");
    const script = [
        "$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + payload + "')) | ConvertFrom-Json",
        "Add-Type -AssemblyName System.Windows.Forms",
        "Add-Type -AssemblyName System.Drawing",
        "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class Trust5Native { [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int X, int Y); [DllImport(\"user32.dll\")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra); }'",
        "switch ([string]$payload.action) {",
        "  'screenshot' { $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bitmap = [System.Drawing.Bitmap]::new($bounds.Width, $bounds.Height); $graphics = [System.Drawing.Graphics]::FromImage($bitmap); $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size); $stream = New-Object System.IO.MemoryStream; $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png); Write-Output ('TRUST5_SCREENSHOT:' + [Convert]::ToBase64String($stream.ToArray())); $stream.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }",
        "  'type_text' { $safe = ''; foreach ($char in ([string]$payload.text).ToCharArray()) { switch ([string]$char) { '+' { $safe += '{+}' } '^' { $safe += '{^}' } '%' { $safe += '{%}' } '~' { $safe += '{~}' } '(' { $safe += '{(}' } ')' { $safe += '{)}' } '{' { $safe += '{{}' } '}' { $safe += '{}}' } default { $safe += [string]$char } } }; [System.Windows.Forms.SendKeys]::SendWait($safe) }",
        "  'key' { [System.Windows.Forms.SendKeys]::SendWait([string]$payload.key) }",
        "  'move' { $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; if ($payload.x -ge $bounds.Width -or $payload.y -ge $bounds.Height) { throw 'Mouse coordinates exceed screen bounds.' }; [Trust5Native]::SetCursorPos([int]$payload.x, [int]$payload.y) | Out-Null }",
        "  'click' { $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; if ($payload.x -ge $bounds.Width -or $payload.y -ge $bounds.Height) { throw 'Mouse coordinates exceed screen bounds.' }; [Trust5Native]::SetCursorPos([int]$payload.x, [int]$payload.y) | Out-Null; [Trust5Native]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [Trust5Native]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) }",
        "}",
        "Write-Output 'OK'"
    ].join("\r\n");
    return Buffer.from(script, "utf16le").toString("base64");
}
function executePowerShellAction(action, options = {}) {
    if ((options.platform || process.platform) !== "win32") return Promise.reject(codedError("Desktop control is available only on Windows.", "UNSUPPORTED"));
    const spawnImpl = options.spawn || spawn;
    const encoded = buildPowerShellCommand(action);
    return new Promise((resolve, reject) => {
        let child;
        let output = "";
        try {
            child = spawnImpl(options.powershell || "powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
                windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"]
            });
        } catch (_) { reject(codedError("Windows could not start the desktop action.", "ACTION_FAILED")); return; }
        const collect = (chunk) => { output = (output + String(chunk)).slice(-(action.action === "screenshot" ? 7200000 : 2000)); };
        child.stdout?.on("data", collect);
        child.stderr?.on("data", collect);
        const timer = setTimeout(() => { child.kill?.(); reject(codedError("Desktop action timed out.", "ACTION_TIMEOUT")); }, action.action === "screenshot" ? 15000 : 10000);
        child.once("error", () => { clearTimeout(timer); reject(codedError("Windows could not start the desktop action.", "ACTION_FAILED")); });
        child.once("close", (code) => {
            clearTimeout(timer);
            if (code !== 0) reject(codedError("Windows rejected the desktop action.", "ACTION_FAILED"));
            else if (action.action === "screenshot") {
                const match = output.match(/TRUST5_SCREENSHOT:([A-Za-z0-9+/=]+)/);
                if (!match || Buffer.byteLength(match[1], "base64") > 5 * 1024 * 1024) reject(codedError("Windows did not return a valid screenshot.", "ACTION_FAILED"));
                else resolve({ success: true, screenshotBase64: match[1] });
            } else resolve({ success: true, output: output.trim().slice(-500) });
        });
    });
}
function createDesktopController(options = {}) {
    const platform = options.platform || process.platform;
    const execute = options.executeAction || ((action) => executePowerShellAction(action, { platform, spawn: options.spawn, powershell: options.powershell }));
    let session = null;
    function status() {
        if (session && Date.now() >= session.expiresAt) session = null;
        return { active: !!session, expiresAt: session?.expiresAt || null, remainingMs: session ? Math.max(0, session.expiresAt - Date.now()) : 0 };
    }
    return {
        status,
        start(durationMs = MAX_SESSION_MS) {
            if (platform !== "win32") throw codedError("Desktop control is available only on Windows.", "UNSUPPORTED");
            const duration = Math.max(30000, Math.min(MAX_SESSION_MS, Number(durationMs) || MAX_SESSION_MS));
            session = { id: crypto.randomUUID(), expiresAt: Date.now() + duration };
            return status();
        },
        stop() { session = null; return status(); },
        async perform(input) {
            if (!status().active) throw codedError("Start a visible desktop-control session before sending input.", "SESSION_REQUIRED");
            const action = normalizeAction(input);
            const sessionId = session.id;
            const result = await execute(action);
            if (!session || session.id !== sessionId || Date.now() >= session.expiresAt) {
                session = null;
                throw codedError("Desktop-control session ended before the action completed.", "SESSION_STOPPED");
            }
            return { ...result, action: action.action };
        }
    };
}
module.exports = { KEY_MAP, MAX_TEXT, MAX_SESSION_MS, normalizeAction, buildPowerShellCommand, executePowerShellAction, createDesktopController };
