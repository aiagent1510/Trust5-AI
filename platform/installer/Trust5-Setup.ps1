# Trust5 Windows setup. Per-user install, no admin rights needed.
# Copies Trust5 to %LOCALAPPDATA%\Trust5, makes sure Node.js 22.5+ is present,
# registers Windows startup, starts the helper + Companion, creates the Trust5
# desktop shortcut and opens the desktop app. It never installs the Chrome
# extension silently: Chrome requires the Chrome Web Store or Load unpacked.
#
# Usage:  powershell -ExecutionPolicy Bypass -File Trust5-Setup.ps1
#         powershell -ExecutionPolicy Bypass -File Trust5-Setup.ps1 -Uninstall
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Trust5"),
    [switch]$Uninstall,
    [switch]$PurgeData,
    [switch]$NoLaunch,
    [switch]$SkipNodeDownload,
    [string]$SourceDir = ""
)

$ErrorActionPreference = "Stop"
$Dest = [System.IO.Path]::GetFullPath($InstallDir)
$Wscript = Join-Path $env:SystemRoot "System32\wscript.exe"
$Desktop = [Environment]::GetFolderPath("Desktop")
$Programs = [Environment]::GetFolderPath("ProgramFiles") + "\..\Programs"
$Programs = [Environment]::GetFolderPath("Programs")
$Startup = [Environment]::GetFolderPath("Startup")

function Write-Step([string]$Text) { Write-Host "==> $Text" }

