#!/usr/bin/env node
// Release helper for the Trust5 platform pipeline.
//   node platform/scripts/release.mjs checksums <dir-or-file> [...]
//   node platform/scripts/release.mjs sign-artifact --key <private.pem> --file <artifact>
//   node platform/scripts/release.mjs manifest --in <release.json> --out <manifest.json> [--key <private.pem>]
//   node platform/scripts/release.mjs keygen --private <private.pem> --public <public.pem>
//   node platform/scripts/release.mjs verify --manifest <manifest.json> --public-key <public.pem>
//   node platform/scripts/release.mjs check-release --manifest <manifest.json> --component desktop --version 0.32.0 --channel stable
//   node platform/scripts/release.mjs metadata --dir <artifacts> --component <name> --version <v> --channel <c>
//       --url <download-url> --notes <file> [--min-version <v>] --key <private.pem> --out <manifest.json>
import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { buildManifest, generateSigningKeyPair, signManifest, verifyManifest, assertReleaseAllowed, COMPONENTS } from "../src/release-manifest.mjs";

const args = process.argv.slice(2);
const cmd = args[0];
function flag(name, fallback = "") {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}
function sha256(buf) { return createHash("sha256").update(buf).digest("hex"); }
function walk(path) {
  const st = statSync(path);
  if (!st.isDirectory()) return [path];
  const out = [];
  for (const name of readdirSync(path)) {
    const full = join(path, name);
    if (statSync(full).isDirectory()) out.push(...walk(full)); else out.push(full);
  }
  return out;
}

if (cmd === "checksums") {
  const targets = args.slice(1);
  if (!targets.length) { console.error("Give one or more files or folders."); process.exit(1); }
  for (const file of targets.flatMap(walk)) console.log(`${sha256(readFileSync(file))}  ${basename(file)}`);
} else if (cmd === "sign-artifact") {
  const key = readFileSync(flag("--key"), "utf8");
  const file = flag("--file");
  const sig = cryptoSign(null, readFileSync(file), createPrivateKey(key)).toString("base64");
  console.log(sig);
} else if (cmd === "keygen") {
  const pair = generateSigningKeyPair();
  if (flag("--private")) writeFileSync(flag("--private"), pair.privateKey, { mode: 0o600 });
  if (flag("--public")) writeFileSync(flag("--public"), pair.publicKey);
  const pub = createPublicKey(pair.privateKey).export({ type: "spki", format: "pem" });
  console.log(`Ed25519 key pair created. Public key:\n${pub}`);
} else if (cmd === "manifest") {
  const input = JSON.parse(readFileSync(flag("--in"), "utf8"));
  const out = flag("--out");
  let manifest = buildManifest({ channel: input.channel || "stable", releases: input.releases || [], generatedAt: input.generatedAt });
  if (flag("--key")) manifest = signManifest(manifest, readFileSync(flag("--key"), "utf8"));
  const text = JSON.stringify(manifest, null, 2);
  if (out) { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, text); console.log(`Wrote ${out} (${manifest.releases.length} releases, ${manifest.signature ? "signed" : "unsigned"}).`); }
  else console.log(text);
} else if (cmd === "verify") {
  const manifest = JSON.parse(readFileSync(flag("--manifest"), "utf8"));
  const res = verifyManifest(manifest, readFileSync(flag("--public-key"), "utf8"));
  if (!res.ok) { console.error("Manifest refused: " + res.error); process.exit(1); }
  console.log(`Manifest OK (${manifest.releases.length} releases, channel ${manifest.channel}).`);
} else if (cmd === "check-release") {
  const manifest = JSON.parse(readFileSync(flag("--manifest"), "utf8"));
  try {
    assertReleaseAllowed({ existingReleases: manifest.releases || [], component: flag("--component"), version: flag("--version"), channel: flag("--channel", "stable") });
    console.log("Release is allowed. No existing stable release will be overwritten.");
  } catch (e) { console.error(e.message); process.exit(1); }
} else if (cmd === "metadata") {
  const file = flag("--file") || args[1];
  const bytes = readFileSync(file);
  const notes = flag("--notes") ? readFileSync(flag("--notes"), "utf8").slice(0, 20000) : "";
  const entry = {
    component: flag("--component"), version: flag("--version").replace(/^v/, ""), channel: flag("--channel", "stable"),
    minVersion: flag("--min-version", "0.0.0"), compatibility: { os: ["win32"] },
    releaseNotes: notes || `Trust5 ${flag("--component")} ${flag("--version")}`,
    url: flag("--url"), size: bytes.length, sha256: sha256(bytes),
    signature: cryptoSign(null, bytes, createPrivateKey(readFileSync(flag("--key"), "utf8"))).toString("base64"),
    publishedAt: new Date().toISOString(), fileName: basename(file),
  };
  console.log(JSON.stringify(entry, null, 2));
} else if (cmd === "verify-artifacts") {
  const manifest = JSON.parse(readFileSync(flag("--manifest"), "utf8"));
  const result = verifyManifest(manifest, readFileSync(flag("--public-key"), "utf8"));
  if (!result.ok) { console.error("Manifest refused: " + result.error); process.exit(1); }
  const dir = flag("--dir");
  const { verifyReleaseArtifact } = await import("../src/release-manifest.mjs");
  const pub = readFileSync(flag("--public-key"), "utf8");
  let bad = 0;
  for (const r of manifest.releases) {
    const p = join(dir, r.fileName || "");
    if (!r.fileName || !p.endsWith(".zip")) continue;
    try {
      const check = verifyReleaseArtifact(r, readFileSync(p), pub);
      console.log(`${check.ok ? "OK  " : "FAIL"} ${r.component} ${r.version}: ${check.ok ? check.sha256.slice(0, 16) + "…" : check.error}`);
      if (!check.ok) bad++;
    } catch (e) { console.log(`FAIL ${r.component} ${r.version}: ${e.message}`); bad++; }
  }
  process.exit(bad ? 1 : 0);
} else {
  console.log("Trust5 release helper. Commands: checksums, sign-artifact, keygen, manifest, verify, check-release, metadata, verify-artifacts.");
  console.log("Components: " + COMPONENTS.join(", "));
  if (cmd) process.exitCode = 1;
}
