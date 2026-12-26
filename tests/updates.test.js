import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  DEFAULT_UPDATE_FEED,
  parseVersion,
  compareVersions,
  isNewerVersion,
  normalizeChannel,
  normalizeRelease,
  normalizeReleases,
  selectUpdate,
  cleanSha256,
  sha256Hex,
  formatBytes,
  isZip,
  bytesToBase64,
  base64ToBytes,
  updateFeedUrl,
  HELPER_SETUP_URL,
  TRUST5_RELEASES_URL,
  UPDATE_CHECK_MINUTES,
  UPDATE_OPEN_CHECK_MS,
  updateNotification,
} from "../src/common/updates.js";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

test("updates: semver order handles stable, prerelease and build metadata", () => {
  assert.equal(parseVersion("v0.12.0").major, 0);
  assert.equal(parseVersion("0.12"), null);
  assert.equal(compareVersions("0.11.0", "0.11.0"), 0);
  assert.equal(compareVersions("0.12.0", "0.11.9"), 1);
  assert.equal(compareVersions("1.0.0", "0.99.99"), 1);
  assert.equal(compareVersions("1.0.0-beta.2", "1.0.0-beta.10"), -1);
  assert.equal(compareVersions("1.0.0-beta", "1.0.0"), -1);
  assert.equal(compareVersions("1.0.0+build.5", "1.0.0"), 0);
  assert.equal(compareVersions("nonsense", "1.0.0"), 0);
  assert.equal(isNewerVersion("0.12.0", "0.11.0"), true);
  assert.equal(isNewerVersion("0.11.0", "0.11.0"), false);
  assert.equal(isNewerVersion("0.10.9", "0.11.0"), false);
  assert.equal(isNewerVersion("bad", "0.11.0"), false);
});

test("updates: channel normalizes unknown values to stable", () => {
  assert.equal(normalizeChannel("stable"), "stable");
  assert.equal(normalizeChannel("beta"), "beta");
  assert.equal(normalizeChannel("nightly"), "stable");
  assert.equal(normalizeChannel(""), "stable");
  assert.equal(normalizeChannel(undefined), "stable");
});

test("updates: GitHub release shape becomes a verified extension update", () => {
  const r = normalizeRelease({
    url: "https://api.github.com/repos/aiagent1510/Trust5-AI/releases/123456",
    tag_name: "v0.12.0",
    name: "Trust5 0.12.0",
    prerelease: false,
    draft: false,
    body: "Faster page watch\nClearer update notes",
    published_at: "2026-12-19T08:00:00Z",
    assets: [
      { name: "trust5-companion-0.12.0.zip", size: 900, digest: "sha256:" + HASH_B, browser_download_url: "https://example.test/companion.zip" },
      { name: "trust5-extension-0.12.0.zip", size: 1234, digest: "sha256:" + HASH_A, browser_download_url: "https://example.test/trust5-extension-0.12.0.zip" },
    ],
  });
  assert.equal(r.version, "0.12.0");
  assert.equal(r.channel, "stable");
  assert.equal(r.fileName, "trust5-extension-0.12.0.zip");
  assert.equal(r.sha256, HASH_A);
  assert.equal(r.size, 1234);
  assert.equal(r.notes, "Faster page watch\nClearer update notes");
  assert.equal(r.url, "https://example.test/trust5-extension-0.12.0.zip");
});

test("updates: native feed resolves relative links and refuses missing checksums", () => {
  const feed = {
    schema: "trust5.update-feed.v1",
    releases: [
      { version: "0.12.0", channel: "stable", url: "files/trust5.zip", sha256: HASH_A, size: 50, notes: "New" },
      { version: "0.13.0", channel: "stable", url: "files/nohash.zip" },
      { version: "0.13.1", channel: "stable", url: "files/companion.zip", sha256: HASH_B, component: "companion" },
    ],
  };
  const list = normalizeReleases(feed, { component: "extension", feedUrl: "http://127.0.0.1:9999/updates/feed.json" });
  assert.equal(list.length, 1);
  assert.equal(list[0].version, "0.12.0");
  assert.equal(list[0].url, "http://127.0.0.1:9999/updates/files/trust5.zip");
  assert.equal(list[0].fileName, "trust5-extension-0.12.0.zip");
});

test("updates: bad URLs, bad digests and prerelease channels are handled", () => {
  assert.equal(normalizeRelease({ version: "1.0.0", url: "ftp://x/y.zip", sha256: HASH_A }), null);
  assert.equal(normalizeRelease({ version: "1.0.0", url: "https://x/y.zip", sha256: "not-a-hash" }), null);
  assert.equal(normalizeRelease({ version: "1.0.0", url: "https://x/y.zip", sha256: HASH_A }).channel, "stable");
  assert.equal(normalizeRelease({ version: "1.0.0-beta.1", url: "https://x/y.zip", sha256: HASH_A }).channel, "beta");
  assert.equal(normalizeRelease({ version: "1.0.0-beta.1", channel: "beta", url: "https://x/y.zip", sha256: HASH_A }).channel, "beta");
});

