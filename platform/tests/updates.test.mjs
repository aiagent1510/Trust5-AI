import test from "node:test";
import assert from "node:assert/strict";
import { createHash, sign as cryptoSign } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildManifest, generateSigningKeyPair, signManifest, verifyManifest, verifyReleaseArtifact,
  selectComponentRelease, allAvailableUpdates, assertReleaseAllowed, validateManifest,
} from "../src/release-manifest.mjs";
import { createUpdateCentre, createFileAdapter } from "../src/update-centre.mjs";
import { buildZip } from "./helpers/fixtures.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const signBytes = (bytes, privateKey) => cryptoSign(null, bytes, privateKey).toString("base64");

function makeRelease(component, version, bytes, privateKey, extra = {}) {
  return {
    component, version, channel: extra.channel || "stable", minVersion: extra.minVersion || "0.0.0",
    compatibility: { os: ["win32"] }, releaseNotes: `Release ${version}`,
    url: `https://github.com/trustfive/trust5/releases/download/v${version}/trust5-${component}-${version}.zip`,
    size: bytes.length, sha256: sha(bytes), signature: signBytes(bytes, privateKey),
    publishedAt: "2026-12-21T10:00:00.000Z", fileName: `trust5-${component}-${version}.zip`, ...extra,
  };
}

test("signed manifest verifies, rejects tampering and lists all components", () => {
  const keys = generateSigningKeyPair();
  const bytes = Buffer.from("artifact bytes");
  const manifest = signManifest(buildManifest({
    channel: "stable",
    releases: [
      makeRelease("desktop", "0.32.0", bytes, keys.privateKey),
      makeRelease("companion", "1.0.3", bytes, keys.privateKey),
    ],
  }), keys.privateKey);
  const ok = verifyManifest(manifest, keys.publicKey);
  assert.equal(ok.ok, true);
  const tampered = JSON.parse(JSON.stringify(manifest));
  tampered.releases[0].sha256 = "0".repeat(64);
  const bad = verifyManifest(tampered, keys.publicKey);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /signature is not valid/);
  const wrongKey = generateSigningKeyPair();
  assert.equal(verifyManifest(manifest, wrongKey.publicKey).ok, false);
  assert.equal(verifyManifest(manifest, "not a key").ok, false);

  // Artifact checksum and signature checks.
  assert.equal(verifyReleaseArtifact(manifest.releases[0], bytes, keys.publicKey).ok, true);
  assert.equal(verifyReleaseArtifact(manifest.releases[0], Buffer.from("changed"), keys.publicKey).ok, false);
  assert.match(verifyReleaseArtifact(manifest.releases[0], Buffer.from("changed"), keys.publicKey).error, /Checksum/);
  const forged = { ...manifest.releases[0], sha256: sha(Buffer.from("changed")) };
  const forgedResult = verifyReleaseArtifact(forged, Buffer.from("changed"), keys.publicKey);
  assert.equal(forgedResult.ok, false);
  assert.match(forgedResult.error, /Signature/);
  assert.equal(validateManifest({ ...manifest, releases: [{ component: "desktop", version: "x" }] }).length > 0, true);
});

test("release selection respects channels, minimum versions and immutable stable releases", () => {
  const keys = generateSigningKeyPair();
  const b = Buffer.from("x");
  const mk = (component, version, extra) => makeRelease(component, version, b, keys.privateKey, extra);
  const manifest = signManifest(buildManifest({ releases: [
    mk("desktop", "0.32.0"),
    mk("desktop", "0.33.0"),
    mk("desktop", "0.34.0-beta.1", { channel: "beta" }),
    mk("companion", "1.1.0", { minVersion: "1.0.0" }),
  ] }), keys.privateKey);
  assert.equal(verifyManifest(manifest, keys.publicKey).ok, true);
  assert.equal(selectComponentRelease({ manifest, component: "desktop", installedVersion: "0.31.1", channel: "stable" }).version, "0.33.0");
  assert.equal(selectComponentRelease({ manifest, component: "desktop", installedVersion: "0.33.0", channel: "stable" }), null);
  assert.equal(selectComponentRelease({ manifest, component: "desktop", installedVersion: "0.33.0", channel: "beta" }).version, "0.34.0-beta.1");
  // Minimum version blocks a component that is too old to update directly.
  assert.equal(selectComponentRelease({ manifest, component: "companion", installedVersion: "0.9.0", channel: "stable" }), null);
  assert.equal(selectComponentRelease({ manifest, component: "companion", installedVersion: "1.0.0", channel: "stable" }).version, "1.1.0");
  const updates = allAvailableUpdates({ manifest, installed: { desktop: "0.31.1", companion: "1.0.2", llama: "b1" }, channel: "stable" });
  assert.deepEqual(updates.map((u) => u.component).sort(), ["companion", "desktop"]);

});

