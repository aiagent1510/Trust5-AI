const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

const MAX_BACKUP_BYTES = 50 * 1024 * 1024;
const FORMAT_VERSION = 1;

function codedError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function getVaultPath() {
    const root = process.env.TRUST5_DATA_DIR || path.join(os.homedir(), ".trust5-companion");
    return path.join(root, "profile.vault");
}

function createDpapiProtector() {
    function transform(operation, input) {
        if (process.platform !== "win32") throw codedError("The secure profile vault requires Windows DPAPI; no plaintext fallback is permitted.", "DPAPI_UNAVAILABLE");
        const script = [
            "$ErrorActionPreference = 'Stop'",
            "Add-Type -AssemblyName System.Security",
            "$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json",
            "$bytes = [Convert]::FromBase64String($payload.data)",
            "if ($payload.operation -eq 'protect') {",
            "  $result = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
            "} else {",
            "  $result = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
            "}",
            "[Console]::Out.Write([Convert]::ToBase64String($result))"
        ].join("; ");
        const stdout = execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
            input: JSON.stringify({ operation, data: Buffer.from(input).toString("base64") }),
            encoding: "utf8",
            windowsHide: true,
            timeout: 15000,
            maxBuffer: MAX_BACKUP_BYTES * 2
        }).trim();
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(stdout)) throw codedError("Windows DPAPI returned an invalid result.", "DPAPI_FAILED");
        return Buffer.from(stdout, "base64");
    }
    return {
        protect: (value) => transform("protect", value),
        unprotect: (value) => transform("unprotect", value)
    };
}

function validateBackup(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw codedError("Profile backup must be a JSON object.", "VALIDATION_ERROR");
    if (value.schemaVersion !== FORMAT_VERSION) throw codedError("Unsupported Trust5 profile backup version.", "VALIDATION_ERROR");
    if (!value.preferences || typeof value.preferences !== "object" || Array.isArray(value.preferences)) throw codedError("Profile backup is missing preferences.", "VALIDATION_ERROR");
    if (!value.apiKeys || typeof value.apiKeys !== "object" || Array.isArray(value.apiKeys)) throw codedError("Profile backup is missing API key records.", "VALIDATION_ERROR");
    const encoded = Buffer.from(JSON.stringify(value), "utf8");
    if (encoded.length > MAX_BACKUP_BYTES) throw codedError("Profile backup exceeds the 50 MB limit.", "BODY_TOO_LARGE");
    return encoded;
}

function createProfileVault(options = {}) {
    const filePath = options.filePath || getVaultPath();
    const protector = options.protector || createDpapiProtector();

    async function ensureDirectory() {
        await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    }

    async function read() {
        let encrypted;
        try {
            encrypted = await fs.readFile(filePath);
        } catch (error) {
            if (error.code === "ENOENT") return null;
            throw codedError("The Trust5 profile vault could not be read; the existing file was not changed.", "VAULT_READ_FAILED");
        }
        try {
            const plaintext = await protector.unprotect(encrypted);
            const parsed = JSON.parse(Buffer.from(plaintext).toString("utf8"));
            if (!parsed || parsed.formatVersion !== FORMAT_VERSION || !parsed.backup) throw new Error("Invalid vault envelope");
            validateBackup(parsed.backup);
            return parsed.backup;
        } catch {
            throw codedError("The Trust5 profile vault could not be decrypted for this Windows user. It was not overwritten.", "VAULT_DECRYPT_FAILED");
        }
    }

    async function write(backup) {
        const payload = validateBackup(backup);
        const envelope = Buffer.from(JSON.stringify({
            formatVersion: FORMAT_VERSION,
            updatedAt: new Date().toISOString(),
            backup: JSON.parse(payload.toString("utf8"))
        }), "utf8");
        const encrypted = await protector.protect(envelope);
        if (!Buffer.isBuffer(encrypted) || !encrypted.length) throw codedError("The secure vault did not produce encrypted data.", "DPAPI_FAILED");
        await ensureDirectory();
        const temporary = filePath + ".tmp";
        try {
            await fs.writeFile(temporary, encrypted, { flag: "w", mode: 0o600 });
            await fs.rename(temporary, filePath);
        } catch (error) {
            await fs.rm(temporary, { force: true }).catch(() => {});
            throw codedError("The encrypted profile backup could not be saved.", "VAULT_WRITE_FAILED");
        }
        return { saved: true, encrypted: true, encryption: "Windows DPAPI CurrentUser", bytes: encrypted.length, updatedAt: JSON.parse(envelope.toString("utf8")).updatedAt };
    }

    async function status() {
        try {
            const stat = await fs.stat(filePath);
            return { exists: true, encrypted: true, bytes: stat.size, updatedAt: stat.mtime.toISOString(), encryption: "Windows DPAPI CurrentUser" };
        } catch (error) {
            if (error.code === "ENOENT") return { exists: false, encrypted: true, encryption: "Windows DPAPI CurrentUser" };
            throw error;
        }
    }

    return { read, write, status };
}

module.exports = { MAX_BACKUP_BYTES, FORMAT_VERSION, createDpapiProtector, createProfileVault, validateBackup };
