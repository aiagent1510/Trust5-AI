// Static checks for the Windows launcher scripts. The scripts themselves can
// only run on Windows; these checks guard the important wiring and safety
// properties on every platform.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { extensionIdForManifest } from "../tools/extension-id.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(root, name), "utf8");

test("Windows launcher files are present", () => {
  for (const name of [
    "Install-Trust5.cmd",
    "Install-Trust5.ps1",
    "Stop-Trust5.ps1",
    "Scan-Trust5.cmd",
    "Start-Trust5.cmd",
    "Run-Helper-Hidden.vbs",
    "Run-Scan-Hidden.vbs",
    "Trust5-Native-Host.cmd",
    "Trust5-Startup.cmd",
    "START-HERE.txt",
  ]) {
    assert.equal(existsSync(join(root, name)), true, `${name} is missing`);
  }
});

test("Install script copies to a stable folder, adds startup and removes the old scan shortcut", () => {
  const ps = read("Install-Trust5.ps1");
  const stop = read("Stop-Trust5.ps1");
  assert.match(ps, /LOCALAPPDATA/i);
  assert.match(ps, /"Trust5"/);
  assert.match(ps, /"Trust5 Helper\.lnk"/, "startup shortcut");
  assert.doesNotMatch(ps, /New-Shortcut[^\n]*"Trust5 Scan\.lnk"/, "no desktop scan shortcut is added");
  assert.match(ps, /"Trust5 Scan\.lnk"/, "old desktop scan shortcuts are removed");
  assert.match(ps, /Run-Helper-Hidden\.vbs/);
  assert.match(ps, /Run-Scan-Hidden\.vbs/);
  assert.match(ps, /Trust5-Native-Host\.cmd/);
  assert.match(ps, /Trust5-Startup\.cmd/);
  assert.match(ps, /Stop-Trust5\.ps1/, "install script uses the shared stop script");
  assert.doesNotMatch(ps, /sidepanel\.html/, "never opens the side panel page in a browser tab");
  assert.match(ps, /chrome:\/\/extensions\//);
  assert.match(ps, /edge:\/\/extensions\//, "Edge gets its own extensions page");
  assert.match(ps, /extension-id\.mjs/, "compares the saved extension id with the installed manifest");
  assert.match(ps, /App Paths\\chrome\.exe/, "finds Chrome through the registry when it is not in the default folder");
  assert.doesNotMatch(ps, /explorer\.exe/, "the folder window does not cover the browser");
  assert.match(ps, /Load unpacked/);
  assert.match(ps, /kephadopoalnodjmibogekilhfcoahbg/, "accepts the official Chrome Web Store id");
  assert.match(ps, /Reload arrow/, "updated files ask for a Reload in chrome://extensions");
  assert.match(ps, /startup-wrapper/, "starts the destination startup wrapper");
  assert.match(ps, /v\[0\]>22\|\|\(v\[0\]===22&&v\[1\]>=5\)/, "requires Node 22.5+");
  assert.match(ps, /Join-Path \$Source "\.env"/, "copies .env entered during first run");
  assert.match(ps, /builtin-key\.json/, "waits for the extension router key file before opening Chrome");
  assert.match(stop, /ExecutablePath/, "stops processes whose program file is in the Trust5 folder");
  assert.match(stop, /CommandLine/, "also checks process command lines");
  assert.match(stop, /Name='node\.exe'/);
  assert.match(stop, /Name='ngrok\.exe'/);
  assert.match(stop, /server/);
  assert.match(stop, /startup-wrapper/);
  assert.match(stop, /start-local-ai/);
  assert.match(stop, /free-llm-router/);
  assert.ok(stop.includes("free-llm[\\\\/]app[\\\\/]router[\\\\/]bin[\\\\/]free-llm\\.js"), "stops the upstream .free-llm router too");
  assert.match(stop, /Get-NetTCPConnection|netstat/, "stops an old listener on the Trust5 ports");
  assert.match(stop, /47800/);
  assert.match(stop, /Start-Sleep/, "waits for old processes to exit");
  const installCmd = read("Install-Trust5.cmd");
  assert.match(installCmd, /setup-local-ai\.mjs"? --if-needed/, "asks for optional keys once before install");
  const start = read("Start-Trust5.cmd");
  assert.match(start, /setup-local-ai\.mjs"? --if-needed/, "asks for optional keys once on first start");
  assert.doesNotMatch(ps, /RunAs|Administrator|ExtensionInstallForcelist/i, "no admin or browser policy bypass");
  assert.doesNotMatch(ps, /(Set|New|Remove)-ItemProperty[^\n]*HKLM|reg(\.exe)?\s+add[^\n]*HKLM/i, "no machine-wide registry writes; HKLM App Paths is read only");
});

test("scan script starts the hidden helper and opens the Trust5 chat", () => {
  const scan = read("Scan-Trust5.cmd");
  assert.match(scan, /Run-Helper-Hidden\.vbs/);
  assert.match(scan, /extension-id\.txt/);
  assert.match(scan, /chrome-extension:\/\/%EXTID%\/src\/sidepanel\/sidepanel\.html\?layout=panel/, "opens the chat in panel layout");
  assert.doesNotMatch(scan, /options\.html#sec-scanner/, "does not cover the user's tabs with the Settings page");
  assert.match(scan, /chrome:\/\/extensions\//, "one-time extension load fallback");
  assert.match(scan, /extension-id\.mjs" --check/, "ignores a stale saved extension id");
  assert.match(scan, /chromewebstore\.google\.com\/detail\/kephadopoalnodjmibogekilhfcoahbg/, "opens the store listing when not paired yet");
  assert.match(scan, /edge:\/\/extensions\//, "Edge gets its own extensions page");
  assert.match(scan, /Google\\Chrome\\Application\\chrome\.exe/);
  assert.doesNotMatch(scan, /node service\\server\.mjs/, "normal path starts helper hidden, not in a console window");
});

test("Start-Trust5 delegates to the scan launcher; VBS helpers run hidden", () => {
  const start = read("Start-Trust5.cmd");
  assert.match(start, /call "%~dp0Scan-Trust5\.cmd"/);
  const hidden = read("Run-Helper-Hidden.vbs");
  assert.match(hidden, /,\s*0,\s*False/, "startup wrapper window is hidden");
  assert.match(hidden, /service\\startup-wrapper\.mjs/);
  assert.doesNotMatch(hidden, /service\\server\.mjs/, "helper and Companion start through the wrapper");
  assert.match(read("Run-Scan-Hidden.vbs"), /,\s*0,\s*False/, "scan launcher window is hidden");
  assert.match(read("Run-Scan-Hidden.vbs"), /Scan-Trust5\.cmd/);
  const wrapper = read("service/startup-wrapper.mjs");
  assert.match(wrapper, /pairing-secret\.txt/);
  assert.match(wrapper, /trust5-companion/);
  assert.match(wrapper, /scanner/);
  assert.match(read("Trust5-Startup.cmd"), /startup-wrapper\.mjs/);
});

test("side panel page refuses to run as a full-tab desktop copy", () => {
  const html = read("src/sidepanel/sidepanel.html");
  const js = read("src/sidepanel/sidepanel.js");
  const worker = read("src/background/service-worker.js");
  assert.doesNotMatch(worker, /openOptionsPage\(\)/, "install does not open a Settings tab over the user's tabs");
  assert.match(worker, /onStartup\.addListener\(\(\) => \{\s*setPanelBehaviorOnActionClick\(chrome\);/, "toolbar icon opens the side panel after browser restart");
  assert.match(html, /id="tab-notice"/, "one notice for a normal browser tab");
  assert.match(js, /chrome\.tabs\?\.getCurrent/, "checks whether the page is in a tab");
  assert.match(js, /chrome\.sidePanel\.open\(\{ windowId: tab\.windowId \}\)/, "opens the real side panel");
  assert.doesNotMatch(js, /launchParams\.get\("autoscan"\)/, "no full-tab auto-scan");
  assert.doesNotMatch(worker, /chrome\.tabs\.create\(\{ url: routerRootUrl/, "install does not open the router dashboard in a tab");
});

test("Settings shows the loaded version and connects to the helper on open", () => {
  const html = read("src/options/options.html");
  const js = read("src/options/options.js");
  assert.match(html, /id="app-version"/, "version badge in the Settings header");
  assert.match(js, /getManifest\(\)\.version/, "version comes from the loaded manifest");
  assert.match(js, /scannerAutoConnect\(\)\.catch/, "Settings connects on open");
  assert.match(js, /type: MSG\.ENSURE_HELPER/, "helper is woken through native messaging");
  assert.match(js, /Trust5 local helper is connected\. The PC scanner is ready\./);
});
