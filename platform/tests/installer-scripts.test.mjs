// Static checks for the Windows installer, tray, Inno Setup script and release
// workflow. Windows scripts cannot run in this Linux test environment; these
// checks guard the wiring and the honest Chrome/update behaviour.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

test("platform installer files are present", () => {
  for (const rel of [
    "platform/installer/Trust5-Setup.ps1",
    "platform/installer/Trust5-Setup.cmd",
    "platform/installer/Trust5-Setup.iss",
    "platform/installer/Trust5-Desktop.cmd",
    "platform/installer/Run-Trust5-Desktop.vbs",
    "platform/installer/Trust5-Tray.ps1",
    "platform/installer/Run-Trust5-Tray.vbs",
    "platform/bin/trust5.mjs",
    "platform/scripts/release.mjs",
    "platform/desktop/index.html",
    "platform/desktop/app.js",
    "platform/desktop/style.css",
    "brand/tokens.css",
    "Trust5-Bridge-Host.cmd",
    "install-bridge.cmd",
    "service/trustfive-bridge.mjs",
    "service/vault-key.mjs",
    "platform/src/shared-vault.mjs",
    ".github/workflows/platform-release.yml",
  ]) assert.equal(existsSync(join(root, rel)), true, `${rel} is missing`);
});

test("Windows setup installs per-user, verifies Node checksum and does not bypass Chrome", () => {
  const ps = read("platform/installer/Trust5-Setup.ps1");
  assert.match(ps, /LOCALAPPDATA/);
  assert.match(ps, /startup-wrapper\\\.mjs/);
  assert.match(ps, /platform\\bin\\trust5\.mjs/);
  assert.match(ps, /Run-Helper-Hidden\.vbs/);
  assert.match(ps, /Run-Trust5-Desktop\.vbs/);
  assert.match(ps, /Run-Trust5-Tray\.vbs/);
  assert.match(ps, /Trust5 Scan\.lnk/);
  assert.match(ps, /SHASUMS256\.txt/);
  assert.match(ps, /Get-FileHash/);
  assert.match(ps, /CurrentVersion\\Run/);
  assert.match(ps, /Chrome does not allow silent extension install/);
  assert.match(ps, /Chrome Web Store/);
  assert.match(ps, /co\.uk\.trustfive\.bridge/, "uninstall removes the Trust5 bridge native host too");
  assert.match(ps, /Trust5-Bridge-Host\.cmd/, "installer copies the bridge launcher");
  assert.doesNotMatch(ps, /RunAs|HKLM:|ExtensionInstallForcelist|ExtensionSettings/i, "no admin or browser policy bypass");
  assert.doesNotMatch(ps, /--load-extension/, "never force-load the extension into Chrome");
  assert.match(ps, /-Uninstall/);
  assert.match(ps, /PurgeData/);
  assert.match(read("platform/installer/Trust5-Tray.ps1"), /NotifyIcon/);
  assert.match(read("platform/installer/Trust5-Tray.ps1"), /Open Trust5/);
});

test("installer setup wires the trust5 command, seeded runtime config and keeps user settings", () => {
  const ps = read("platform/installer/Trust5-Setup.ps1");
  assert.match(ps, /Adding the trust5 command to your user PATH/);
  assert.match(ps, /bin\\trust5\.cmd|Join-Path \$binDir "trust5\.cmd"/);
  assert.match(ps, /SetEnvironmentVariable\("Path", \$newPath, "User"\)/);
  assert.match(ps, /desktop\\platform\.json/);
  assert.match(ps, /if \(-not \(Test-Path -LiteralPath \$seedConfig\)\)/, "never overwrite existing desktop settings");
  assert.match(ps, /installDir = \$bundledLlama/);
  assert.doesNotMatch(ps, /HKLM:/);
  const b = read("platform/scripts/build-installer.mjs");
  assert.match(b, /Trust5-Bridge-Host\.cmd/);
  assert.match(b, /"brand"/);
  assert.match(b, /join\(payload, "runtime", "llama"\)/);
  assert.match(b, /llama-server\.exe/);
  const nsi = read("platform/installer/Trust5-Setup.nsi");
  assert.match(nsi, /RMDir \/r "\$INSTDIR\\bin"/);
});

