"use strict";
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const NAME_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const MAX_VALUE_LENGTH = 8192;
const PROTECT_SCRIPT = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$raw=[Console]::In.ReadToEnd().Trim()",
    "$bytes=[Convert]::FromBase64String($raw)",
    "$blob=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::Out.Write([Convert]::ToBase64String($blob))",
].join("; ");
const UNPROTECT_SCRIPT = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$raw=[Console]::In.ReadToEnd().Trim()",
    "$bytes=[Convert]::FromBase64String($raw)",
    "$plain=[System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::Out.Write([Convert]::ToBase64String($plain))",
].join("; ");

function windowsOnlyError() {
    const error = new Error("Windows DPAPI secret storage is available only on Windows.");
    error.code = "WINDOWS_ONLY";
    return error;
}

function validateName(name) {
    if (typeof name !== "string" || !NAME_RE.test(name)) {
        const error = new Error("Secret name must use lowercase letters, numbers, dots, underscores or hyphens (1 to 64 characters).");
        error.code = "VALIDATION_ERROR";
        throw error;
    }
    return name;
}

function defaultVaultFile() {
    return process.env.TRUST5_VAULT_FILE || path.join(process.env.LOCALAPPDATA || os.homedir(), "Trust5", "secrets.dpapi");
}

function runPowerShell(script, input) {
    return new Promise((resolve, reject) => {
        const encoded = Buffer.from(script, "utf16le").toString("base64");
        const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
            windowsHide: true,
            stdio: ["pipe", "pipe", "pipe"],
        });
        const stdout = [];
        const stderr = [];
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { child.kill(); } catch (_) {}
            reject(new Error("Windows DPAPI operation timed out."));
        }, 10000);
        child.stdout.on("data", (chunk) => stdout.push(chunk));
        child.stderr.on("data", (chunk) => stderr.push(chunk));
        child.on("error", (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new Error("Could not start Windows DPAPI helper: " + error.message));
        });
        child.on("close", (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (code !== 0) {
                reject(new Error("Windows DPAPI operation failed: " + Buffer.concat(stderr).toString("utf8").trim().slice(0, 300)));
                return;
            }
            resolve(Buffer.concat(stdout).toString("utf8").trim());
        });
        child.stdin.end(input, "utf8");
    });
}

function createSecretVault(options = {}) {
    const platform = options.platform || process.platform;
    const file = options.file || defaultVaultFile();
    const protectImpl = options.protect;
    const unprotectImpl = options.unprotect;
    let chain = Promise.resolve();

    function serialize(work) {
        const next = chain.then(work, work);
        chain = next.catch(() => {});
        return next;
    }

    async function protect(value) {
        if (protectImpl) return protectImpl(value);
        if (platform !== "win32") throw windowsOnlyError();
        const input = Buffer.from(value, "utf8").toString("base64");
        const protectedBase64 = await runPowerShell(PROTECT_SCRIPT, input);
        if (!protectedBase64) throw new Error("Windows DPAPI returned an empty protected value.");
        return protectedBase64;
    }

    async function unprotect(blobBase64) {
        if (unprotectImpl) return unprotectImpl(blobBase64);
        if (platform !== "win32") throw windowsOnlyError();
        const plainBase64 = await runPowerShell(UNPROTECT_SCRIPT, blobBase64);
        return Buffer.from(plainBase64, "base64").toString("utf8");
    }

    async function readStore() {
        try {
            const parsed = JSON.parse(await fs.readFile(file, "utf8"));
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Secret vault file is invalid.");
            return parsed;
        } catch (error) {
            if (error.code === "ENOENT") return {};
            if (error.message === "Secret vault file is invalid.") throw error;
            throw new Error("Secret vault file is unreadable or was modified. It was not overwritten.");
        }
    }

    async function writeStore(data) {
        await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        const temp = file + ".tmp";
        await fs.writeFile(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
        await fs.rename(temp, file);
    }

    function list() {
        return serialize(async () => Object.keys(await readStore()).sort());
    }

    function get(name) {
        validateName(name);
        return serialize(async () => {
            const data = await readStore();
            if (!Object.prototype.hasOwnProperty.call(data, name)) return null;
            if (typeof data[name] !== "string" || !data[name]) throw new Error("Stored secret is invalid.");
            try {
                return await unprotect(data[name]);
            } catch (error) {
                throw new Error("Could not decrypt secret with Windows DPAPI: " + error.message);
            }
        });
    }

    function set(name, value) {
        validateName(name);
        if (typeof value !== "string" || value.length > MAX_VALUE_LENGTH) {
            const error = new Error("Secret value must be text up to " + MAX_VALUE_LENGTH + " characters.");
            error.code = "VALIDATION_ERROR";
            return Promise.reject(error);
        }
        return serialize(async () => {
            const blob = await protect(value);
            const data = await readStore();
            data[name] = blob;
            await writeStore(data);
            return { name, stored: true };
        });
    }

    function remove(name) {
        validateName(name);
        return serialize(async () => {
            const data = await readStore();
            if (!Object.prototype.hasOwnProperty.call(data, name)) return { name, removed: false };
            delete data[name];
            await writeStore(data);
            return { name, removed: true };
        });
    }

    return { list, get, set, remove };
}

module.exports = { NAME_RE, MAX_VALUE_LENGTH, validateName, defaultVaultFile, createSecretVault, PROTECT_SCRIPT, UNPROTECT_SCRIPT };
