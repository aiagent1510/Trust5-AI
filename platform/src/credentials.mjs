// Secure credential storage. On Windows each value is encrypted with Windows
// DPAPI (CurrentUser scope) before it touches disk. Other platforms use an
// owner-only file (mode 0600) for local development and tests. Secrets are
// never returned by list(), never written to logs and never included in errors.

import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";

export const DPAPI_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$mode = $env:TRUST5_DPAPI_MODE
$payload = $env:TRUST5_DPAPI_PAYLOAD
if ($mode -eq 'protect') {
  $bytes = [Convert]::FromBase64String($payload)
  $out = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Convert]::ToBase64String($out))
} elseif ($mode -eq 'unprotect') {
  $bytes = [Convert]::FromBase64String($payload)
  $out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Convert]::ToBase64String($out))
} else { throw 'Unknown DPAPI mode.' }
`;

export function redactSecret(value) {
  const s = String(value == null ? "" : value);
  if (!s) return "";
  if (s.length <= 8) return "••••";
  return `${s.slice(0, 3)}••••${s.slice(-4)}`;
}

export function maskSecret(value) {
  const s = String(value == null ? "" : value);
  if (!s) return "";
  if (s.length <= 10) return "••••••";
  return `••••${s.slice(-4)}`;
}

function runWindowsDpapi(mode, value, exec = execFileSync) {
  const helper = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$mode='${mode}'
$payload=$env:TRUST5_DPAPI_PAYLOAD
$bytes=[Convert]::FromBase64String($payload)
if($mode -eq 'protect'){$out=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)}
else{$out=[System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)}
[Console]::Out.Write([Convert]::ToBase64String($out))`;
  const output = exec("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(helper, "utf16le").toString("base64")], {
    timeout: 10000, encoding: "utf8", windowsHide: true, maxBuffer: 256 * 1024,
    env: { ...process.env, TRUST5_DPAPI_PAYLOAD: Buffer.from(String(value), "utf8").toString("base64") },
  });
  const text = String(output || "").trim();
  if (!text) throw new Error("Windows credential protection returned no data.");
  return Buffer.from(text, "base64").toString("utf8");
}

export function windowsProtector(exec = execFileSync) {
  return {
    scheme: "dpapi-current-user",
    protect: (plain) => runWindowsDpapi("protect", plain, exec),
    unprotect: (cipher) => runWindowsDpapi("unprotect", cipher, exec),
  };
}

export function fileProtector() {
  // Used only outside Windows. The file is owner-read/write only.
  return {
    scheme: "file-owner-only",
    protect: (plain) => Buffer.from(String(plain), "utf8").toString("base64"),
    unprotect: (cipher) => Buffer.from(String(cipher), "base64").toString("utf8"),
  };
}

function keyId(providerId) {
  return String(providerId || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "_").slice(0, 80) || "provider";
}

function fingerprint(secret) {
  return createHash("sha256").update(String(secret)).digest("hex").slice(0, 16);
}

export class CredentialError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Create a credential store.
 * options: dataDir, platform, protector, exec
 */
export function createCredentialStore({ dataDir, platform = process.platform, protector, exec = execFileSync } = {}) {
  if (!dataDir) throw new CredentialError("bad_config", "Credential storage needs a data folder.");
  const filePath = join(dataDir, "credentials.json");
  const prot = protector || (platform === "win32" ? windowsProtector(exec) : fileProtector());

  function readAll() {
    if (!existsSync(filePath)) return { version: 1, scheme: prot.scheme, records: {} };
    let raw;
    try { raw = JSON.parse(readFileSync(filePath, "utf8")); } catch { throw new CredentialError("corrupt", "The credential file could not be read."); }
    if (!raw || typeof raw !== "object" || !raw.records) return { version: 1, scheme: prot.scheme, records: {} };
    return raw;
  }

  function writeAll(data) {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, scheme: prot.scheme, records: data.records }, null, 2), { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* Windows ignores POSIX mode */ }
    renameSync(tmp, filePath);
  }

  return {
    filePath,
    scheme: prot.scheme,
    set(providerId, secret, meta = {}) {
      const id = keyId(providerId);
      const value = String(secret == null ? "" : secret);
      if (!value) throw new CredentialError("empty", "The secret is empty.");
      if (value.length > 8192) throw new CredentialError("too_long", "The secret is too long.");
      let cipher;
      try { cipher = prot.protect(value); } catch { throw new CredentialError("protect_failed", "Windows could not protect the secret."); }
      const data = readAll();
      data.records[id] = {
        cipher,
        meta: { ...meta, updatedAt: new Date().toISOString() },
        mask: maskSecret(value),
        fingerprint: fingerprint(value),
      };
      writeAll(data);
      return { id, mask: data.records[id].mask, fingerprint: data.records[id].fingerprint };
    },
    get(providerId) {
      const rec = readAll().records[keyId(providerId)];
      if (!rec) return "";
      try { return prot.unprotect(rec.cipher); } catch { throw new CredentialError("unprotect_failed", "The secret could not be unlocked on this Windows account."); }
    },
    has(providerId) {
      return !!readAll().records[keyId(providerId)];
    },
    list() {
      const records = readAll().records;
      return Object.entries(records).map(([id, rec]) => ({
        id,
        mask: rec.mask || "••••",
        fingerprint: rec.fingerprint || "",
        ...rec.meta,
        secret: undefined,
      }));
    },
    remove(providerId) {
      const data = readAll();
      const id = keyId(providerId);
      if (!data.records[id]) return false;
      delete data.records[id];
      writeAll(data);
      return true;
    },
    // Export for encrypted profile backup is intentionally not provided here.
    // Use the Companion's encrypted vault export for backups.
  };
}
