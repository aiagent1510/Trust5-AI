// Signed Trust5 release manifest. One signed document lists every component
// (desktop, companion, cli, llama, chrome-extension, backend, models) with version,
// channel, compatibility, notes, URL, size, SHA-256, artifact signature and
// publish date. Ed25519 signs the canonical JSON (sorted keys).

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { cleanSha256, compareVersions, isNewerVersion, normalizeChannel, parseVersion, verifyArtifactSignature } from "../../service/updater/core.mjs";

export const MANIFEST_SCHEMA_VERSION = 1;
export const RELEASE_CHANNELS = Object.freeze(["stable", "beta", "dev"]);
export const COMPONENTS = Object.freeze(["desktop", "companion", "cli", "llama", "chrome-extension", "backend", "models"]);

export class ManifestError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function canonicalManifest(manifest) {
  const copy = { ...manifest };
  delete copy.signature;
  delete copy.signatureAlgorithm;
  return canonical(copy);
}

export function generateSigningKeyPair() {
  return generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

export function validateReleaseEntry(entry) {
  const errors = [];
  if (!entry || typeof entry !== "object") return ["Release entry must be an object."];
  if (!COMPONENTS.includes(entry.component)) errors.push(`Unknown component "${entry.component}".`);
  if (!parseVersion(entry.version)) errors.push("Version must look like 1.2.3.");
  if (!RELEASE_CHANNELS.includes(entry.channel)) errors.push("Channel must be stable, beta or dev.");
  if (entry.minVersion && !parseVersion(entry.minVersion)) errors.push("minVersion must look like 1.2.3.");
  if (!entry.releaseNotes || typeof entry.releaseNotes !== "string") errors.push("releaseNotes is required.");
  if (!entry.url || !/^https?:\/\//i.test(String(entry.url))) errors.push("A download URL is required.");
  if (!Number.isFinite(Number(entry.size)) || Number(entry.size) <= 0) errors.push("File size is required.");
  if (!cleanSha256(entry.sha256)) errors.push("A valid SHA-256 checksum is required.");
  if (!entry.signature || typeof entry.signature !== "string") errors.push("An artifact signature is required.");
  if (!entry.publishedAt || Number.isNaN(Date.parse(entry.publishedAt))) errors.push("A valid publishedAt date is required.");
  return errors;
}

export function validateManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object") return ["Manifest must be an object."];
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) errors.push(`Unsupported manifest schema ${manifest.schemaVersion}.`);
  if (!RELEASE_CHANNELS.includes(manifest.channel)) errors.push("Manifest channel is not valid.");
  if (!Array.isArray(manifest.releases) || !manifest.releases.length) errors.push("Manifest has no releases.");
  const ids = new Set();
  for (const entry of manifest.releases || []) {
    for (const e of validateReleaseEntry(entry)) errors.push(`${entry?.component || "release"}: ${e}`);
    const id = `${entry.component}@${entry.version}@${entry.channel}`;
    if (ids.has(id)) errors.push(`Duplicate release ${id}.`);
    ids.add(id);
  }
  return errors;
}

export function signManifest(manifest, privateKeyPem) {
  const errors = validateManifest(manifest);
  if (errors.length) throw new ManifestError("invalid_manifest", errors.join(" "));
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") throw new ManifestError("bad_key", "The signing key must be Ed25519.");
  const body = canonicalManifest(manifest);
  const signature = cryptoSign(null, Buffer.from(body, "utf8"), key).toString("base64");
  return { ...manifest, signatureAlgorithm: "ed25519", signature };
}

export function verifyManifest(manifest, publicKeyPem) {
  if (!manifest || typeof manifest !== "object") return { ok: false, error: "Manifest is not an object." };
  const errors = validateManifest(manifest);
  if (errors.length) return { ok: false, error: errors.join(" ") };
  if (!manifest.signature) return { ok: false, error: "The manifest is not signed." };
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") return { ok: false, error: "The public key must be Ed25519." };
    const sig = Buffer.from(String(manifest.signature), "base64");
    const ok = cryptoVerify(null, Buffer.from(canonicalManifest(manifest), "utf8"), key, sig);
    return ok ? { ok: true, manifest } : { ok: false, error: "The manifest signature is not valid." };
  } catch (e) {
    return { ok: false, error: `The manifest signature could not be checked: ${e.message || e}` };
  }
}

