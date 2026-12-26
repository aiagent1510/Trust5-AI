#!/usr/bin/env node
// Builds the Trust5 release set on Linux or Windows:
//   dist/release/Trust5-Setup-<version>.exe      real NSIS Windows installer
//   dist/release/Trust5-Desktop-<version>.zip
//   dist/release/Trust5-CLI-<version>.zip
//   dist/release/Trust5-Companion-<version>.zip
//   dist/release/Trust5-llama-runtime-<version>.zip
//   dist/release/Trust5-Chrome-Extension-<version>.zip
//   dist/release/Trust5-Backend-<version>.zip
//   dist/release/Trust5-Models-<version>.zip
//   dist/release/manifest.json + release-public-key.pem (signed release manifest)
//   dist/release/SHA256SUMS.txt
//   dist/website/                                website ready for trustfive.co.uk
// Needs: zip, unzip, makensis (or NSISDIR/PATH set), internet for portable Node
// and the llama.cpp runtime. The release private key comes from
// TRUST5_RELEASE_PRIVATE_KEY / TRUST5_RELEASE_PRIVATE_KEY_FILE, or an ephemeral
// key in /tmp when neither is set. A private key is never written into the repo.

import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest, generateSigningKeyPair, signManifest, verifyManifest } from "../src/release-manifest.mjs";
import { buildWebsite, siteReleaseState, scanSiteFolder } from "../src/website.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKSPACE = resolve(ROOT);
const DIST = join(WORKSPACE, "dist");
const BUILD = join(DIST, "build");
const RELEASE = join(DIST, "release");
const INSTALLER_DIR = join(DIST, "installer");
const CACHE = join(tmpdir(), "t5-installer-cache");
const args = process.argv.slice(2);
const skipLlama = args.includes("--skip-llama");
const skipNode = args.includes("--skip-node");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const run = (cmd, a, opts = {}) => execFileSync(cmd, a, { stdio: ["ignore", "pipe", "pipe"], ...opts });
const log = (m) => console.log("· " + m);

function zipDir(dir, out) {
  rmSync(out, { force: true });
  run("zip", ["-qr", "-X", out, "."], { cwd: dir });
  return out;
}

function copyFiltered(src, dst, skip = []) {
  if (!existsSync(src)) return;
  cpSync(src, dst, { recursive: true, filter: (s) => !skip.some((x) => basename(s) === x) });
}

const rootPkg = readJson(join(ROOT, "package.json"));
const manifestJson = readJson(join(ROOT, "manifest.json"));
const compPkg = readJson(join(ROOT, "tools/trust5-companion/package.json"));
const VERSION = rootPkg.version;
const COMPANION_VERSION = compPkg.version;
const EXTENSION_VERSION = manifestJson.version;
log(`Building Trust5 ${VERSION} (Companion ${COMPANION_VERSION}, extension ${EXTENSION_VERSION})`);

rmSync(BUILD, { recursive: true, force: true });
rmSync(RELEASE, { recursive: true, force: true });
rmSync(INSTALLER_DIR, { recursive: true, force: true });
mkdirSync(BUILD, { recursive: true });
mkdirSync(RELEASE, { recursive: true });
mkdirSync(INSTALLER_DIR, { recursive: true });
mkdirSync(CACHE, { recursive: true });

// ── 1. Payload: the app tree the installer and desktop package contain ──
const payload = join(BUILD, "payload");
mkdirSync(payload, { recursive: true });
const topItems = ["manifest.json", "package.json", "LICENSE", "LICENSE-APACHE-2.0", "THIRD_PARTY_NOTICES.md", "START-HERE.txt",
  "Install-Trust5.ps1", "Install-Trust5.cmd", "Start-Trust5.cmd", "Scan-Trust5.cmd", "Trust5-Startup.cmd", "Trust5-Native-Host.cmd",
  "Trust5-Bridge-Host.cmd", "install-bridge.cmd", "Run-Helper-Hidden.vbs", "Run-Scan-Hidden.vbs", ".env.example"];
