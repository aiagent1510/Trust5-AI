// Machine key for the shared Trust5 vault.
//
// The shared vault (vault.json) is encrypted with a random passphrase. The
// passphrase is never shown to the user and never stored in plain text on
// Windows: it is sealed with Windows DPAPI (CurrentUser scope) in vault.key.
// On other systems (tests and local Linux development) the key file is
// owner-only and base64 encoded, the same fallback the desktop credential
// store uses. No API key is written to vault.key, only the random passphrase.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";

const execFileAsync = promisify(execFile);

export const VAULT_KEY_FILE = "vault.key";

function runWindowsDpapi(mode, value, exec = execFileSync) {
  const helper = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$mode='${mode}'
$payload=$env.TRUST5_VAULT_KEY_PAYLOAD
$bytes=[Convert]::FromBase64String($payload)
if($mode -eq 'protect'){$out=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)}
else{$out=[System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)}
[Console]::Out.Write([Convert]::ToBase64String($out))`;
  const output = exec("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(helper, "utf16le").toString("base64")], {
    timeout: 10000,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 256 * 1024,
    env: { ...process.env, TRUST5_VAULT_KEY_PAYLOAD: Buffer.from(String(value), "utf8").toString("base64") },
  });
  const text = String(output || "").trim();
  if (!text) throw new Error("Windows vault key protection returned no data.");
  return Buffer.from(text, "base64").toString("utf8");
}

async function runWindowsDpapiAsync(mode, value, exec = execFileAsync) {
  const helper = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$mode='${mode}'
$payload=$env.TRUST5_VAULT_KEY_PAYLOAD
$bytes=[Convert]::FromBase64String($payload)
if($mode -eq 'protect'){$out=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)}
else{$out=[System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)}
[Console]::Out.Write([Convert]::ToBase64String($out))`;
  const res = await exec("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(helper, "utf16le").toString("base64")], {
    timeout: 15000,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 256 * 1024,
    env: { ...process.env, TRUST5_VAULT_KEY_PAYLOAD: Buffer.from(String(value), "utf8").toString("base64") },
    killSignal: "SIGKILL",
  });
  const text = String((res && res.stdout) || res || "").trim();
  if (!text) throw new Error("Windows vault key protection returned no data.");
  return Buffer.from(text, "base64").toString("utf8");
}

async function protectVaultPassphraseAsync(passphrase, { platform = process.platform, exec = execFileAsync } = {}) {
  const plain = String(passphrase || "");
  if (plain.length < 32) throw new Error("The vault passphrase is too short.");
  if (platform === "win32") {
    return { scheme: "dpapi-current-user", data: await runWindowsDpapiAsync("protect", plain, exec) };
  }
  return { scheme: "file-owner-only", data: Buffer.from(plain, "utf8").toString("base64") };
}

export function protectVaultPassphrase(passphrase, { platform = process.platform, exec = execFileSync } = {}) {
  const plain = String(passphrase || "");
  if (plain.length < 32) throw new Error("The vault passphrase is too short.");
  if (platform === "win32") {
    return { scheme: "dpapi-current-user", data: runWindowsDpapi("protect", plain, exec) };
  }
  return { scheme: "file-owner-only", data: Buffer.from(plain, "utf8").toString("base64") };
}

export function unprotectVaultPassphrase(record, { platform = process.platform, exec = execFileSync } = {}) {
  if (!record || typeof record !== "object" || typeof record.data !== "string") throw new Error("The vault key file is damaged.");
  const scheme = String(record.scheme || "");
  if (scheme === "dpapi-current-user") {
    if (platform !== "win32") throw new Error("The vault key needs Windows DPAPI.");
    return runWindowsDpapi("unprotect", record.data, exec);
  }
  if (scheme === "file-owner-only") return Buffer.from(record.data, "base64").toString("utf8");
  throw new Error("The vault key scheme is not supported.");
}