/** Select the newest compatible release for one component on a channel. */
export function selectComponentRelease({ manifest, component, installedVersion = "0.0.0", channel = "stable" }) {
  const wantChannel = normalizeChannel(channel === "dev" ? "beta" : channel);
  const allowBeta = channel !== "stable";
  const releases = (manifest?.releases || []).filter((r) => r.component === component && (allowBeta || r.channel === "stable"));
  const compatible = releases
    .filter((r) => (allowBeta ? ["stable", "beta", "dev"].includes(r.channel) : r.channel === "stable"))
    .filter((r) => !r.minVersion || compareVersions(installedVersion, r.minVersion) >= 0);
  compatible.sort((a, b) => compareVersions(b.version, a.version));
  const newest = compatible[0] || null;
  if (!newest) return null;
  if (!isNewerVersion(newest.version, installedVersion)) return null;
  return newest;
}

export function allAvailableUpdates({ manifest, installed = {}, channel = "stable" }) {
  const updates = [];
  for (const component of COMPONENTS) {
    const current = installed[component] || "0.0.0";
    const rel = selectComponentRelease({ manifest, component, installedVersion: current, channel });
    if (rel) updates.push({ ...rel, installedVersion: current });
  }
  return updates;
}

/** Stable releases are immutable: refuse to build or publish over one. */
export function assertReleaseAllowed({ existingReleases = [], component, version, channel = "stable" }) {
  const clean = String(version || "").replace(/^v/i, "");
  if (!parseVersion(clean)) throw new ManifestError("bad_version", "Version must look like 1.2.3.");
  if (!RELEASE_CHANNELS.includes(channel)) throw new ManifestError("bad_channel", "Channel must be stable, beta or dev.");
  for (const r of existingReleases) {
    if (r.component !== component || r.version !== clean) continue;
    if (r.channel === "stable" || channel === "stable") {
      throw new ManifestError("immutable_release", `Release ${component} ${clean} already exists. Stable releases cannot be overwritten.`);
    }
  }
  if (channel === "stable" && /-/.test(clean)) throw new ManifestError("bad_channel", "A prerelease version cannot use the stable channel.");
  return true;
}

/** Verify one release artifact's bytes against its checksum and signature. */
export function verifyReleaseArtifact(entry, bytes, publicKeyPem) {
  if (!entry || !bytes) return { ok: false, error: "Artifact data is missing." };
  const want = cleanSha256(entry.sha256);
  if (!want) return { ok: false, error: "The release has no valid SHA-256." };
  const { createHash } = requireCrypto();
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== want) return { ok: false, error: "Checksum check failed. The download was changed or incomplete." };
  if (publicKeyPem) {
    const sigOk = verifyArtifactSignature(bytes, entry.signature, publicKeyPem);
    if (!sigOk) return { ok: false, error: "Signature check failed. The download was not signed by Trust5." };
  } else if (!entry.signature) {
    return { ok: false, error: "The release has no signature." };
  }
  return { ok: true, sha256: actual };
}

import { createHash as nodeCreateHash } from "node:crypto";
function requireCrypto() {
  return { createHash: nodeCreateHash };
}

export function buildManifest({ channel = "stable", releases = [], generatedAt = new Date().toISOString() } = {}) {
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    channel,
    generatedAt,
    releases: releases.map((r) => ({
      component: r.component,
      version: String(r.version || "").replace(/^v/i, ""),
      channel: r.channel || channel,
      minVersion: r.minVersion || "0.0.0",
      compatibility: r.compatibility || {},
      releaseNotes: r.releaseNotes || "",
      url: r.url,
      size: Number(r.size) || 0,
      sha256: cleanSha256(r.sha256),
      signature: r.signature || "",
      publishedAt: r.publishedAt || generatedAt,
      fileName: r.fileName || "",
    })),
  };
}
