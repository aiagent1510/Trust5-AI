// Scanner pipeline: discover -> extract -> identify -> dedupe -> optional
// validate. Key values never appear in the returned summary or in logs.

import { readFileSync } from "node:fs";
import { decodeBuffer } from "./encoding.js";
import { discoverFiles, MAX_FILE_BYTES } from "./discover.js";
import { extractCandidates, collectUnmatchedTokens } from "./patterns.js";
import { identifyWithKunji } from "./identify.js";
import { validateCandidates, MAX_PER_PROVIDER_PER_SCAN } from "./validate.js";
import { defaultRoots, isConsentGranted } from "./consent.js";
import { createLogger } from "./log.js";
import { hashKey, normalizeProviderName } from "../../vault/src/vault.mjs";

export class ConsentRequiredError extends Error {
  constructor(root) {
    super("Consent is required before scanning this root.");
    this.name = "ConsentRequiredError";
    this.code = "consent_required";
    this.root = root;
  }
}

function normalizeRequestedProviders(validate) {
  if (validate === true) return { enabled: true, set: null };
  if (typeof validate === "string" && validate.trim()) {
    const list = validate.split(/[,\s]+/).map(normalizeProviderName).filter(Boolean);
    return { enabled: list.length > 0, set: new Set(list) };
  }
  if (Array.isArray(validate)) {
    const list = validate.map(normalizeProviderName).filter(Boolean);
    return { enabled: list.length > 0, set: new Set(list) };
  }
  if (validate && typeof validate === "object" && Array.isArray(validate.providers)) {
    const list = validate.providers.map(normalizeProviderName).filter(Boolean);
    return { enabled: list.length > 0, set: new Set(list) };
  }
  return { enabled: false, set: null };
}

/**
 * Run one scan. The vault must already be open and unlocked.
 * All IO is injectable for focused Node tests.
 */