export function saveVaultKey(dataDir, passphrase, opts = {}) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const protectedKey = protectVaultPassphrase(passphrase, opts);
  const keyPath = join(dataDir, VAULT_KEY_FILE);
  const tmp = `${keyPath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ v: 1, ...protectedKey }), { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* Windows ignores POSIX modes */ }
  renameSync(tmp, keyPath);
  return keyPath;
}

export function readVaultKey(dataDir, opts = {}) {
  const keyPath = join(dataDir, VAULT_KEY_FILE);
  if (!existsSync(keyPath)) return { exists: false, passphrase: "" };
  let record;
  try { record = JSON.parse(readFileSync(keyPath, "utf8")); } catch { return { exists: true, passphrase: "" }; }
  try {
    return { exists: true, passphrase: unprotectVaultPassphrase(record, opts) };
  } catch {
    return { exists: true, passphrase: "" };
  }
}

/**
 * Create or unlock the shared vault with the machine key.
 * Existing passphrase-only vaults are left locked and untouched.
 * Returns { ok, created, unlocked, locked }.
 */
export const AUTO_VAULT_MARKER = "vault.auto";

/** Move a broken automatic vault and key aside so no data is overwritten. */
function backupBrokenVaultFiles(vaultPath, keyPath, now) {
  let stamp;
  try { stamp = new Date(now()).toISOString().replace(/[:.]/g, "-"); } catch { stamp = String(now()); }
  const vaultBackup = `${vaultPath}.broken-${stamp}`;
  const keyBackup = `${keyPath}.broken-${stamp}`;
  let movedVault = false;
  let movedKey = false;
  try {
    if (existsSync(vaultPath)) { renameSync(vaultPath, vaultBackup); movedVault = true; }
    if (existsSync(keyPath)) { renameSync(keyPath, keyBackup); movedKey = true; }
    return { ok: true, files: [...(movedVault ? [vaultBackup] : []), ...(movedKey ? [keyBackup] : [])] };
  } catch {
    try { if (movedKey) renameSync(keyBackup, keyPath); } catch { /* best effort */ }
    try { if (movedVault) renameSync(vaultBackup, vaultPath); } catch { /* best effort */ }
    return { ok: false, files: [] };
  }
}

/**
 * Same as autoUnlockVault, but never blocks the event loop. The helper calls
 * this after it starts listening, so Windows PowerShell (DPAPI) startup time
 * or antivirus delays cannot hold back the /health check.
 *
 * An automatic vault whose key cannot be opened (for example a key made by
 * another Windows user or computer, or after a password reset) is backed up
 * and replaced with a new vault, so the helper does not stay locked forever.
 * A passphrase-only vault is still left locked and untouched.
 */
export async function autoUnlockVaultAsync(vault, dataDir, {
  platform = process.platform,
  exec = execFileAsync,
  generate = () => randomBytes(32).toString("hex"),
  now = () => Date.now(),
} = {}) {
  const vaultPath = vault.path || join(dataDir, "vault.json");
  const keyPath = join(dataDir, VAULT_KEY_FILE);
  const markerPath = join(dataDir, AUTO_VAULT_MARKER);
  let needRecovery = false;
  if (vault.exists) {
    if (!vault.locked) return { ok: true, created: false, unlocked: true, locked: false };
    const keyExists = existsSync(keyPath);
    let passphrase = "";
    if (keyExists) {
      try {
        const record = JSON.parse(readFileSync(keyPath, "utf8"));
        const scheme = String((record && record.scheme) || "");
        if (scheme === "dpapi-current-user") {
          if (platform === "win32") passphrase = await runWindowsDpapiAsync("unprotect", record.data, exec);
        } else if (scheme === "file-owner-only") {
          passphrase = Buffer.from(record.data, "base64").toString("utf8");
        }
      } catch {
        passphrase = "";
      }
    }
    if (passphrase) {
      try {
        vault.unlock(passphrase);
        return { ok: true, created: false, unlocked: true, locked: false, unlockedAt: now() };
      } catch {
        /* key does not open this vault: recover below */
      }
    }
    // A passphrase-only vault has no key file and no auto marker. Leave it alone.
    if (!keyExists && !existsSync(markerPath)) {
      return { ok: true, created: false, unlocked: false, locked: true };
    }
    needRecovery = true;
  }
  const passphrase = generate();
  // Seal the key before the vault is written. If protection fails, no
  // half-made vault and no missing key file are left behind.
  const protectedKey = await protectVaultPassphraseAsync(passphrase, { platform, exec });
  if (needRecovery) {
    const backup = backupBrokenVaultFiles(vaultPath, keyPath, now);
    if (!backup.ok) return { ok: true, created: false, unlocked: false, locked: true };
  }
  vault.create(passphrase);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const tmp = `${keyPath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ v: 1, ...protectedKey }), { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* Windows ignores POSIX modes */ }
  renameSync(tmp, keyPath);
  try { writeFileSync(markerPath, "auto\n", { mode: 0o600 }); } catch { /* marker is optional */ }
  return {
    ok: true,
    created: true,
    unlocked: true,
    locked: false,
    createdAt: now(),
    ...(needRecovery ? { recovered: true } : {}),
  };
}

export function autoUnlockVault(vault, dataDir, {
  platform = process.platform,
  exec = execFileSync,
  generate = () => randomBytes(32).toString("hex"),
  now = () => Date.now(),
} = {}) {
  if (vault.exists) {
    if (!vault.locked) return { ok: true, created: false, unlocked: true, locked: false };
    const key = readVaultKey(dataDir, { platform, exec });
    if (!key.passphrase) return { ok: true, created: false, unlocked: false, locked: true };
    try {
      vault.unlock(key.passphrase);
      return { ok: true, created: false, unlocked: true, locked: false, unlockedAt: now() };
    } catch {
      return { ok: true, created: false, unlocked: false, locked: true };
    }
  }
  const passphrase = generate();
  vault.create(passphrase);
  saveVaultKey(dataDir, passphrase, { platform, exec });
  return { ok: true, created: true, unlocked: true, locked: false, createdAt: now() };
}
