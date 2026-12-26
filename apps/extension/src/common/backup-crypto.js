// Encrypted full backup. The plain "Export everything" file holds every key
// and prompt in clear text; this wraps the same payload in AES-256-GCM with a
// key derived from a passphrase by PBKDF2-SHA256. Only WebCrypto is used, so
// the options page and node tests share the same code.
//
// Envelope shape (all binary fields are base64):
//   { tool: "trust5-encrypted-backup", version: 1, kdf: "PBKDF2-SHA256",
//     iterations, salt, iv, ciphertext, exportedAt }
// The tool + version are also bound as additional authenticated data, so a
// tampered header fails to decrypt.

export const ENCRYPTED_BACKUP_TOOL = "trust5-encrypted-backup";
export const ENCRYPTED_BACKUP_VERSION = 1;
export const BACKUP_KDF = "PBKDF2-SHA256";
export const BACKUP_KDF_ITERATIONS = 250000;
export const MIN_PASSPHRASE_LENGTH = 8;

function toBase64(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromBase64(text) {
  const bin = atob(String(text || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function aad() {
  return new TextEncoder().encode(`${ENCRYPTED_BACKUP_TOOL}:v${ENCRYPTED_BACKUP_VERSION}`);
}

async function deriveKey(passphrase, salt, iterations, usage, subtle) {
  const base = await subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

/** True when `obj` looks like an encrypted backup envelope. */
export function isEncryptedBackup(obj) {
  return !!obj && typeof obj === "object" && obj.tool === ENCRYPTED_BACKUP_TOOL;
}

/**
 * Encrypt a backup payload (any JSON value) with a passphrase.
 * Returns the envelope object, ready to JSON.stringify into a file.
 */
export async function encryptBackup(payload, passphrase, { iterations = BACKUP_KDF_ITERATIONS, subtle = globalThis.crypto?.subtle } = {}) {
  const pass = String(passphrase || "");
  if (pass.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`);
  }
  if (!subtle) throw new Error("This browser has no WebCrypto support");
  if (!Number.isInteger(iterations) || iterations < 10000) throw new Error("Iteration count is too low");
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pass, salt, iterations, "encrypt", subtle);
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const cipher = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad() }, key, plain);
  return {
    tool: ENCRYPTED_BACKUP_TOOL,
    version: ENCRYPTED_BACKUP_VERSION,
    kdf: BACKUP_KDF,
    iterations,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(cipher)),
    exportedAt: new Date().toISOString(),
  };
}

/**
 * Decrypt an envelope made by encryptBackup. Throws a clear error on a wrong
 * passphrase, a changed file, or an unknown envelope.
 */
export async function decryptBackup(envelope, passphrase, { subtle = globalThis.crypto?.subtle } = {}) {
  if (!isEncryptedBackup(envelope) || envelope.version !== ENCRYPTED_BACKUP_VERSION) {
    throw new Error("This is not a Trust5 encrypted backup");
  }
  if (envelope.kdf !== BACKUP_KDF) throw new Error("Unsupported backup key derivation");
  const iterations = Number(envelope.iterations);
  if (!Number.isInteger(iterations) || iterations < 10000 || iterations > 5000000) {
    throw new Error("Backup has an invalid iteration count");
  }
  if (!subtle) throw new Error("This browser has no WebCrypto support");
  let salt, iv, cipher;
  try {
    salt = fromBase64(envelope.salt);
    iv = fromBase64(envelope.iv);
    cipher = fromBase64(envelope.ciphertext);
  } catch {
    throw new Error("Backup file is damaged");
  }
  if (salt.length !== 16 || iv.length !== 12) throw new Error("Backup file is damaged");
  const key = await deriveKey(String(passphrase || ""), salt, iterations, "decrypt", subtle);
  let plain;
  try {
    plain = await subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad() }, key, cipher);
  } catch {
    throw new Error("Wrong passphrase or the backup file was changed");
  }
  try {
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error("Decrypted backup is not valid JSON");
  }
}