function Remove-Trust5Shortcuts {
    foreach ($name in @("Trust5.lnk", "Trust5 Scan.lnk", "Trust5 Companion.lnk")) {
        foreach ($dir in @($Desktop, $Startup, $Programs)) {
            $p = Join-Path $dir $name
            if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }
        }
    }
    foreach ($key in @("HKCU:\Software\Microsoft\Windows\CurrentVersion\Run")) {
        if (Test-Path $key) {
            foreach ($value in @("Trust5 Startup", "Trust5 Tray")) {
                Remove-ItemProperty -Path $key -Name $value -ErrorAction SilentlyContinue
            }
        }
    }
    foreach ($hostName in @("com.trust5.helper", "co.uk.trustfive.bridge")) {
        foreach ($browser in @("Google\Chrome", "Microsoft\Edge", "Chromium")) {
            $hostKey = "HKCU:\Software\$browser\NativeMessagingHosts\$hostName"
            if (Test-Path $hostKey) { Remove-Item -Path $hostKey -Recurse -ErrorAction SilentlyContinue }
        }
    }
    # Remove the trust5 command folder from the user PATH.
    try {
        $binDir = Join-Path $Dest "bin"
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        if ($userPath) {
            $parts = $userPath.Split(";") | Where-Object { $_ -and ($_.TrimEnd("\") -ne $binDir.TrimEnd("\")) }
            [Environment]::SetEnvironmentVariable("Path", ($parts -join ";"), "User")
        }
    } catch { }
    # The seeded platform.json points at the installed runtime; remove it when the app is gone.
    $seed = Join-Path $Dest "desktop\platform.json"
    if (Test-Path -LiteralPath $seed) { Remove-Item -LiteralPath $seed -Force -ErrorAction SilentlyContinue }
}

function Stop-Trust5Processes {
    foreach ($proc in @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) {
        $cmd = [string]$proc.CommandLine
        if (-not $cmd) { continue }
        if ($cmd -match "startup-wrapper\.mjs" -or $cmd -match "platform[\\/]bin[\\/]trust5\.mjs" -or $cmd -match "Trust5-Tray\.ps1") {
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
        }
    }
}

function Find-Node {
    $candidates = @()
    $local = Join-Path $Dest "runtime\node\node.exe"
    if (Test-Path -LiteralPath $local) { $candidates += $local }
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }
    foreach ($c in $candidates) {
        try {
            $v = (& $c -v 2>$null).TrimStart("v").Split(".")
            if ([int]$v[0] -gt 22 -or ([int]$v[0] -eq 22 -and [int]$v[1] -ge 5)) { return $c }
        } catch { }
    }
    return $null
}

function Install-PortableNode {
    if ($SkipNodeDownload) { return $null }
    # Always look up the newest Node.js long-term support (LTS) version.
    # If the list cannot be read, fall back to a known good version.
    $version = "22.14.0"
    try {
        $index = Invoke-RestMethod -UseBasicParsing -Uri "https://nodejs.org/dist/index.json" -TimeoutSec 20
        $pick = $index | Where-Object { $_.lts -and ([int]($_.version.TrimStart("v").Split(".")[0]) -ge 22) } | Select-Object -First 1
        if ($pick) { $version = $pick.version.TrimStart("v") }
    } catch { Write-Host "Could not read the newest Node.js list. Using Node.js $version." }
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
    $name = "node-v$version-win-$arch.zip"
    $base = "https://nodejs.org/dist/v$version"
    $tmp = Join-Path $env:TEMP ("trust5-node-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    Write-Step "Downloading Node.js $version (portable, $arch)"
    $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content
    $line = ($sums -split "`n") | Where-Object { $_ -match ("  " + [regex]::Escape($name) + "$") } | Select-Object -First 1
    if (-not $line) { throw "Node.js checksum entry was not found." }
    $want = ($line.Trim() -split "\s+")[0].ToLower()
    $zip = Join-Path $tmp $name
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $zip
    $got = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
    if ($got -ne $want) { throw "Node.js checksum check failed. The download was not installed." }
    Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
    $extracted = Join-Path $tmp ("node-v$version-win-$arch")
    $target = Join-Path $Dest "runtime\node"
    New-Item -ItemType Directory -Path $target -Force | Out-Null
    Copy-Item -Path (Join-Path $extracted "*") -Destination $target -Recurse -Force
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    return (Join-Path $target "node.exe")
}

function New-Shortcut([string]$Path, [string]$Target, [string]$Arguments, [string]$Description) {
    $shell = New-Object -ComObject WScript.Shell
    $lnk = $shell.CreateShortcut($Path)
    $lnk.TargetPath = $Target
    $lnk.Arguments = $Arguments
    $lnk.WorkingDirectory = $Dest
    $lnk.Description = $Description
    $icon = Join-Path $Dest "icons\icon256.png"
    $lnk.IconLocation = "$env:SystemRoot\System32\shell32.dll,220"
    $lnk.Save()
}

if ($Uninstall) {
    Write-Step "Removing Trust5 startup entries and shortcuts (running processes are stopped)"
    Stop-Trust5Processes
    Remove-Trust5Shortcuts
    if (Test-Path -LiteralPath $Dest) {
        if ($PurgeData) {
            Remove-Item -LiteralPath $Dest -Recurse -Force -ErrorAction SilentlyContinue
            Write-Host "Trust5 and its local data were removed."
        } else {
            Get-ChildItem -LiteralPath $Dest -Force | Where-Object { $_.Name -notin @(".service-data", ".companion-data", "desktop", ".tray-data") } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
            Write-Host "Trust5 was removed. Your local data was kept in $Dest."
        }
    }
    Write-Host "Uninstall finished."
    exit 0
}

if (-not $SourceDir) {
    $SourceDir = $PSScriptRoot
    for ($i = 0; $i -lt 4; $i++) {
        if (Test-Path -LiteralPath (Join-Path $SourceDir "platform\bin\trust5.mjs")) { break }
        $SourceDir = Split-Path -Parent $SourceDir
    }
}
$SourceDir = [System.IO.Path]::GetFullPath($SourceDir)
if (-not (Test-Path -LiteralPath (Join-Path $SourceDir "platform\bin\trust5.mjs"))) {
    throw "Trust5 source files were not found. Run this installer from the Trust5 setup folder."
}

Write-Step "Stopping old Trust5 processes"
Stop-Trust5Processes
New-Item -ItemType Directory -Path $Dest -Force | Out-Null

if ($SourceDir -ne $Dest) {
Write-Step "Copying Trust5 to $Dest"
$include = @("manifest.json", "package.json", "src", "icons", "agent", "service", "platform", "tools\trust5-companion", "tools\trust5-companion\src", "runtime", "docs", "brand")
$files = @("Install-Trust5.ps1", "Install-Trust5.cmd", "Start-Trust5.cmd", "Scan-Trust5.cmd", "Trust5-Startup.cmd", "Trust5-Native-Host.cmd", "Trust5-Bridge-Host.cmd", "install-bridge.cmd", "Run-Helper-Hidden.vbs", "Run-Scan-Hidden.vbs", "START-HERE.txt")
foreach ($item in $include) {
    $src = Join-Path $SourceDir $item
    if (Test-Path -LiteralPath $src) {
        $dst = Join-Path $Dest $item
        $parent = Split-Path -Parent $dst
        if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
    }
}
foreach ($f in $files) {
    $src = Join-Path $SourceDir $f
    if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $Dest $f) -Force }
}
# Copy only Companion files needed at runtime (never node_modules, logs or tests).
$compSrc = Join-Path $SourceDir "tools\trust5-companion"
if (Test-Path -LiteralPath $compSrc) {
    $compDst = Join-Path $Dest "tools\trust5-companion"
    New-Item -ItemType Directory -Path (Join-Path $compDst "src") -Force | Out-Null
    Copy-Item -Path (Join-Path $compSrc "src\*") -Destination (Join-Path $compDst "src") -Recurse -Force -ErrorAction SilentlyContinue
    foreach ($f in @("package.json", "release-public-key.pem", "Dpapi-Config.ps1")) {
        $p = Join-Path $compSrc $f
        if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $compDst $f) -Force }
    }
}
$extSrc = Join-Path $SourceDir "platform\desktop"
if (Test-Path -LiteralPath $extSrc) {
    New-Item -ItemType Directory -Path (Join-Path $Dest "platform\desktop") -Force | Out-Null
    Copy-Item -Path (Join-Path $extSrc "*") -Destination (Join-Path $Dest "platform\desktop") -Recurse -Force
}
} else {
    Write-Step "Using the installed files in $Dest"
}