test("Inno Setup script builds a per-user installer that runs the setup script", () => {
  const iss = read("platform/installer/Trust5-Setup.iss");
  assert.match(iss, /PrivilegesRequired=lowest/);
  assert.match(iss, /DefaultDirName=\{localappdata\}\\Trust5/);
  assert.match(iss, /Trust5-Setup\.ps1/);
  assert.match(iss, /OutputBaseFilename=Trust5-Setup-/);
  assert.match(iss, /UninstallRun/);
});

test("NSIS installer script is a real per-user MUI2 installer and keeps user data on uninstall", () => {
  const nsi = read("platform/installer/Trust5-Setup.nsi");
  assert.match(nsi, /!include "MUI2\.nsh"/);
  assert.match(nsi, /RequestExecutionLevel user/);
  assert.match(nsi, /InstallDir "\$LOCALAPPDATA\\Trust5"/);
  assert.match(nsi, /OutFile "\$\{OutputDir\}\\Trust5-Setup-\$\{AppVersion\}\.exe"/);
  assert.match(nsi, /File \/r "\$\{PayloadDir\}\\\*\.\*"/);
  assert.match(nsi, /Trust5-Setup\.ps1" -InstallDir "\$INSTDIR" -SourceDir "\$INSTDIR"/);
  assert.match(nsi, /CreateShortCut "\$SMPROGRAMS\\Trust5\.lnk"/);
  assert.match(nsi, /CreateShortCut "\$DESKTOP\\Trust5\.lnk"/);
  assert.match(nsi, /WriteRegStr HKCU "\$\{RUN_KEY\}" "Trust5 Startup"/);
  assert.match(nsi, /NativeMessagingHosts\\com\.trust5\.helper/);
  assert.match(nsi, /NativeMessagingHosts\\co\.uk\.trustfive\.bridge/);
  assert.match(nsi, /Trust5-Bridge-Host\.cmd/);
  assert.match(nsi, /WriteUninstaller "\$INSTDIR\\Uninstall\.exe"/);
  assert.match(nsi, /Also delete your Trust5 settings/);
  assert.doesNotMatch(nsi, /--load-extension|HKLM:/i, "no machine-wide writes or forced extension loads");
});

test("installer build script builds the EXE, packages, signed manifest and website gate", () => {
  const b = read("platform/scripts/build-installer.mjs");
  assert.match(b, /makensis/);
  assert.match(b, /node-v\$\{NODE_VERSION\}-win-x64\.zip/);
  assert.match(b, /llama-\.\*win-cpu-x64/);
  assert.match(b, /MZ/);
  assert.match(b, /Trust5-Setup-\$\{VERSION\}\.exe/);
  assert.match(b, /TRUST5_RELEASE_PRIVATE_KEY/);
  assert.match(b, /signManifest/);
  assert.match(b, /verifyManifest/);
  assert.match(b, /buildWebsite/);
  assert.match(b, /privateKeyInRepo: false/);
  assert.doesNotMatch(b, /dist\/release\/.*\.key|writeFileSync\([^)]*\.key/);
  const wf = read(".github/workflows/platform-release.yml");
  assert.match(wf, /build-installer\.mjs/);
  assert.match(wf, /apt-get install -y nsis zip unzip/);
  assert.match(wf, /actions\/upload-artifact@v4/);
  assert.match(wf, /dist\/website/);
});

test("release workflow tests, builds, signs, refuses overwrite and keeps Chrome in the store", () => {
  const wf = read(".github/workflows/platform-release.yml");
  assert.match(wf, /platform\/tests\/\*\.test\.mjs/);
  assert.match(wf, /tools\/trust5-companion/);
  assert.match(wf, /ISCC\.exe/);
  assert.match(wf, /release\.mjs manifest/);
  assert.match(wf, /release\.mjs verify/);
  assert.match(wf, /TRUST5_RELEASE_PRIVATE_KEY/);
  assert.match(wf, /Stable releases cannot be overwritten/);
  assert.match(wf, /gh release create/);
  assert.match(wf, /Chrome Web Store submission/);
  assert.match(wf, /TARGET5|TRUST5_CWS_PUBLISHER_ID|chrome-web-store/);
  assert.match(wf, /options: \[stable, beta, dev\]/);
  assert.match(wf, /sha256/);
  assert.match(wf, /llama\.cpp/);
  assert.doesNotMatch(wf, /--load-extension/);
});