test("stable releases cannot be overwritten; beta and dev channels are separate", () => {
  const existing = [{ component: "desktop", version: "0.33.0", channel: "stable" }];
  assert.throws(() => assertReleaseAllowed({ existingReleases: existing, component: "desktop", version: "v0.33.0", channel: "stable" }), (e) => e.code === "immutable_release");
  assert.throws(() => assertReleaseAllowed({ existingReleases: existing, component: "desktop", version: "0.33.0", channel: "beta" }), (e) => e.code === "immutable_release");
  assert.equal(assertReleaseAllowed({ existingReleases: existing, component: "desktop", version: "0.34.0-beta.1", channel: "beta" }), true);
  assert.equal(assertReleaseAllowed({ existingReleases: existing, component: "companion", version: "1.1.0", channel: "stable" }), true);
  assert.equal(assertReleaseAllowed({ existingReleases: [{ component: "desktop", version: "0.34.0-beta.1", channel: "beta" }], component: "desktop", version: "0.34.0-beta.1", channel: "beta" }), true);
  assert.throws(() => assertReleaseAllowed({ existingReleases: [], component: "desktop", version: "0.34.0-beta.1", channel: "stable" }), (e) => e.code === "bad_channel");
});

async function setupCentre({ updatedZip, healthResults = [true, true], dataDir, appDir } = {}) {
  const keys = generateSigningKeyPair();
  const manifestBytes = buildZip({ "manifest.json": "{}" });
  const releaseBytes = updatedZip;
  const manifest = signManifest(buildManifest({
    channel: "stable",
    releases: [makeRelease("desktop", "0.32.0", releaseBytes, keys.privateKey)],
  }), keys.privateKey);
  const entry = manifest.releases[0];
  const fetchImpl = async (url) => {
    if (String(url).includes("manifest")) return { ok: true, status: 200, json: async () => manifest, text: async () => JSON.stringify(manifest) };
    const body = releaseBytes;
    return { ok: true, status: 200, headers: { get: () => String(body.length) }, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
  };
  let checks = 0;
  const adapter = createFileAdapter({
    component: "desktop", targetDir: appDir, dataDir,
    healthCheck: async () => { const v = healthResults[Math.min(checks, healthResults.length - 1)]; checks++; return v; },
  });
  const centre = createUpdateCentre({
    dataDir, installed: { desktop: "0.31.1", companion: "1.0.2", llama: "b1", "chrome-extension": "0.31.1" },
    manifestUrl: "https://example.com/trust5/manifest.json", publicKey: keys.publicKey, fetchImpl, adapters: { desktop: adapter },
    extensionInfo: { installed: true, version: "0.31.1", pendingUpdate: true },
  });
  return { centre, manifest, entry, keys };
}

test("update centre checks, updates and preserves user data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5upd-"));
  const dataDir = join(dir, "data");
  const appDir = join(dir, "app");
  mkdirSync(join(appDir, "resources"), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(appDir, "old.txt"), "old");
  writeFileSync(join(dataDir, "user-chat.json"), '{"messages":["keep me"]}');
  const zip = buildZip({ "new.txt": "new", "resources/app.js": "console.log('v2')" });
  const { centre } = await setupCentre({ updatedZip: zip, dataDir, appDir });
  const checked = await centre.check();
  assert.equal(checked.ok, true);
  const status = checked.status;
  assert.equal(status.manifestLoaded, true);
  const desktop = status.components.find((c) => c.component === "desktop");
  assert.equal(desktop.hasUpdate, true);
  assert.equal(desktop.availableVersion, "0.32.0");
  assert.equal(desktop.releaseNotes, "Release 0.32.0");
  const chrome = status.components.find((c) => c.component === "chrome-extension");
  assert.equal(chrome.manageable, false);
  assert.equal(chrome.state, "chrome-waiting-to-update");
  assert.match(chrome.message, /Chrome is waiting to update/);
  assert.equal(status.updates.some((u) => u.component === "chrome-extension"), false, "Chrome extension is never in the updatable list");

  const all = await centre.updateAll();
  assert.equal(all.ok, true);
  assert.deepEqual(all.updated, ["desktop"]);
  assert.equal(all.chrome.manageable, false);
  assert.equal(all.chrome.action, "open-store");
  assert.equal(readFileSync(join(appDir, "new.txt"), "utf8"), "new");
  assert.equal(existsSync(join(appDir, "old.txt")), false);
  assert.equal(readFileSync(join(dataDir, "user-chat.json"), "utf8"), '{"messages":["keep me"]}', "user data must be preserved");
  const after = centre.status();
  assert.equal(after.components.find((c) => c.component === "desktop").installedVersion, "0.32.0");
  assert.equal(after.components.find((c) => c.component === "desktop").hasUpdate, false);
  assert.equal(after.history[0].result, "updated");
  rmSync(dir, { recursive: true, force: true });
});