for (const f of topItems) if (existsSync(join(ROOT, f))) cpSync(join(ROOT, f), join(payload, f));
for (const dir of ["src", "icons", "agent", "service", "docs", "brand"]) copyFiltered(join(ROOT, dir), join(payload, dir), ["node_modules", ".git", "builtin-key.json"]);
copyFiltered(join(ROOT, "platform"), join(payload, "platform"), ["node_modules", "tests", ".git", "site-source"]);
// The extension UI is served by the desktop app from platform/desktop, so it is inside platform already.
mkdirSync(join(payload, "tools/trust5-companion/src"), { recursive: true });
copyFiltered(join(ROOT, "tools/trust5-companion/src"), join(payload, "tools/trust5-companion/src"), ["node_modules", ".git"]);
for (const f of ["package.json", "release-public-key.pem", "Dpapi-Config.ps1"]) {
  if (existsSync(join(ROOT, "tools/trust5-companion", f))) cpSync(join(ROOT, "tools/trust5-companion", f), join(payload, "tools/trust5-companion", f));
}
// Local AI stack: Free-LLM Router (no secrets) and the startup helper.
if (existsSync(join(ROOT, "tools", "start-local-ai.mjs"))) cpSync(join(ROOT, "tools", "start-local-ai.mjs"), join(payload, "tools", "start-local-ai.mjs"));
if (existsSync(join(ROOT, "tools", "free-llm-router"))) copyFiltered(join(ROOT, "tools", "free-llm-router"), join(payload, "tools", "free-llm-router"), ["node_modules", ".git"]);
log("Payload staged: " + payload);

// ── 2. Portable Node for Windows inside the installer ──
let NODE_VERSION = "22.14.0";
try {
  const idxRes = await fetch("https://nodejs.org/dist/index.json", { signal: AbortSignal.timeout(15000) });
  if (idxRes.ok) {
    const list = await idxRes.json();
    const pick = list.find((e) => e && e.lts && Number(String(e.version).replace(/^v/, "").split(".")[0]) >= 22);
    if (pick) NODE_VERSION = String(pick.version).replace(/^v/, "");
  }
} catch (e) {
  log("WARNING: could not read the newest Node.js list; using " + NODE_VERSION);
}
log("Portable Node version: " + NODE_VERSION);
const nodeMarker = join(payload, "runtime/node/node.exe");
if (!skipNode && !existsSync(nodeMarker)) {
  const nodeZipName = `node-v${NODE_VERSION}-win-x64.zip`;
  const nodeZip = join(CACHE, nodeZipName);
  try {
    if (!existsSync(nodeZip)) {
      log(`Downloading portable Node ${NODE_VERSION} win-x64…`);
      run("curl", ["-fsSL", "--retry", "2", "-o", nodeZip, `https://nodejs.org/dist/v${NODE_VERSION}/${nodeZipName}`]);
    }
    if (statSync(nodeZip).size < 10 * 1024 * 1024) throw new Error("Node zip is too small");
    const extracted = join(BUILD, "node-extract");
    rmSync(extracted, { recursive: true, force: true });
    mkdirSync(extracted, { recursive: true });
    run("unzip", ["-q", nodeZip, "-d", extracted]);
    const inner = readdirSync(extracted).map((n) => join(extracted, n)).find((p) => statSync(p).isDirectory());
    mkdirSync(join(payload, "runtime/node"), { recursive: true });
    for (const f of ["node.exe", "LICENSE", "README.md"]) if (existsSync(join(inner, f))) cpSync(join(inner, f), join(payload, "runtime/node", f));
    if (!existsSync(nodeMarker)) throw new Error("node.exe was not found after extraction");
    log(`Portable Node bundled: ${(statSync(nodeMarker).size / 1048576).toFixed(1)} MB`);
  } catch (e) {
    log("WARNING: portable Node could not be bundled (" + String(e.message).split("\n")[0] + "). The installer will download Node on the target PC.");
  }
} else if (existsSync(nodeMarker)) {
  log("Portable Node already staged.");
}

// ── 3. Packages ──
const packages = {};
function pack(name, dir) {
  const out = join(RELEASE, name);
  zipDir(dir, out);
  packages[name] = out;
  log(`${name}: ${(statSync(out).size / 1048576).toFixed(2)} MB`);
}

pack(`Trust5-Desktop-${VERSION}.zip`, payload);

const cliDir = join(BUILD, "cli");
mkdirSync(cliDir, { recursive: true });
copyFiltered(join(ROOT, "platform"), join(cliDir, "platform"), ["node_modules", "tests", ".git", "site-source"]);
copyFiltered(join(ROOT, "service"), join(cliDir, "service"), ["node_modules"]);
cpSync(join(ROOT, "package.json"), join(cliDir, "package.json"));
writeFileSync(join(cliDir, "README-CLI.txt"), "Trust5 CLI\n\nRun with Node 22.5 or newer:\n  node platform/bin/trust5.mjs --help\n\nCommands: status, setup, serve, doctor, wizard, runtime, model, integrations, chat, discover, update.\nThe Windows installer adds the trust5 command to your user PATH.\n");
pack(`Trust5-CLI-${VERSION}.zip`, cliDir);

