// Keep provider-card API keys in the Key Vault too, so they appear in the
// vault list and in vault/full backups. Pure array helper (the options page
// saves the result to storage). No keys are written here by the build.

export const VAULT_STORAGE_KEY = "trust5.vault.v1";
export const PROVIDER_KEY_SOURCE = "provider card";

/**
 * Add value to the vault list, or update the matching entry with provider
 * details and the new source. Returns { vault, added, updated, item }.
 */
export function mergeKeyIntoVault(vault, value, meta = {}) {
  const list = Array.isArray(vault) ? vault : [];
  const clean = String(value || "").trim();
  if (!clean) return { vault: list, added: false, updated: false, item: null };
  const providerId = String(meta.providerId || meta.catalogId || "").trim();
  const providerName = String(meta.providerName || "").trim();
  const catalogId = String(meta.catalogId || "").trim();
  const source = String(meta.source || PROVIDER_KEY_SOURCE);
  const existing = list.find((v) => v && v.value === clean);
  if (existing) {
    let updated = false;
    if (providerId && !existing.providerId) {
      existing.providerId = providerId;
      updated = true;
    }
    if (providerName && !existing.providerName) {
      existing.providerName = providerName;
      updated = true;
    }
    if (catalogId && !existing.catalogId) {
      existing.catalogId = catalogId;
      updated = true;
    }
    const sources = Array.isArray(existing.sources) ? existing.sources : [];
    if (source && !sources.includes(source)) {
      existing.sources = [...sources, source];
      updated = true;
    }
    return { vault: list, added: false, updated, item: existing };
  }
  const item = {
    id: meta.id || `vault-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    value: clean,
    providerId,
    providerName,
    catalogId,
    sources: source ? [source] : [],
    addedAt: meta.addedAt || Date.now(),
    lastTest: null,
  };
  list.push(item);
  return { vault: list, added: true, updated: false, item };
}
