// Vault key protection.
//
// The vault key is 32 random bytes. On Windows it is sealed with DPAPI
// (CryptProtectData, CurrentUser scope) through the built-in .NET ProtectedData
// class, so only the same Windows user profile can unprotect it. On non-Windows
// systems (tests and local development) the key is stored raw in a file with
// owner-only permissions. No API key ever goes into key.bin.

import { chmodSync, constants as fsConstants, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync as removeFile, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { openSync, closeSync, unlinkSync } from "node:fs";
import { VaultKeyUnavailableError, VaultInputError } from "./errors.mjs";

export const VAULT_KEY_BYTES = 32;

function runWindowsDpapi(mode, payload, exec = execFileSync) {
  const helper = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$mode='${mode}'
$bytes=[Convert]::FromBase64String($env:TRUST5_VAULT_KEY_PAYLOAD)
if($mode -eq 'protect'){$out=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)}
else{$out=[System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)}
[Console]::Out.Write([Convert]::ToBase64String($out))`;
  let output;
  try {
    output = exec(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(helper, "utf16le").toString("base64")],
      {
        timeout: 15000,
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 256 * 1024,
        env: { ...process.env, TRUST5_VAULT_KEY_PAYLOAD: Buffer.from(payload).toString("base64") },
      },
    );
  } catch (e) {
    throw new VaultKeyUnavailableError(e);
  }
  const text = String(output || "").trim();
  if (!text) throw new VaultKeyUnavailableError(new Error("DPAPI returned no data"));
  return Buffer.from(text, "base64");
}

/** Seal a 32-byte vault key. Returns the bytes written to key.bin. */
export function protectKey(key, { platform = process.platform, exec = execFileSync } = {}) {
  const buf = Buffer.from(key);
  if (buf.length !== VAULT_KEY_BYTES) throw new VaultInputError("The vault key must be 32 bytes.");
  if (platform === "win32") return runWindowsDpapi("protect", buf, exec);
  return buf;
}

/** Open a sealed key and return the 32-byte key. */
export function unprotectKey(blob, { platform = process.platform, exec = execFileSync } = {}) {
  const buf = Buffer.from(blob || []);
  if (!buf.length) throw new VaultKeyUnavailableError(new Error("empty key file"));
  let key;
  if (platform === "win32") {
    key = runWindowsDpapi("unprotect", buf, exec);
  } else {
    key = buf;
  }
  if (key.length !== VAULT_KEY_BYTES) {
    throw new VaultKeyUnavailableError(new Error("key length is not 32 bytes"));
  }
  return key;
}

/**
 * Load key.bin or create it on first run.
 * Returns { key: Buffer, created: boolean }.
 * A damaged or profile-mismatched key throws VaultKeyUnavailableError.
 */
export function loadOrCreateKey(keyPath, {
  platform = process.platform,
  exec = execFileSync,
  generate = () => randomBytes(VAULT_KEY_BYTES),
} = {}) {
  if (!keyPath) throw new VaultInputError("A key path is needed.");
  if (existsSync(keyPath)) {
    let blob;
    try {
      blob = readFileSync(keyPath);
    } catch (e) {
      throw new VaultKeyUnavailableError(e);
    }
    return { key: unprotectKey(blob, { platform, exec }), created: false };
  }
  const key = Buffer.from(generate());
  if (key.length !== VAULT_KEY_BYTES) throw new VaultKeyUnavailableError(new Error("generated key is not 32 bytes"));
  const sealed = protectKey(key, { platform, exec });
  const tmp = `${keyPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  let created = false;
  try {
    mkdirSync(keyPath.replace(/[\\/][^\\/]+$/, ""), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, sealed, { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* Windows ignores POSIX modes */ }
    // Atomic first-writer-wins. A second process that races here reads the
    // winner's key instead of overwriting it.
    try {
      linkSync(tmp, keyPath);
      created = true;
    } catch (e) {
      if (e && e.code === "EEXIST") {
        created = false;
      } else {
        try {
          copyFileSync(tmp, keyPath, fsConstants.COPYFILE_EXCL);
          created = true;
        } catch (e2) {
          if (e2 && e2.code === "EEXIST") created = false;
          else throw e2;
        }
      }
    }
  } catch (e) {
    try { removeFile(tmp); } catch { /* ignore */ }
    throw e;
  } finally {
    try { removeFile(tmp); } catch { /* ignore */ }
  }
  if (!created) {
    const blob = readFileSync(keyPath);
    return { key: unprotectKey(blob, { platform, exec }), created: false };
  }
  return { key, created: true };
}

/** Best-effort exclusive file probe used by tests. */
export function canWriteFile(filePath) {
  let fd;
  try {
    fd = openSync(filePath, "a");
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}