export async function runScan({
  vault,
  dataDir,
  roots,
  env = process.env,
  platform = process.platform,
  validate = false,
  fetchImpl = globalThis.fetch,
  sleep,
  now = Date.now,
  discover = discoverFiles,
  readFile = readFileSync,
  kunji = null,
  logger = createLogger({ dataDir }),
  maxFileBytes = MAX_FILE_BYTES,
  maxPerProvider = MAX_PER_PROVIDER_PER_SCAN,
} = {}) {
  if (!vault) throw new Error("A vault is required.");
  const rootList = (Array.isArray(roots) && roots.length
    ? roots.map((r) => (typeof r === "string" ? r : r && r.root)).filter(Boolean)
    : defaultRoots({ env, platform, dataDir }).map((r) => r.root));

  for (const root of rootList) {
    if (!isConsentGranted({ dataDir, root, env, platform, vault })) {
      throw new ConsentRequiredError(root);
    }
  }

  const warnings = [];
  const warnOnce = (code) => {
    const text = String(code || "warning");
    if (!warnings.includes(text)) warnings.push(text);
    logger.warn?.("scanner", "warning", { code: text });
  };

  logger.info?.("scanner", "scan_start", { roots: rootList.length });
  const found = discover({ roots: rootList, maxFileBytes });
  for (const err of found.rootErrors || []) {
    logger.warn?.("scanner", "root_unreadable", { root: err.root, code: err.code });
  }

  const candidates = new Map();
  const unmatched = [];
  let filesRead = 0;
  let skippedLocked = 0;
  let skippedReadErrors = 0;

  const addCandidate = (candidate, sourcePath, atIso) => {
    const provider = normalizeProviderName(candidate.provider);
    if (!provider) return;
    const hash = hashKey(candidate.value);
    const key = `${provider}|${hash}`;
    const existing = candidates.get(key);
    if (!existing) {
      candidates.set(key, {
        provider,
        hash,
        value: candidate.value,
        firstSeenPath: sourcePath,
        firstSeenAt: atIso,
        lastSeenPath: sourcePath,
        lastSeenAt: atIso,
        lowConfidence: !!candidate.lowConfidence,
      });
      return;
    }
    existing.lastSeenPath = sourcePath;
    existing.lastSeenAt = atIso;
    if (!candidate.lowConfidence) existing.lowConfidence = false;
  };

  for (const file of found.files) {
    let buf;
    try {
      buf = readFile(file.path);
    } catch (e) {
      const code = String((e && e.code) || "");
      if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
        skippedLocked += 1;
        logger.warn?.("scanner", "file_skipped_busy", { path: file.path, code });
      } else {
        skippedReadErrors += 1;
        logger.warn?.("scanner", "file_skipped_error", { path: file.path, code: code || "ERR" });
      }
      continue;
    }
    filesRead += 1;
    const { text } = decodeBuffer(buf);
    const matches = extractCandidates(text);
    const ranges = matches.map((m) => ({ start: m.index, end: m.index + m.value.length }));
    const atIso = new Date(typeof now === "function" ? now() : Date.now()).toISOString();
    for (const match of matches) addCandidate(match, file.path, atIso);
    for (const token of collectUnmatchedTokens(text, ranges)) {
      unmatched.push({ ...token, sourcePath: file.path });
    }
  }

  // Stage 3 — Kunji is optional. Without it, warn once and continue regex-only.
  const identified = await identifyWithKunji(unmatched, { kunji, warn: warnOnce });
  for (const candidate of identified) {
    const atIso = new Date(typeof now === "function" ? now() : Date.now()).toISOString();
    addCandidate(candidate, candidate.sourcePath || "kunji", atIso);
  }

  // Stage 4 — save deduped keys into the encrypted vault.
  let vaultSaved = 0;
  for (const entry of candidates.values()) {
    const res = vault.saveProvider({
      provider: entry.provider,
      value: entry.value,
      path: entry.lastSeenPath,
      firstSeenPath: entry.firstSeenPath,
      firstSeenAt: entry.firstSeenAt,
      lowConfidence: entry.lowConfidence,
      at: entry.lastSeenAt,
    });
    entry.id = res.id;
    entry.created = res.created;
    vaultSaved += 1;
    logger.info?.("scanner", "key_saved", {
      provider: entry.provider,
      key_hash: entry.hash.slice(0, 8),
      path: entry.lastSeenPath,
      created: res.created,
      low_confidence: entry.lowConfidence,
    });
  }

  // Optional validation. Default is off.
  const wanted = normalizeRequestedProviders(validate);
  const validation = { enabled: wanted.enabled, validated: 0, failed: 0, skipped: 0, rateLimited: 0, unsupported: 0 };
  if (wanted.enabled) {
    const items = [...candidates.values()].filter((e) => !wanted.set || wanted.set.has(e.provider));
    const results = await validateCandidates(
      items.map((e) => ({ provider: e.provider, value: e.value, id: e.id, hash: e.hash })),
      { fetchImpl, sleep, now, maxPerProvider },
    );
    const byId = new Map(items.map((e) => [e.id, e]));
    for (const r of results) {
      const entry = byId.get(r.item.id) || r.item;
      if (r.skipped) {
        validation.skipped += 1;
        continue;
      }
      if (r.ok) {
        vault.setValidation(entry.id, {
          validatedAt: r.validatedAt,
          identity: r.identity,
          scopes: r.scopes,
          validationError: null,
        });
        validation.validated += 1;
        logger.info?.("scanner", "key_validated", {
          provider: r.provider,
          key_hash: entry.hash.slice(0, 8),
          status: r.status,
        });
      } else {
        vault.setValidation(entry.id, { validationError: r.validationError });
        if (r.status === 429) validation.rateLimited += 1;
        if (r.validationError === "unsupported_provider") validation.unsupported += 1;
        validation.failed += 1;
        logger.warn?.("scanner", "key_validation_failed", {
          provider: r.provider,
          key_hash: entry.hash.slice(0, 8),
          status: r.status,
          validation_error: r.validationError,
        });
      }
    }
  }

  const detected = vault.listProviders();
  const lowConfidence = detected.filter((p) => p.low_confidence);
  const highConfidence = detected.filter((p) => !p.low_confidence);

  logger.info?.("scanner", "scan_done", {
    files_read: filesRead,
    files_discovered: found.files.length,
    keys_found: candidates.size,
    keys_saved: vaultSaved,
    low_confidence: lowConfidence.length,
  });

  return {
    ok: true,
    filesRead,
    filesDiscovered: found.files.length,
    skippedLarge: found.skippedLarge.length,
    skippedSymlinks: found.skippedSymlinks.length,
    skippedLocked,
    skippedReadErrors,
    skippedDirs: found.skippedDirs.length,
    permissionErrors: found.permissionErrors.length,
    rootErrors: found.rootErrors,
    warnings,
    scanned: candidates.size,
    vaultSaved,
    detected,
    lowConfidence,
    highConfidence,
    validation,
    summary: {
      filesDiscovered: found.files.length,
      filesRead,
      keysFound: candidates.size,
      keysSaved: vaultSaved,
      lowConfidence: lowConfidence.length,
    },
  };
}