const compDir = join(BUILD, "companion");
mkdirSync(join(compDir, "src"), { recursive: true });
copyFiltered(join(ROOT, "tools/trust5-companion/src"), join(compDir, "src"), ["node_modules"]);
for (const f of ["package.json", "release-public-key.pem", "Dpapi-Config.ps1", "README.md", "UPDATE-AND-SCAN.md"]) {
  if (existsSync(join(ROOT, "tools/trust5-companion", f))) cpSync(join(ROOT, "tools/trust5-companion", f), join(compDir, f));
}
pack(`Trust5-Companion-${COMPANION_VERSION}.zip`, compDir);

const backendDir = join(BUILD, "backend");
copyFiltered(join(ROOT, "service"), join(backendDir, "service"), ["node_modules"]);
pack(`Trust5-Backend-${VERSION}.zip`, backendDir);

const extDir = join(BUILD, "extension");
mkdirSync(extDir, { recursive: true });
for (const f of ["manifest.json", "icons", "agent", "background.js", "popup.html", "popup.js", "sidepanel.html", "sidepanel.js"]) {
  if (existsSync(join(ROOT, f))) cpSync(join(ROOT, f), join(extDir, f), { recursive: true });
}
// The local router key file is never packaged: it belongs to this computer only.
copyFiltered(join(ROOT, "src"), join(extDir, "src"), ["builtin-key.json"]);
pack(`Trust5-Chrome-Extension-${EXTENSION_VERSION}.zip`, extDir);

const modelsDir = join(BUILD, "models");
mkdirSync(modelsDir, { recursive: true });
writeFileSync(join(modelsDir, "models.json"), JSON.stringify({
  schema: "trust5.model-metadata.v1", generatedAt: new Date().toISOString(),
  defaults: {
    repository: "SoAIHQ/Qwen3.5-4B-GGUF", format: "GGUF", quantization: "Q4_K_M",
    file: "Qwen3.5-4B-Q4_K_M.gguf", sizeBytes: 2783447136,
    sha256: "2ebe6eb67cb92adeffc7073c48dd4e3baf79465ac650793dc751cad2b29cf219",
    quantizationFile: "Qwen3.5-4B-Q8_0.gguf", quantizationSizeBytes: 4610580288,
    quantizationSha256: "5b25856e42534b000b5e06d7cfc10c756931f4dc66a4ca6ef08d835bd233a833",
    visionProjector: { file: "mmproj-Qwen3.5-4B-f16.gguf", sizeBytes: 672423488, sha256: "659b59dd44b73b1cd34af6cc424669484b06dc80f4340adf8ea84ad776eef813" },
    urlBase: "https://huggingface.co/SoAIHQ/Qwen3.5-4B-GGUF/resolve/main/",
  },
}, null, 2));
pack(`Trust5-Models-${VERSION}.zip`, modelsDir);

