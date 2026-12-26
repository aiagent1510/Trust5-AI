// DevAssets adapter.
//
// The build specification names "DevAssets" as the vault interface, but no
// DevAssets binary or package was supplied. This adapter is the stable stub
// interface the scanner and desktop call. It is backed by the local encrypted
// SQLite vault, so swapping in a future DevAssets implementation only changes
// this file.

import { openVault as openSqliteVault, vaultFileStatus, resetVault } from "./vault.mjs";

export class DevAssets {
  constructor(vault, options = {}) {
    this.vault = vault;
    this.options = options;
  }

  /** Save one provider key. Input: { provider, value, path?, lowConfidence?, at? }. */
  saveProvider(input) {
    return this.vault.saveProvider(input);
  }

  /** Masked provider metadata, safe for UI lists. */
  listProviders(options) {
    return this.vault.listProviders(options);
  }

  /** Decrypted provider records: [{ id, provider, apiKey, baseUrl, ... }]. */
  getProviders(options) {
    return this.vault.getProviders(options);
  }

  deleteProvider(idOrProvider) {
    return this.vault.deleteProvider(idOrProvider);
  }

  setValidation(id, result) {
    return this.vault.setValidation(id, result);
  }

  recordConsent(root, granted, at) {
    return this.vault.recordConsent(root, granted, at);
  }

  listConsent() {
    return this.vault.listConsent();
  }

  recordBridgeConnection(extensionId, at) {
    return this.vault.recordBridgeConnection(extensionId, at);
  }

  hasBridgeConnection(extensionId) {
    return this.vault.hasBridgeConnection(extensionId);
  }

  loadProvidersEnv() {
    return this.vault.loadProvidersEnv();
  }

  providerEnvPairs() {
    return this.vault.providerEnvPairs();
  }

  close() {
    this.vault.close();
  }
}

/** Open a DevAssets adapter over the encrypted SQLite vault. */
export function createDevAssets(options = {}) {
  return new DevAssets(openSqliteVault(options), options);
}

export { openSqliteVault as openVault, vaultFileStatus, resetVault };
