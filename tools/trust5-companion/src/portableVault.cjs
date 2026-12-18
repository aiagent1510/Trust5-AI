const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const MAGIC = "TRUST5PORTABLEVAULT1";
function codedError(message, code = "VAULT_ERROR") { const error = new Error(message); error.code = code; return error; }
function derive(passphrase, salt) { return crypto.scryptSync(String(passphrase), salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }); }
function encryptObject(value, passphrase) {
    if (String(passphrase || "").length < 12) throw codedError("Portable vault passphrase must be at least 12 characters.", "VALIDATION_ERROR");
    const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), cipher = crypto.createCipheriv("aes-256-gcm", derive(passphrase, salt), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return { format: MAGIC, kdf: "scrypt", salt: salt.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}
function decryptObject(blob, passphrase) {
    if (blob?.format !== MAGIC) throw codedError("Unsupported portable Trust5 vault format.", "VAULT_DECRYPT_FAILED");
    try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", derive(passphrase, Buffer.from(blob.salt, "base64")), Buffer.from(blob.iv, "base64"));
        decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
        return JSON.parse(Buffer.concat([decipher.update(Buffer.from(blob.data, "base64")), decipher.final()]).toString("utf8"));
    } catch { throw codedError("Portable vault passphrase is incorrect or the vault is damaged.", "VAULT_DECRYPT_FAILED"); }
}
function createPortableVault(options = {}) {
    const filePath = options.filePath || path.join(process.env.TRUST5_DATA_DIR || path.join(os.homedir(), ".trust5-companion"), "provider.vault.json");
    let passphrase = options.passphrase || "";
    return {
        setPassphrase(value) { if (!value) { passphrase = ""; return; } if (String(value).length < 12) throw codedError("Portable vault passphrase must be at least 12 characters.", "VALIDATION_ERROR"); passphrase = String(value); },
        isUnlocked() { return !!passphrase; },
        async read() { if (!passphrase) throw codedError("Unlock the portable provider vault first.", "VAULT_LOCKED"); try { return decryptObject(JSON.parse(await fs.readFile(filePath, "utf8")), passphrase); } catch (error) { if (error.code === "ENOENT") return {}; throw error; } },
        async write(value) { if (!passphrase) throw codedError("Unlock the portable provider vault first.", "VAULT_LOCKED"); const blob = encryptObject(value, passphrase); await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 }); const temp = filePath + ".tmp"; await fs.writeFile(temp, JSON.stringify(blob), { mode: 0o600 }); await fs.rename(temp, filePath); return { saved: true, encrypted: true, format: MAGIC }; },
        async exportEncrypted() { return fs.readFile(filePath, "utf8"); },
        async importEncrypted(serialized) { if (!passphrase) throw codedError("Unlock the portable provider vault first.", "VAULT_LOCKED"); const parsed = JSON.parse(serialized); decryptObject(parsed, passphrase); await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 }); await fs.writeFile(filePath, JSON.stringify(parsed), { mode: 0o600 }); return { restored: true, encrypted: true }; },
        async status() { try { const stat = await fs.stat(filePath); return { exists: true, encrypted: true, bytes: stat.size, updatedAt: stat.mtime.toISOString(), unlocked: !!passphrase, encryption: "AES-256-GCM with scrypt" }; } catch (error) { if (error.code === "ENOENT") return { exists: false, encrypted: true, unlocked: !!passphrase, encryption: "AES-256-GCM with scrypt" }; throw error; } }
    };
}
module.exports = { MAGIC, encryptObject, decryptObject, createPortableVault };