# Seed desktop settings once: use the bundled llama.cpp runtime when the installer shipped one.
# Existing settings are never overwritten, so upgrades keep models, providers and credentials.
$desktopData = Join-Path $Dest "desktop"
if (-not (Test-Path -LiteralPath $desktopData)) { New-Item -ItemType Directory -Path $desktopData -Force | Out-Null }
$seedConfig = Join-Path $desktopData "platform.json"
if (-not (Test-Path -LiteralPath $seedConfig)) {
    $bundledLlama = Join-Path $Dest "runtime\llama"
    $bundledServer = $null
    if (Test-Path -LiteralPath $bundledLlama) {
        $bundledServer = Get-ChildItem -LiteralPath $bundledLlama -Recurse -Filter "llama-server.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    }
    if ($bundledServer) {
        $seed = @{ installDir = $bundledLlama; llmSource = "bundled" } | ConvertTo-Json
        Set-Content -LiteralPath $seedConfig -Value $seed -Encoding UTF8
        Write-Host "Bundled llama.cpp runtime found. Local AI starts without a runtime download."
    }
}

Write-Step "Adding the trust5 command to your user PATH"
$binDir = Join-Path $Dest "bin"
New-Item -ItemType Directory -Path $binDir -Force | Out-Null
$cliCmd = Join-Path $binDir "trust5.cmd"
$cliBody = "@echo off`r`nsetlocal`r`nset `"TRUST5_NODE=$Dest\runtime\node\node.exe`"`r`nif not exist `"%TRUST5_NODE%`" set `"TRUST5_NODE=node`"`r`n`"%TRUST5_NODE%`" `"$Dest\platform\bin\trust5.mjs`" %*`r`n"
Set-Content -LiteralPath $cliCmd -Value $cliBody -Encoding ASCII
try {
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $hasBin = $false
    if ($userPath) { $hasBin = @($userPath.Split(";") | Where-Object { $_.TrimEnd("\") -ieq $binDir.TrimEnd("\") }).Count -gt 0 }
    if (-not $hasBin) {
        $newPath = if ($userPath) { $userPath.TrimEnd(";") + ";" + $binDir } else { $binDir }
        [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    }
} catch { Write-Host "The trust5 command was installed but PATH could not be updated. Use the full path: $cliCmd" }

Write-Step "Checking Node.js 22.5 or newer"
$node = Find-Node
if (-not $node) { $node = Install-PortableNode }
if (-not $node) { throw "Node.js 22.5 or newer is required. Install Node.js LTS from https://nodejs.org or run this setup with internet access." }
Write-Host "Using Node.js at $node"

Write-Step "Registering Windows startup and shortcuts"
New-Shortcut (Join-Path $Programs "Trust5.lnk") "$Wscript" ("`"$Dest\platform\installer\Run-Trust5-Desktop.vbs`"") "Open Trust5 Desktop"
New-Shortcut (Join-Path $Desktop "Trust5.lnk") "$Wscript" ("`"$Dest\platform\installer\Run-Trust5-Desktop.vbs`"") "Open Trust5 Desktop"
New-Shortcut (Join-Path $Startup "Trust5 Companion.lnk") "$Wscript" ("`"$Dest\Run-Helper-Hidden.vbs`"") "Trust5 helper and Companion start with Windows"
New-Shortcut (Join-Path $Desktop "Trust5 Scan.lnk") "$Wscript" ("`"$Dest\Run-Scan-Hidden.vbs`"") "Start Trust5 and scan this PC for API keys"
New-Shortcut (Join-Path $Programs "Trust5 Scan.lnk") "$Wscript" ("`"$Dest\Run-Scan-Hidden.vbs`"") "Start Trust5 and scan this PC for API keys"
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
New-Item -Path $runKey -Force | Out-Null
Set-ItemProperty -Path $runKey -Name "Trust5 Startup" -Value ("`"$Wscript`" `"$Dest\Run-Helper-Hidden.vbs`"")
Set-ItemProperty -Path $runKey -Name "Trust5 Tray" -Value ("`"$Wscript`" `"$Dest\platform\installer\Run-Trust5-Tray.vbs`"")

Write-Step "Starting the helper and Companion"
Push-Location $Dest
try {
    $env:TRUST5_NODE = $node
    & $node "service\startup-wrapper.mjs" 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0) { Write-Host "The startup wrapper reported a problem. Check $Dest\.service-data\startup.log." }
} finally { Pop-Location }

Write-Step "Checking the Chrome extension"
$extId = ""
# The helper saves its stable data (vault, token, pairing) in %APPDATA%\TrustFive.
# Older installs kept the same file in .service-data; check both.
$idFile = Join-Path $env:APPDATA "TrustFive\extension-id.txt"
if (-not (Test-Path -LiteralPath $idFile)) { $idFile = Join-Path $Dest ".service-data\extension-id.txt" }
if (Test-Path -LiteralPath $idFile) { $extId = (Get-Content -LiteralPath $idFile -Raw).Trim() }
$webStore = $env:TRUST5_WEBSTORE_URL
if ($extId -match "^[a-p]{32}$") {
    Write-Host "Trust5 extension is paired (id $extId)."
} else {
    Write-Host "The Chrome extension is not paired yet. Chrome does not allow silent extension install."
    if ($webStore) { Write-Host "Install Trust5 from the official Chrome Web Store page: $webStore" }
    Write-Host "After install or reload, open Trust5 once. It pairs with this PC automatically."
}

$state = @{ version = "0.36.0"; installedAt = (Get-Date).ToUniversalTime().ToString("o"); installDir = $Dest; node = $node; cliCommand = $cliCmd; llamaBundled = [bool]$bundledServer; extensionPaired = ($extId -match "^[a-p]{32}$"); webStoreUrl = $webStore } | ConvertTo-Json
Set-Content -LiteralPath (Join-Path $Dest "install-state.json") -Value $state -Encoding UTF8

if (-not $NoLaunch) {
    Write-Step "Opening Trust5 Desktop"
    Start-Process -FilePath $Wscript -ArgumentList ("`"$Dest\platform\installer\Run-Trust5-Desktop.vbs`"")
}
Write-Host ""
Write-Host "Trust5 is installed in $Dest."
Write-Host "Open it from the Start menu, the desktop shortcut or the tray icon."
Write-Host "Local AI: Trust5 uses the bundled llama.cpp runtime or downloads it, and downloads the Qwen3.5 4B model from the Setup wizard (with checksum checks)."
