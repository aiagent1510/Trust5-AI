"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

function defaultConfigPath() {
    return path.join(process.env.LOCALAPPDATA || os.homedir(), "Trust5", "companion-config.json");
}
function encryptedPath(plainPath) {
    return plainPath.replace(/\\.json$/i, "") + ".dpapi";
}
function runDpapi(mode, value, execute = execFileSync) {
    if (process.platform !== "win32" && execute === execFileSync) {
        throw new Error("Windows DPAPI is available only on Windows.");
    }
    const helper = path.resolve(__dirname, "..", "Dpapi-Config.ps1");
    const payload = Buffer.from(String(value), mode === "protect" ? "utf8" : "base64");
    const encoded = mode === "protect" ? payload.toString("base64") : String(value);
    const output = execute("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", helper, "-Mode", mode], {
        windowsHide: true, timeout: 8000, encoding: "utf8",
        env: { ...process.env, TRUST5_DPAPI_PAYLOAD: encoded },
        maxBuffer: 64 * 1024,
    });
    const result = String(output || "").trim();
    if (!result) throw new Error("Windows DPAPI returned an empty result.");
    return mode === "protect" ? result : Buffer.from(result, "base64").toString("utf8");
}

function validateConfig(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Trust5 Companion configuration must be a JSON object.");
    }
    return {
        token: typeof value.token === "string" && value.token.length >= 32 ? value.token : "",
        extensionId: typeof value.extensionId === "string" && /^[a-p]{32}$/.test(value.extensionId) ? value.extensionId : "",
    };
}
function loadConfig(options = {}) {
    const plainPath = options.configPath || defaultConfigPath();
    const securePath = options.encryptedPath || encryptedPath(plainPath);
    const execute = options.execute || execFileSync;
    const protect = options.protect || ((plain) => runDpapi("protect", plain, execute));
    const unprotect = options.unprotect || ((cipher) => runDpapi("unprotect", cipher, execute));
    if (fs.existsSync(securePath)) {
        const plain = unprotect(fs.readFileSync(securePath, "utf8").trim());
        const validated = validateConfig(JSON.parse(plain));
        if (fs.existsSync(plainPath)) fs.unlinkSync(plainPath);
        return validated;
    }
    if (!fs.existsSync(plainPath)) return {};
    // Non-Windows development/test hosts can read legacy config but cannot perform DPAPI migration.\n    if (process.platform !== "win32" && !options.protect) return validateConfig(JSON.parse(legacy));\n    // One-way migration: only remove the plaintext source after the DPAPI file is durable.
    const legacy = fs.readFileSync(plainPath, "utf8");
    const validated = validateConfig(JSON.parse(legacy));
    if (!validated.token) return validated;
    const encrypted = protect(JSON.stringify(validated));
    fs.mkdirSync(path.dirname(securePath), { recursive: true });
    const temp = securePath + ".tmp";
    fs.writeFileSync(temp, encrypted + os.EOL, { mode: 0o600 });
    fs.renameSync(temp, securePath);
    fs.unlinkSync(plainPath);
    return validated;
}
function saveConfig(value, options = {}) {
    const plainPath = options.configPath || defaultConfigPath();
    const securePath = options.encryptedPath || encryptedPath(plainPath);
    const protect = options.protect || ((plain) => runDpapi("protect", plain, options.execute || execFileSync));
    const validated = validateConfig(value);
    if (!validated.token) throw new Error("Trust5 Companion pairing token is missing or invalid.");
    const encrypted = protect(JSON.stringify(validated));
    fs.mkdirSync(path.dirname(securePath), { recursive: true });
    const temp = securePath + ".tmp";
    fs.writeFileSync(temp, encrypted + os.EOL, { mode: 0o600 });
    fs.renameSync(temp, securePath);
    // Remove a legacy plaintext file only after the encrypted replacement has been written.
    if (fs.existsSync(plainPath)) fs.unlinkSync(plainPath);
    return securePath;
}
module.exports = { defaultConfigPath, encryptedPath, validateConfig, runDpapi, loadConfig, saveConfig };