test("a failed update rolls back automatically to the old files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5upd-"));
  const dataDir = join(dir, "data");
  const appDir = join(dir, "app");
  mkdirSync(appDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(appDir, "old.txt"), "old version");
  const zip = buildZip({ "new.txt": "new version" });
  const { centre } = await setupCentre({ updatedZip: zip, dataDir, appDir, healthResults: [false, true] });
  await centre.check();
  const all = await centre.updateAll();
  assert.equal(all.ok, false);
  assert.equal(all.failed.length, 1);
  assert.equal(all.results[0].rolledBack, true);
  assert.equal(readFileSync(join(appDir, "old.txt"), "utf8"), "old version", "old files restored");
  assert.equal(existsSync(join(appDir, "new.txt")), false, "new files removed");
  const status = centre.status();
  assert.equal(status.components.find((c) => c.component === "desktop").installedVersion, "0.31.1");
  assert.equal(status.history[0].result, "rolled-back");
  rmSync(dir, { recursive: true, force: true });
});

test("bad checksum, bad signature and unsigned/tampered manifest are refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5upd-"));
  const dataDir = join(dir, "data");
  const appDir = join(dir, "app");
  mkdirSync(appDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(appDir, "old.txt"), "old");
  const zip = buildZip({ "new.txt": "new" });
  const { centre, entry, keys } = await setupCentre({ updatedZip: zip, dataDir, appDir });
  await centre.check();
  // Checksum mismatch on the downloaded bytes.
  const badChecksum = { ...entry, sha256: "1".repeat(64) };
  // Inject into the centre state through a fresh manifest check is complex; test verifier directly.
  assert.equal(centre.verifyArtifact("desktop", "0.32.0", zip).ok, true);
  assert.equal(centre.verifyArtifact("desktop", "0.32.0", Buffer.from(zip).fill(0)).ok, false);
  assert.equal(verifyReleaseArtifact(badChecksum, zip, keys.publicKey).ok, false);
  // Fetching a manifest signed by another key fails.
  const other = generateSigningKeyPair();
  const forgedManifest = signManifest({ ...(await centre.manifest()), releases: [{ ...entry, releaseNotes: "tampered" }] }, other.privateKey);
  const forgedCentre = createUpdateCentre({
    dataDir: join(dir, "data2"), installed: {}, manifestUrl: "https://example.com/m.json", publicKey: keys.publicKey,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => forgedManifest }),
  });
  const r = await forgedCentre.check();
  assert.equal(r.ok, false);
  assert.match(r.error, /manifest was refused/);
  assert.equal(forgedCentre.status().updates.length, 0);
  assert.equal(centre.status().updates[0].sha256, entry.sha256);
  rmSync(dir, { recursive: true, force: true });
});

test("update adapters refuse a target folder inside Trust5 user data", () => {
  assert.throws(() => createFileAdapter({ component: "desktop", targetDir: "/data/app", dataDir: "/data" }), /must not overlap/);
});