// llama.cpp Windows CPU runtime package. Try the real release asset; if the
// network blocks it, ship a descriptor zip that names the asset to fetch.
let llamaVersion = "0.0.1";
let llamaNote = "llama.cpp runtime package";
const llamaZipName = `Trust5-llama-runtime-${VERSION}.zip`;
try {
  if (skipLlama) throw new Error("skipped by --skip-llama");
  log("Looking up the latest llama.cpp Windows CPU release…");
  const relRes = await fetch("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=15", { headers: { accept: "application/vnd.github+json", "user-agent": "Trust5-Build" }, signal: AbortSignal.timeout(20000) });
  if (!relRes.ok) throw new Error("GitHub API HTTP " + relRes.status);
  const relList = await relRes.json();
  let rel = null, asset = null;
  for (const r of Array.isArray(relList) ? relList : [relList]) {
    if (!r || r.draft) continue;
    const a = (r.assets || []).find((x) => /^llama-.*win-cpu-x64\.zip$/i.test(x.name));
    if (a && a.digest) { rel = r; asset = a; break; }
  }
  if (!asset) throw new Error("No Windows CPU x64 asset with a digest in the recent llama.cpp releases");
  const tag = String(rel.tag_name || "b0");
  const num = parseInt(String(tag).replace(/[^0-9]/g, ""), 10) || 1;
  if (asset.size > 600 * 1024 * 1024) throw new Error("Asset is larger than the 600 MB build limit");
  const assetPath = join(CACHE, asset.name);
  if (!existsSync(assetPath) || statSync(assetPath).size !== asset.size) {
    log(`Downloading ${asset.name} (${(asset.size / 1048576).toFixed(1)} MB)…`);
    run("curl", ["-fsSL", "--retry", "2", "-o", assetPath, asset.browser_download_url]);
  }
  // Verify the GitHub-published digest when it is present.
  if (asset.digest && /^sha256:/.test(asset.digest)) {
    const want = asset.digest.slice(7).toLowerCase();
    const got = sha256(readFileSync(assetPath));
    if (want !== got) throw new Error("llama.cpp asset digest mismatch");
  }
  cpSync(assetPath, join(RELEASE, llamaZipName));
  // Also ship the runtime inside the installer payload so local AI starts without a second download.
  try {
    const llamaStage = join(payload, "runtime", "llama");
    rmSync(llamaStage, { recursive: true, force: true });
    mkdirSync(llamaStage, { recursive: true });
    run("unzip", ["-q", "-o", assetPath, "-d", llamaStage]);
    let foundServer = "";
    const stack = [llamaStage];
    while (stack.length && !foundServer) {
      const cur = stack.pop();
      for (const ent of readdirSync(cur, { withFileTypes: true })) {
        const full = join(cur, ent.name);
        if (ent.isDirectory()) stack.push(full);
        else if (ent.name.toLowerCase() === "llama-server.exe") foundServer = full;
      }
    }
    if (!foundServer) throw new Error("llama-server.exe was not found in the runtime zip");
    log("Installer payload includes llama.cpp runtime: " + relative(payload, foundServer));
  } catch (e) {
    rmSync(join(payload, "runtime", "llama"), { recursive: true, force: true });
    log("WARNING: llama.cpp runtime was not added to the installer payload (" + String(e.message).split("\n")[0] + "). The Setup wizard will download it.");
  }
  llamaVersion = `0.${Math.min(num, 60000)}.0`;
  llamaNote = `llama.cpp ${tag} Windows x64 CPU runtime (${asset.name}). Trust5 checks SHA-256 before use and picks CUDA or AMD builds on compatible PCs.`;
  packages[llamaZipName] = join(RELEASE, llamaZipName);
  log(`${llamaZipName}: ${(statSync(packages[llamaZipName]).size / 1048576).toFixed(2)} MB (llama.cpp ${tag})`);
} catch (e) {
  log("WARNING: real llama.cpp runtime package was not built (" + String(e.message).split("\n")[0] + "). Building a descriptor package instead.");
  const dir = join(BUILD, "llama");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "LLAMA-RUNTIME.txt"), "Trust5 downloads the official llama.cpp llama-server Windows release from GitHub when the Setup wizard runs, checks the published SHA-256 and installs it into runtime/llama.\nBackends: CPU, NVIDIA CUDA when a supported GPU is found, AMD when available.\nThis package is a descriptor only; it contains no executable.\n");
  const out = join(RELEASE, llamaZipName);
  zipDir(dir, out);
  packages[llamaZipName] = out;
  llamaNote = "llama.cpp runtime descriptor. Trust5 downloads the official llama-server Windows build during setup and verifies its SHA-256.";
  log(`${llamaZipName}: descriptor (${statSync(out).size} bytes)`);
}

