"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const RELEASES_API = "https://api.github.com/repos/aiagent1510/Trust5-AI/releases/latest";
const ZIP_NAME = "trust5-windows-companion.zip";
const CHECKSUM_NAME = "SHA256SUMS.txt";
const MAX_PACKAGE_BYTES = 100 * 1024 * 1024;

function compareVersions(a, b) {
    const parse = (value) => {
        const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value || ""));
        if (!match) throw new Error("Invalid semantic version.");
        return match.slice(1).map(Number);
    };
    const left = parse(a), right = parse(b);
    for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i];
    return 0;
}
function codedError(message, code) { const error = new Error(message); error.code = code; return error; }

function verifyChecksum(zip, sums) {
    const line = String(sums).split(/\r?\n/).find((entry) => entry.trim().endsWith("  " + ZIP_NAME));
    const expected = line && /^([a-f0-9]{64})\s+/.exec(line)?.[1];
    const actual = crypto.createHash("sha256").update(zip).digest("hex");
    if (!expected || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual))) {
        throw codedError("Trust5 update checksum verification failed; installed files were not changed.", "UPDATE_CHECKSUM_FAILED");
    }
    return true;
}

function createUpdateManager(options = {}) {
    const platform = options.platform || process.platform;
    const pathApi = platform === "win32" ? path.win32 : path;
    const root = pathApi.resolve(options.installRoot || path.join(__dirname, ".."));
    const dataRoot = pathApi.resolve(options.dataRoot || process.env.TRUST5_DATA_DIR || path.join(os.homedir(), ".trust5-companion"));
    const fetchImpl = options.fetch || fetch;
    const currentVersion = options.currentVersion || require(path.join(root, "package.json")).version;

    async function fetchLatest() {
        const response = await fetchImpl(RELEASES_API, {
            headers: { accept: "application/vnd.github+json", "user-agent": "Trust5-Companion-Updater" },
            signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) throw codedError("Trust5 release check failed with HTTP " + response.status + ".", "UPDATE_CHECK_FAILED");
        const release = await response.json();
        if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(release.tag_name || "")) {
            throw codedError("The latest Trust5 release is not a stable semantic version.", "UPDATE_METADATA_INVALID");
        }
        const zip = (release.assets || []).find((asset) => asset.name === ZIP_NAME);
        const sums = (release.assets || []).find((asset) => asset.name === CHECKSUM_NAME);
        const trustedAsset = (asset, name) => {
            try {
                const url = new URL(asset.browser_download_url);
                return url.protocol === "https:" && url.hostname === "github.com" &&
                    url.pathname === "/aiagent1510/Trust5-AI/releases/download/" + release.tag_name + "/" + name;
            } catch { return false; }
        };
        if (!zip || !sums || !trustedAsset(zip, ZIP_NAME) || !trustedAsset(sums, CHECKSUM_NAME)) {
            throw codedError("The release is missing its verified Companion package assets.", "UPDATE_ASSET_MISSING");
        }
        return { version: release.tag_name.slice(1), releaseUrl: release.html_url, zipUrl: zip.browser_download_url, checksumUrl: sums.browser_download_url };
    }

    async function check() {
        const latest = await fetchLatest();
        return {
            currentVersion,
            latestVersion: latest.version,
            updateAvailable: compareVersions(latest.version, currentVersion) > 0,
            upToDate: compareVersions(latest.version, currentVersion) === 0,
            releaseUrl: latest.releaseUrl
        };
    }

    async function apply() {
        if (platform !== "win32") throw codedError("Companion self-update is currently supported on Windows only.", "UNSUPPORTED");
        const relativeDataPath = pathApi.relative(root, dataRoot);
        const dataIsInsideInstall = relativeDataPath === "" ||
            (!relativeDataPath.startsWith(".." + pathApi.sep) && relativeDataPath !== ".." && !pathApi.isAbsolute(relativeDataPath));
        if (dataIsInsideInstall) {
            throw codedError("The configured Trust5 data directory is inside the replaceable application directory. Update stopped to protect user data.", "DATA_DIRECTORY_UNSAFE");
        }
        const latest = await fetchLatest();
        if (compareVersions(latest.version, currentVersion) <= 0) return { updateAvailable: false, currentVersion, latestVersion: latest.version };
        const [zipResponse, sumsResponse] = await Promise.all([
            fetchImpl(latest.zipUrl, { signal: AbortSignal.timeout(60000) }),
            fetchImpl(latest.checksumUrl, { signal: AbortSignal.timeout(15000) })
        ]);
        if (!zipResponse.ok || !sumsResponse.ok) throw codedError("Could not download the Trust5 update package and checksum.", "UPDATE_DOWNLOAD_FAILED");
        const zip = Buffer.from(await zipResponse.arrayBuffer());
        if (!zip.length || zip.length > MAX_PACKAGE_BYTES) throw codedError("Trust5 update package has an invalid size.", "UPDATE_PACKAGE_INVALID");
        verifyChecksum(zip, await sumsResponse.text());

        const temp = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-update-"));
        const zipPath = path.join(temp, ZIP_NAME);
        const scriptPath = path.join(temp, "apply-update.ps1");
        await fs.writeFile(zipPath, zip, { mode: 0o600 });
        await fs.writeFile(scriptPath, buildUpdaterScript({ root, dataRoot, temp, zipPath, version: latest.version, pid: process.pid }), "utf8");
        const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath], {
            detached: true, stdio: "ignore", windowsHide: true
        });
        child.unref();
        return { accepted: true, currentVersion, targetVersion: latest.version, restartRequired: true, dataPreserved: true };
    }

    return { check, apply };
}

