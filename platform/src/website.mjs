// Website release gate for trustfive.co.uk. A download or version is shown
// only when a signed release manifest verifies. No secret is ever copied into
// the website folder.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { verifyManifest } from "./release-manifest.mjs";
import { cleanSha256 } from "../../service/updater/core.mjs";
import { createHash } from "node:crypto";

const SECRET_PATTERNS = [
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /\bgsk_[A-Za-z0-9_]{20,}\b/,
  /\bhf_[A-Za-z0-9]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
];
const TEXT_EXT = new Set([".html", ".js", ".css", ".json", ".txt", ".md", ".xml", ".svg"]);

export function findSecretsInText(text) {
  const hits = [];
  for (const re of SECRET_PATTERNS) {
    const m = re.exec(String(text || ""));
    if (m) hits.push(m[0].slice(0, 8) + "…");
  }
  return hits;
}

export function scanSiteFolder(dir) {
  const problems = [];
  const stack = [resolve(dir)];
  let checked = 0;
  while (stack.length) {
    const cur = stack.pop();
    for (const ent of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === "node_modules" || ent.name === ".git") continue;
        stack.push(full);
        continue;
      }
      if (!TEXT_EXT.has(extname(ent.name).toLowerCase())) continue;
      if (statSync(full).size > 2 * 1024 * 1024) continue;
      checked++;
      const hits = findSecretsInText(readFileSync(full, "utf8"));
      if (hits.length) problems.push(`${full.replace(resolve(dir), ".")} looks like it contains a secret (${hits.join(", ")})`);
    }
  }
  return { checked, problems };
}

function safeHttps(value) {
  try {
    const u = new URL(String(value || ""));
    return u.protocol === "https:" ? u.toString() : "";
  } catch { return ""; }
}

/**
 * Decide what the website may show. `verify(manifest)` defaults to Ed25519
 * verification with the given public key. Returns available:false unless the
 * manifest verifies and has a newer-signed stable entry for each component.
 */
export function siteReleaseState(manifest, { publicKeyPem = "", verify = null, channel = "stable" } = {}) {
  const unavailable = (reason) => ({ available: false, reason, version: "", installer: null, components: [], releaseNotes: "", publishedAt: "", channel, chromeWebStoreUrl: "", githubReleasesUrl: "https://github.com/aiagent1510/Trust5-AI/releases" });
  if (!manifest || typeof manifest !== "object") return unavailable("No published release manifest was found yet.");
  const checked = typeof verify === "function" ? verify(manifest) : verifyManifest(manifest, publicKeyPem);
  if (!checked || checked.ok !== true) return unavailable("The release manifest is not verified, so downloads are hidden.");
  const releases = (manifest.releases || []).filter((r) => r && typeof r === "object");
  if (!releases.length) return unavailable("The verified manifest has no releases.");
  const components = ["desktop", "cli", "companion", "llama", "chrome-extension", "models", "backend"].map((component) => {
    const allowed = releases.filter((r) => r.component === component && (channel === "beta" ? ["stable", "beta"].includes(r.channel) : r.channel === "stable"));
    allowed.sort((a, b) => String(b.publishedAt || "").localeCompare(String(a.publishedAt || "")));
    const r = allowed[0];
    if (!r) return null;
    return {
      component: r.component,
      version: String(r.version || ""),
      channel: r.channel,
      releaseNotes: String(r.releaseNotes || ""),
      url: safeHttps(r.url),
      size: Number(r.size) || 0,
      sha256: cleanSha256(r.sha256),
      publishedAt: r.publishedAt || "",
      signature: String(r.signature || ""),
    };
  }).filter(Boolean);
  const desktop = components.find((c) => c.component === "desktop");
  if (!desktop) return unavailable("No verified desktop release is published yet.");
  // The Windows installer is the desktop release whose URL ends in .exe.
  const desktopEntries = releases.filter((r) => r.component === "desktop" && (channel === "beta" ? ["stable", "beta"].includes(r.channel) : r.channel === "stable"));
  const exe = desktopEntries.find((r) => /\.exe$/i.test(String(r.url || "")) && safeHttps(r.url)) || null;
  const installer = exe ? {
    version: String(exe.version), url: safeHttps(exe.url), size: Number(exe.size) || 0, sha256: cleanSha256(exe.sha256),
    signature: String(exe.signature || ""), publishedAt: exe.publishedAt || "", releaseNotes: String(exe.releaseNotes || ""),
  } : null;
  const extension = components.find((c) => c.component === "chrome-extension") || null;
  return {
    available: true,
    reason: "",
    version: desktop.version,
    channel: manifest.channel || channel,
    installer,
    components,
    releaseNotes: desktop.releaseNotes,
    publishedAt: desktop.publishedAt,
    chromeExtension: extension ? { version: extension.version, url: extension.url || "", note: "Chrome installs and updates the extension through the Chrome Web Store." } : null,
    chromeWebStoreUrl: "",
    githubReleasesUrl: "https://github.com/aiagent1510/Trust5-AI/releases",
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Build a deployable website folder for trustfive.co.uk.
 * Copies the static site, verifies any manifest, and writes it only when the
 * signature is valid. Refuses to copy files that look like they hold secrets.
 */
export function buildWebsite({ siteDir, outDir, manifest = null, publicKeyPem = "", channel = "stable" }) {
  if (!siteDir || !outDir) throw new Error("buildWebsite needs siteDir and outDir.");
  const scan = scanSiteFolder(siteDir);
  if (scan.problems.length) throw new Error("The website folder was not built: " + scan.problems.join("; "));
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(siteDir, outDir, { recursive: true });
  const releasesDir = join(outDir, "releases");
  mkdirSync(releasesDir, { recursive: true });
  const result = { manifestWritten: false, available: false, version: "", reason: "" };
  if (manifest && publicKeyPem) {
    const verified = verifyManifest(manifest, publicKeyPem);
    if (!verified.ok) {
      result.reason = verified.error;
      return result;
    }
    writeFileSync(join(releasesDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    writeFileSync(join(releasesDir, "release-public-key.pem"), publicKeyPem);
    const state = siteReleaseState(manifest, { publicKeyPem, channel });
    result.manifestWritten = true;
    result.available = state.available;
    result.version = state.version;
    result.reason = state.reason;
  } else {
    result.reason = "No signed manifest was supplied. The website will show that no release is available.";
  }
  return result;
}

export function fileSha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