// ── 4. Real NSIS Windows installer ──
const nsisExe = join(RELEASE, `Trust5-Setup-${VERSION}.exe`);
const makensis = process.env.MAKENSIS || "/tmp/nsis-root/usr/bin/makensis";
let installerBuilt = false;
try {
  if (!existsSync(makensis)) throw new Error(`makensis not found at ${makensis}. Set MAKENSIS to the makensis binary.`);
  log("Compiling the NSIS installer…");
  const env = { ...process.env };
  if (!env.NSISDIR && existsSync("/tmp/nsis-root/usr/share/nsis")) env.NSISDIR = "/tmp/nsis-root/usr/share/nsis";
  if (!env.PATH.includes("/tmp/nsis-root/usr/bin") && existsSync("/tmp/nsis-root/usr/bin")) env.PATH = `/tmp/nsis-root/usr/bin:${env.PATH}`;
  const script = join(ROOT, "platform/installer/Trust5-Setup.nsi");
  run(makensis, [`-DAppVersion=${VERSION}`, `-DPayloadDir=${payload}`, `-DOutputDir=${RELEASE}`, script], { env, cwd: ROOT });
  // makensis resolves /DPayloadDir relative to the script only when relative; it is absolute here.
  if (!existsSync(nsisExe)) throw new Error("makensis finished but the installer EXE is missing");
  const head = readFileSync(nsisExe).subarray(0, 2).toString("latin1");
  if (head !== "MZ") throw new Error("The built installer does not start with an MZ executable header");
  installerBuilt = true;
  packages[`Trust5-Setup-${VERSION}.exe`] = nsisExe;
  writeFileSync(nsisExe + ".sha256", `${sha256(readFileSync(nsisExe))}  ${basename(nsisExe)}\n`);
  log(`${basename(nsisExe)}: ${(statSync(nsisExe).size / 1048576).toFixed(2)} MB, real Windows PE executable (MZ header)`);
} catch (e) {
  log("WARNING: the NSIS installer EXE was not built: " + String(e.message).split("\n")[0]);
}

// ── 5. Release key, artifact signatures, manifest ──
let privateKeyPem = process.env.TRUST5_RELEASE_PRIVATE_KEY || "";
if (!privateKeyPem && process.env.TRUST5_RELEASE_PRIVATE_KEY_FILE) privateKeyPem = readFileSync(process.env.TRUST5_RELEASE_PRIVATE_KEY_FILE, "utf8");
let keySource = "provided key";
if (!privateKeyPem) {
  const keyDir = join(CACHE, "keys");
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  const keyFile = join(keyDir, "release-ed25519.key");
  if (!existsSync(keyFile)) { const pair = generateSigningKeyPair(); writeFileSync(keyFile, pair.privateKey, { mode: 0o600 }); }
  privateKeyPem = readFileSync(keyFile, "utf8");
  keySource = "ephemeral local key (NOT for production; provide TRUST5_RELEASE_PRIVATE_KEY in CI)";
}
const privateKey = createPrivateKey(privateKeyPem);
const publicKeyPem = createPublicKey(privateKey).export({ type: "spki", format: "pem" });
const publicKeyFile = join(RELEASE, "release-public-key.pem");
writeFileSync(publicKeyFile, publicKeyPem);

const now = new Date().toISOString();
const baseUrl = `https://github.com/aiagent1510/Trust5-AI/releases/download/v${VERSION}/`;
function entry(component, version, file, urlFile, releaseNotes, minVersion = "0.0.0") {
  const p = join(RELEASE, file);
  const bytes = readFileSync(p);
  return {
    component, version, channel: "stable", minVersion, releaseNotes,
    url: baseUrl + (urlFile || file), size: bytes.length, sha256: sha256(bytes),
    signature: cryptoSign(null, bytes, privateKey).toString("base64"), publishedAt: now,
  };
}
const notesCommon = "Trust5 desktop platform release with the 15-step first-run wizard, optional Hugging Face read-only token and custom GGUF models, optional AnythingLLM/Jan/LM Studio/Ollama detection, trustfive.co.uk website files and the Update Centre.";
const releases = [];
if (installerBuilt) releases.push(entry("desktop", VERSION, `Trust5-Setup-${VERSION}.exe`, "", "Windows installer (NSIS, per-user): " + notesCommon, "0.30.0"));
else releases.push(entry("desktop", VERSION, `Trust5-Desktop-${VERSION}.zip`, "", "Desktop app package (installer EXE was not built in this environment): " + notesCommon, "0.30.0"));
releases.push(entry("companion", COMPANION_VERSION, `Trust5-Companion-${COMPANION_VERSION}.zip`, "", "Trust5 Companion package: startup supervision, loopback API, encrypted credentials, health checks.", "1.0.0"));
releases.push(entry("cli", VERSION, `Trust5-CLI-${VERSION}.zip`, "", "Trust5 CLI package with setup, runtime, model, integrations, discovery and update commands.", "0.30.0"));
releases.push(entry("backend", VERSION, `Trust5-Backend-${VERSION}.zip`, "", "Trust5 local backend service package.", "0.30.0"));
releases.push(entry("chrome-extension", EXTENSION_VERSION, `Trust5-Chrome-Extension-${EXTENSION_VERSION}.zip`, "", "Trust5 Chrome extension package. Chrome installs and updates it only through the Chrome Web Store.", "0.30.0"));
releases.push(entry("llama", llamaVersion, llamaZipName, "", llamaNote, "0.0.0"));
releases.push(entry("models", "1.0.0", `Trust5-Models-${VERSION}.zip`, "", "Model metadata: Qwen3.5 4B GGUF Q4_K_M default, Q8_0 option and the vision projector with sizes and SHA-256.", "1.0.0"));

