// Typed vault errors. User-facing messages are defined here so the scanner,
// bridge and desktop shell show the same wording for each failure.

export class VaultError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = "VaultError";
    this.code = code;
    if (cause) this.cause = cause;
  }
}

export class VaultKeyUnavailableError extends VaultError {
  constructor(cause) {
    super("vault_key_unavailable", "Vault key unavailable — re-scan required", cause);
    this.name = "VaultKeyUnavailableError";
  }
}

export class VaultCorruptError extends VaultError {
  constructor(cause) {
    super("vault_corrupt", "Vault damaged — reset?", cause);
    this.name = "VaultCorruptError";
  }
}

export class VaultNewerVersionError extends VaultError {
  constructor(found, current) {
    super("vault_newer_version", "Vault created by newer version — update TrustFive Agent.", { found, current });
    this.name = "VaultNewerVersionError";
  }
}

export class VaultLockTimeoutError extends VaultError {
  constructor(lockPath) {
    super("vault_lock_timeout", "Vault is busy. Close other TrustFive windows and retry.", { lockPath });
    this.name = "VaultLockTimeoutError";
  }
}

export class VaultDiskFullError extends VaultError {
  constructor(cause) {
    super("vault_disk_full", "Disk full — free space and retry", cause);
    this.name = "VaultDiskFullError";
  }
}

export class VaultInputError extends VaultError {
  constructor(message) {
    super("vault_invalid_input", message);
    this.name = "VaultInputError";
  }
}