function buildUpdaterScript({ root, dataRoot, temp, zipPath, version, pid }) {
    const q = (value) => "'" + String(value).replace(/'/g, "''") + "'";
    return [
        '$ErrorActionPreference = "Stop"',
        "$root = " + q(root),
        "$dataRoot = " + q(dataRoot),
        "$temp = " + q(temp),
        "$zip = " + q(zipPath),
        "$expectedVersion = " + q(version),
        "$parentPid = " + Number(pid),
        '$parent = Split-Path -Parent $root',
        '$stage = Join-Path $parent (".trust5-stage-" + [Guid]::NewGuid().ToString("N"))',
        '$backup = Join-Path $parent (".trust5-backup-" + [Guid]::NewGuid().ToString("N"))',
        '$taskName = "Trust5 Windows Companion"',
        '$port = if ($env:TRUST5_COMPANION_PORT) { $env:TRUST5_COMPANION_PORT } else { "43127" }',
        "try {",
        "    if ($dataRoot -eq $root -or $dataRoot.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Trust5 data directory must remain outside the replaceable application directory.' }",
        "    try { Wait-Process -Id $parentPid -Timeout 45 -ErrorAction Stop } catch {}",
        "    try { Stop-ScheduledTask -TaskName $taskName -ErrorAction Stop } catch {}",
        "    $deadline = (Get-Date).AddSeconds(30)",
        "    do {",
        "        $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1",
        "        if (-not $listener) { break }",
        "        Start-Sleep -Milliseconds 500",
        "    } while ((Get-Date) -lt $deadline)",
        "    if ($listener) { throw 'Trust5 Companion did not stop cleanly; existing installation was left untouched.' }",
        "    Add-Type -AssemblyName System.IO.Compression.FileSystem",
        "    $archive = [IO.Compression.ZipFile]::OpenRead($zip)",
        "    try {",
        "        $stageFull = [IO.Path]::GetFullPath($stage).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar",
        "        foreach ($entry in $archive.Entries) {",
        "            $target = [IO.Path]::GetFullPath((Join-Path $stage $entry.FullName))",
        "            if (-not $target.StartsWith($stageFull, [StringComparison]::OrdinalIgnoreCase)) { throw 'Update archive contains an unsafe path.' }",
        "        }",
        "    } finally { $archive.Dispose() }",
        "    Expand-Archive -LiteralPath $zip -DestinationPath $stage -Force",
        '    $manifestPath = Join-Path $stage "package.json"',
        "    if (-not (Test-Path -LiteralPath $manifestPath)) { throw 'Update package is missing package.json.' }",
        "    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json",
        '    if ($manifest.name -ne "trust5-windows-companion" -or $manifest.version -ne $expectedVersion) { throw "Update package identity or version did not match." }',
        '    if (-not (Test-Path -LiteralPath (Join-Path $stage "src\\server.js"))) { throw "Update package is incomplete." }',
        "    if (-not (Test-Path -LiteralPath $dataRoot)) { New-Item -ItemType Directory -Path $dataRoot -Force | Out-Null }",
        "    if (Test-Path -LiteralPath $root) { Move-Item -LiteralPath $root -Destination $backup }",
        "    try {",
        "        Move-Item -LiteralPath $stage -Destination $root",
        "        Start-ScheduledTask -TaskName $taskName",
        "        $healthy = $false",
        "        for ($i = 0; $i -lt 30; $i++) {",
        "            Start-Sleep -Seconds 2",
        '            try { $health = Invoke-RestMethod -Uri ("http://127.0.0.1:" + $port + "/v1/health") -TimeoutSec 2; if ($health.ok -and $health.version -eq $expectedVersion) { $healthy = $true; break } } catch {}',
        "        }",
        '        if (-not $healthy) { throw "Updated Companion did not become healthy; previous version will be restored." }',
        "    } catch {",
        "        try { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch {}",
        "        if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }",
        "        if (Test-Path -LiteralPath $backup) { Move-Item -LiteralPath $backup -Destination $root }",
        "        try { Start-ScheduledTask -TaskName $taskName } catch {}",
        "        throw",
        "    }",
        "    if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }",
        "    Remove-Item -LiteralPath $temp -Recurse -Force",
        "    exit 0",
        "} catch {",
        "    Write-Error $_",
        "    try { if (Test-Path -LiteralPath $backup -and -not (Test-Path -LiteralPath $root)) { Move-Item -LiteralPath $backup -Destination $root; Start-ScheduledTask -TaskName $taskName } } catch {}",
        "    exit 1",
        "}"
    ].join("\n");
}

module.exports = { createUpdateManager, compareVersions, buildUpdaterScript, verifyChecksum };