let manifest = signManifest(buildManifest({ channel: "stable", releases, generatedAt: now }), privateKeyPem);
const verified = verifyManifest(manifest, publicKeyPem);
if (!verified.ok) throw new Error("The signed manifest did not verify: " + verified.error);
writeFileSync(join(RELEASE, "manifest.json"), JSON.stringify(manifest, null, 2));

// ── 6. Checksums, release notes, report ──
const checksumLines = [];
for (const [name, p] of Object.entries(packages)) checksumLines.push(`${sha256(readFileSync(p))}  ${name}`);
checksumLines.push(`${sha256(readFileSync(join(RELEASE, "manifest.json")))}  manifest.json`);
checksumLines.push(`${sha256(readFileSync(publicKeyFile))}  release-public-key.pem`);
writeFileSync(join(RELEASE, "SHA256SUMS.txt"), checksumLines.join("\n") + "\n");
writeFileSync(join(RELEASE, `RELEASE-NOTES-${VERSION}.md`),
  `# Trust5 ${VERSION}\n\nPublished: ${now}\nChannel: stable\n\n${notesCommon}\n\n## Components\n\n` +
  releases.map((r) => `- **${r.component}** ${r.version}: ${r.releaseNotes}`).join("\n") +
  `\n\n## Installer\n\n` + (installerBuilt ? `Trust5-Setup-${VERSION}.exe (NSIS). Unsigned in this local build: code signing needs the Trust5 certificate.\n` : "The installer EXE was not built in this environment.\n") +
  `\n## Chrome extension\n\nChrome installs and updates the extension only through the Chrome Web Store. Trust5 never replaces extension files and never claims Chrome updated until Chrome reports it.\n`);

// ── 7. Website build for trustfive.co.uk ──
const siteSource = join(ROOT, "platform/site-source");
const scan = scanSiteFolder(siteSource);
if (scan.problems.length) throw new Error("Website source contains possible secrets: " + scan.problems.join("; "));
const websiteDir = join(DIST, "website");
const siteResult = buildWebsite({ siteDir: siteSource, outDir: websiteDir, manifest, publicKeyPem });
const siteState = siteReleaseState(manifest, { publicKeyPem });
if (!siteState.available) throw new Error("Website release state is not available after build: " + siteState.reason);

const report = {
  version: VERSION, companionVersion: COMPANION_VERSION, extensionVersion: EXTENSION_VERSION, llamaVersion,
  builtAt: now, installerBuilt, installer: installerBuilt ? nsisExe : null,
  packages: Object.fromEntries(Object.entries(packages).map(([n, p]) => [n, { bytes: statSync(p).size, sha256: sha256(readFileSync(p)) }])),
  manifest: { releases: releases.map((r) => ({ component: r.component, version: r.version, url: r.url, size: r.size, sha256: r.sha256 })), verified: verified.ok },
  website: { dir: websiteDir, available: siteState.available, version: siteState.version, installerUrl: siteState.installer?.url || "", filesScanned: scan.checked },
  signing: { keySource, publicKey: publicKeyFile, privateKeyInRepo: false },
  notes: [
    installerBuilt ? "Installer EXE is real (NSIS) but not code-signed in this environment." : "Installer EXE was not built in this environment.",
    "Windows execution of the EXE, PowerShell scripts and tray scripts was not run in this Linux environment.",
    "Chrome extension ZIP is the unpacked source package; the Chrome Web Store listing is the only update path.",
  ],
};
writeFileSync(join(DIST, "release-report.json"), JSON.stringify(report, null, 2));
// Public key copy for the installer/desktop build outputs (never the private key).
writeFileSync(join(INSTALLER_DIR, "release-public-key.pem"), publicKeyPem);
log(`Manifest signed and verified (${releases.length} releases). Website built: ${websiteDir}`);
log(`Release key: ${keySource}`);
log(`Done. Release folder: ${relative(WORKSPACE, RELEASE)}`);