test("updates: stable channel ignores beta, beta channel takes the newer prerelease", () => {
  const releases = [
    { version: "0.12.0", channel: "stable", url: "https://x/stable-12.zip", sha256: HASH_A, size: 10 },
    { version: "0.13.0-beta.1", channel: "beta", url: "https://x/beta-13.zip", sha256: HASH_B, size: 11 },
    { version: "0.11.1", channel: "stable", url: "https://x/stable-111.zip", sha256: HASH_A, size: 9 },
  ];
  const stable = selectUpdate({ releases, currentVersion: "0.11.0", channel: "stable" });
  assert.equal(stable.version, "0.12.0");
  assert.equal(stable.channel, "stable");
  const beta = selectUpdate({ releases, currentVersion: "0.11.0", channel: "beta" });
  assert.equal(beta.version, "0.13.0-beta.1");
  assert.equal(beta.channel, "beta");
  const upToDate = selectUpdate({ releases, currentVersion: "0.12.0", channel: "stable" });
  assert.equal(upToDate, null);
});

test("updates: beta channel still prefers a newer stable release", () => {
  const releases = [
    { version: "0.12.0", channel: "stable", url: "https://x/stable.zip", sha256: HASH_A },
    { version: "0.12.0-beta.2", channel: "beta", url: "https://x/beta.zip", sha256: HASH_B },
  ];
  const picked = selectUpdate({ releases, currentVersion: "0.11.0", channel: "beta" });
  assert.equal(picked.version, "0.12.0");
  assert.equal(picked.channel, "stable");
});

test("updates: SHA-256 check matches Node crypto and cleans digest prefixes", async () => {
  const bytes = new TextEncoder().encode("trust5 update package");
  const expected = createHash("sha256").update(bytes).digest("hex");
  assert.equal(await sha256Hex(bytes), expected);
  assert.equal(cleanSha256("sha256:" + expected.toUpperCase()), expected);
  assert.equal(cleanSha256("nope"), "");
  assert.equal(await sha256Hex(bytes) === cleanSha256("sha256:" + expected), true);
});

test("updates: base64 round-trip keeps arbitrary bytes, ZIP header check works", () => {
  const bytes = new Uint8Array(70000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
  assert.equal(isZip(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])), true);
  assert.equal(isZip(new Uint8Array([0x50, 0x4b, 0x05, 0x06])), false);
  assert.equal(isZip(new Uint8Array([1, 2, 3, 4])), false);
});

test("updates: size wording", () => {
  assert.equal(formatBytes(0), "Available from release");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MB");
});

test("updates: helper Setup download points at the latest GitHub Release asset", () => {
  assert.equal(TRUST5_RELEASES_URL, "https://github.com/aiagent1510/Trust5-AI/releases/latest");
  assert.equal(HELPER_SETUP_URL, "https://github.com/aiagent1510/Trust5-AI/releases/latest/download/Trust5-Setup.exe");
});

test("updates: checks run every ten minutes and when the panel opens after five quiet minutes", () => {
  assert.equal(UPDATE_CHECK_MINUTES, 10);
  assert.equal(UPDATE_OPEN_CHECK_MS, 5 * 60 * 1000);
});

test("updates: desktop notice names the installed and the new version", () => {
  const n = updateNotification("1.8.0", "1.7.0");
  assert.equal(n.id, "trust5-update-1.8.0");
  assert.equal(n.title, "Trust5 1.8.0 is available");
  assert.match(n.message, /You have v1\.7\.0\./);
  assert.match(n.message, /click Update to get v1\.8\.0/);
});

test("updates: feed URL uses the official HTTPS feed unless a safe override is set", () => {
  assert.equal(updateFeedUrl({}), DEFAULT_UPDATE_FEED);
  assert.equal(updateFeedUrl({ feedUrl: "https://updates.example.test/feed.json" }), "https://updates.example.test/feed.json");
  assert.equal(updateFeedUrl({ feedUrl: "http://127.0.0.1:8080/feed.json" }), "http://127.0.0.1:8080/feed.json");
  assert.equal(updateFeedUrl({ feedUrl: "http://example.test/feed.json" }), DEFAULT_UPDATE_FEED);
  assert.equal(updateFeedUrl({ feedUrl: "file:///etc/passwd" }), DEFAULT_UPDATE_FEED);
});
