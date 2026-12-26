param(
    [string]$WebStoreUrl = ""
)

$ErrorActionPreference = "Stop"
$Source = $PSScriptRoot
$Dest = Join-Path $env:LOCALAPPDATA "Trust5"
$HelperUrl = "http://127.0.0.1:47800/health"
$RouterUrl = "http://127.0.0.1:4000/health"
$Wscript = Join-Path $env:SystemRoot "System32\wscript.exe"
# Official Trust5 listing in the Chrome Web Store (unlisted). The store item
# has its own id; the local unpacked build uses the manifest key id instead.
$storeId = "kephadopoalnodjmibogekilhfcoahbg"

function Find-Browser {
    # Prefer Chrome, also when it is registered outside the standard folder.
    foreach ($reg in @(
        "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe",
        "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"
    )) {
        try {
            $exe = (Get-ItemProperty -LiteralPath $reg -ErrorAction Stop).'(default)'
            if ($exe -and (Test-Path -LiteralPath $exe)) { return $exe }
        } catch { }
    }
    $paths = @(
        (Join-Path $env:ProgramFiles "Google\Chrome\Application\chrome.exe"),
        (Join-Path ${env:ProgramFiles(x86)} "Google\Chrome\Application\chrome.exe"),
        (Join-Path $env:LOCALAPPDATA "Google\Chrome\Application\chrome.exe"),
        (Join-Path $env:ProgramFiles "Google\Chrome Beta\Application\chrome.exe"),
        (Join-Path ${env:ProgramFiles(x86)} "Google\Chrome Beta\Application\chrome.exe"),
        (Join-Path $env:LOCALAPPDATA "Google\Chrome Beta\Application\chrome.exe"),
        (Join-Path $env:ProgramFiles "Google\Chrome SxS\Application\chrome.exe"),
        (Join-Path $env:LOCALAPPDATA "Google\Chrome SxS\Application\chrome.exe"),
        (Join-Path $env:ProgramFiles "Chromium\Application\chrome.exe"),
        (Join-Path $env:LOCALAPPDATA "Chromium\Application\chrome.exe"),
        (Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe"),
        (Join-Path ${env:ProgramFiles(x86)} "Microsoft\Edge\Application\msedge.exe"),
        (Join-Path $env:LOCALAPPDATA "Microsoft\Edge\Application\msedge.exe")
    )
    foreach ($p in $paths) {
        if ($p -and (Test-Path -LiteralPath $p)) { return $p }
    }
    return ""
}

function New-Shortcut([string]$Path, [string]$Arguments, [string]$Description) {
    $shell = New-Object -ComObject WScript.Shell
    $sc = $shell.CreateShortcut($Path)
    $sc.TargetPath = $Wscript
    $sc.Arguments = $Arguments
    $sc.WorkingDirectory = $Dest
    $sc.Description = $Description
    $sc.Save()
}

function Test-Helper {
    try {
        $h = Invoke-RestMethod -Uri $HelperUrl -TimeoutSec 2
        return ($h.ok -eq $true -and $h.service -eq "trust5-service")
    } catch {
        return $false
    }
}

function Test-Router {
    try {
        $r = Invoke-RestMethod -Uri $RouterUrl -TimeoutSec 2
        return ($r.ok -eq $true)
    } catch {
        return $false
    }
}

function Test-NodeExe([string]$Exe) {
    if (-not $Exe -or -not (Test-Path -LiteralPath $Exe)) { return $false }
    try {
        & $Exe -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=5)?0:1)" 2>$null | Out-Null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

function Install-PortableNode {
    # Download the newest Node.js LTS win build into Trust5's own runtime folder.
    # The SHA-256 is checked against nodejs.org before anything is kept.
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
    $ProgressPreference = "SilentlyContinue"
    $version = "26.15.1"
    try {
        $index = Invoke-RestMethod -UseBasicParsing -Uri "https://nodejs.org/dist/index.json" -TimeoutSec 20
        $pick = $index | Where-Object { $_.lts -and ([int]($_.version.TrimStart("v").Split(".")[0]) -ge 22) } | Select-Object -First 1
        if ($pick) { $version = $pick.version.TrimStart("v") }
    } catch {
        Write-Host "Could not read the newest Node.js list. Using Node.js $version."
    }
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
    $name = "node-v$version-win-$arch.zip"
    $base = "https://nodejs.org/dist/v$version"
    $tmp = Join-Path $env:TEMP ("trust5-node-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    Write-Host "Node.js 22.5 or newer was not found. Downloading Node.js $version (private copy, about 35 MB)..."
    $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt" -TimeoutSec 30).Content
    if ($sums -is [byte[]]) { $sums = [Text.Encoding]::ASCII.GetString($sums) }
    $line = ($sums -split "`n") | Where-Object { $_ -match ("  " + [regex]::Escape($name) + "$") } | Select-Object -First 1
    if (-not $line) { throw "Node.js checksum entry was not found. Check your internet connection and run Trust5 setup again." }
    $want = ($line.Trim() -split "\s+")[0].ToLower()
    $zip = Join-Path $tmp $name
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $zip -TimeoutSec 300
    $got = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
    if ($got -ne $want) { throw "Node.js checksum check failed. The download was not installed. Run Trust5 setup again." }
    Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
    $extracted = Join-Path $tmp ("node-v$version-win-$arch")
    $target = Join-Path $Dest "runtime\node"
    New-Item -ItemType Directory -Path $target -Force | Out-Null
    foreach ($f in @("node.exe", "LICENSE", "README.md")) {
        $src = Join-Path $extracted $f
        if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $target $f) -Force }
    }
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    $exe = Join-Path $target "node.exe"
    if (-not (Test-Path -LiteralPath $exe)) { throw "node.exe was not found in the Node.js package. Run Trust5 setup again." }
    return $exe
}

Write-Host "Trust5 setup"
Write-Host ""

# Stop Trust5 helper/router processes from the target folder before files are
# replaced or restarted. This releases runtime\node\node.exe so an update can
# overwrite it, and makes the new files load.
$stopScript = Join-Path $Source "Stop-Trust5.ps1"
if (-not (Test-Path -LiteralPath $stopScript)) { $stopScript = Join-Path $Dest "Stop-Trust5.ps1" }
if (Test-Path -LiteralPath $stopScript) {
    try {
        & $stopScript -Folder $Dest
        Start-Sleep -Milliseconds 400
    } catch { }
}

# Refresh PATH from the registry so a Node.js install made before this window
# opened is found.
$machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$env:Path = (@($machinePath, $userPath) | Where-Object { $_ }) -join ";"

$sourceFull = [IO.Path]::GetFullPath($Source).TrimEnd("\")
$destFull = [IO.Path]::GetFullPath($Dest).TrimEnd("\")
$updated = $false
if ($sourceFull -ne $destFull) {
    $updated = $true
    Write-Host "Installing Trust5 files in $Dest ..."
    New-Item -ItemType Directory -Path $Dest -Force | Out-Null
    foreach ($dir in @("extension", "service", "agent", "tools", "brand", "runtime")) {
        $from = Join-Path $Source $dir
        if (Test-Path -LiteralPath $from) {
            $to = Join-Path $Dest $dir
            if (Test-Path -LiteralPath $to) { Remove-Item -LiteralPath $to -Recurse -Force }
            Copy-Item -LiteralPath $from -Destination $to -Recurse -Force
        }
    }
    foreach ($file in @("Start-Trust5.cmd", "Trust5-Startup.cmd", "Scan-Trust5.cmd", "Install-Trust5.cmd", "Install-Trust5.ps1", "Stop-Trust5.ps1", "Run-Helper-Hidden.vbs", "Run-Scan-Hidden.vbs", "Trust5-Native-Host.cmd", "Trust5-Bridge-Host.cmd", "install-bridge.cmd", "START-HERE.txt", ".env.example")) {
        $from = Join-Path $Source $file
        if (Test-Path -LiteralPath $from) { Copy-Item -LiteralPath $from -Destination (Join-Path $Dest $file) -Force }
    }
    # Keep keys entered in the source folder. Never overwrite an existing keys file.
    $envFrom = Join-Path $Source ".env"
    $envTo = Join-Path $Dest ".env"
    if ((Test-Path -LiteralPath $envFrom) -and -not (Test-Path -LiteralPath $envTo)) {
        Copy-Item -LiteralPath $envFrom -Destination $envTo -Force
    }
} else {
    Write-Host "Trust5 files are already installed in $Dest ."
}

# Find Node.js 22.5 or newer: Trust5's own copy first, then PATH and the
# standard Node.js folders. If none is found, download a private copy.
$privateDir = Join-Path $Dest "runtime\node"
$privateExe = Join-Path $privateDir "node.exe"
$nodeCandidates = New-Object System.Collections.Generic.List[string]
$nodeCandidates.Add($privateExe)
$cmdNode = Get-Command node.exe -ErrorAction SilentlyContinue
if ($cmdNode -and $cmdNode.Source) { $nodeCandidates.Add($cmdNode.Source) }
if ($env:ProgramFiles) { $nodeCandidates.Add((Join-Path $env:ProgramFiles "nodejs\node.exe")) }
if (${env:ProgramFiles(x86)}) { $nodeCandidates.Add((Join-Path ${env:ProgramFiles(x86)} "nodejs\node.exe")) }
if ($env:LOCALAPPDATA) { $nodeCandidates.Add((Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe")) }
if ($env:NVM_SYMLINK) { $nodeCandidates.Add((Join-Path $env:NVM_SYMLINK "node.exe")) }
if ($env:USERPROFILE) {
    $nodeCandidates.Add((Join-Path $env:USERPROFILE ".volta\bin\node.exe"))
    $nodeCandidates.Add((Join-Path $env:USERPROFILE "scoop\shims\node.exe"))
}
$nodeExe = ""
foreach ($candidate in $nodeCandidates) {
    if (Test-NodeExe $candidate) { $nodeExe = $candidate; break }
}
if (-not $nodeExe) {
    try {
        $nodeExe = Install-PortableNode
    } catch {
        Write-Host $_.Exception.Message
        Write-Host "Trust5 could not install Node.js by itself. Check your internet connection and run Trust5 setup again."
        exit 1
    }
}
# If a system Node.js was used, keep a private copy so the Trust5 shortcuts
# always work later, even when PATH changes. If a shim cannot run from the new
# folder, download a clean portable copy instead.
if ([IO.Path]::GetFullPath($nodeExe) -ne [IO.Path]::GetFullPath($privateExe)) {
    New-Item -ItemType Directory -Path $privateDir -Force | Out-Null
    Copy-Item -LiteralPath $nodeExe -Destination $privateExe -Force
    $license = Join-Path (Split-Path $nodeExe) "LICENSE"
    if (Test-Path -LiteralPath $license) { Copy-Item -LiteralPath $license -Destination (Join-Path $privateDir "LICENSE") -Force }
    if (Test-NodeExe $privateExe) {
        $nodeExe = $privateExe
    } else {
        Remove-Item -LiteralPath $privateExe -Force -ErrorAction SilentlyContinue
        try {
            $nodeExe = Install-PortableNode
        } catch {
            Write-Host $_.Exception.Message
            Write-Host "Trust5 could not install Node.js by itself. Check your internet connection and run Trust5 setup again."
            exit 1
        }
    }
}
if (-not (Test-NodeExe $nodeExe)) {
    Write-Host "The Node.js copy did not start correctly. Delete the folder $privateDir and run Trust5 setup again."
    exit 1
}
$env:Path = "$privateDir;$env:Path"
Write-Host "Using Node.js $((& $nodeExe -v | Out-String).Trim()) (private copy in $privateDir)"

New-Item -ItemType Directory -Path (Join-Path $Dest ".service-data") -Force | Out-Null

# Start the helper automatically at Windows login, with no console window.
$startup = [Environment]::GetFolderPath([Environment+SpecialFolder]::Startup)
$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
$programs = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
$helperVbs = Join-Path $Dest "Run-Helper-Hidden.vbs"
New-Shortcut (Join-Path $startup "Trust5 Helper.lnk") ("`"$helperVbs`"") "Trust5 helper - starts with Windows"
# Trust5 is a Chrome side panel, not a desktop app. Remove the old desktop and
# Start menu scan shortcuts that opened a full-tab copy of the side panel.
foreach ($oldLnk in @((Join-Path $desktop "Trust5 Scan.lnk"), (Join-Path $programs "Trust5 Scan.lnk"))) {
    if (Test-Path -LiteralPath $oldLnk) { Remove-Item -LiteralPath $oldLnk -Force -ErrorAction SilentlyContinue }
}
Write-Host "Installed automatic helper startup for Windows login."
Write-Host "Trust5 opens from the Chrome toolbar icon (or Ctrl+E). There is no desktop app."

function Get-LogTail([string]$Path, [int]$Lines = 40) {
    if (-not (Test-Path -LiteralPath $Path)) { return "(no file)" }
    try { return ((Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction SilentlyContinue) -join [Environment]::NewLine) } catch { return "(could not read file)" }
}

# Start the local AI stack hidden (Free-LLM Router and optional ngrok).
# It runs even when the helper is already healthy, so the router is available.
$localAiScript = Join-Path $Dest "tools\start-local-ai.mjs"
if (Test-Path -LiteralPath $localAiScript) {
    try {
        Start-Process -FilePath $nodeExe -ArgumentList "`"$localAiScript`" --quiet" -WorkingDirectory $Dest -WindowStyle Hidden
    } catch { }
}

$healthy = Test-Helper
if (-not $healthy) {
    # Start the helper through the bundled Node.js. The wrapper starts the
    # helper and the Companion, then exits; both stay in the background.
    $wrapperScript = Join-Path $Dest "service\startup-wrapper.mjs"
    if (Test-Path -LiteralPath $wrapperScript) {
        $startupLog = Join-Path $Dest ".service-data\startup.log"
        $prevErrorAction = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            $wrapperOutput = (& $nodeExe $wrapperScript 2>&1 | Out-String).Trim()
            $wrapperCode = $LASTEXITCODE
        } catch {
            $wrapperCode = -1
            Write-Host "Could not run the startup wrapper: $($_.Exception.Message)"
        } finally {
            $ErrorActionPreference = $prevErrorAction
        }
        if ($wrapperOutput) {
            Add-Content -LiteralPath $startupLog -Value ("[" + (Get-Date).ToString("o") + "] " + $wrapperOutput) -ErrorAction SilentlyContinue
        }
        if ($wrapperCode -ne 0) {
            Write-Host "Startup wrapper reported a problem (code $wrapperCode)."
        }
    }
    # Antivirus can delay the first start of the private Node.js. Wait up to 30 s.
    for ($i = 0; $i -lt 60; $i++) {
        if (Test-Helper) { $healthy = $true; break }
        Start-Sleep -Milliseconds 500
    }
}
if (-not $healthy) {
    Write-Host ""
    Write-Host "The helper did not start. Check these logs:"
    $logFiles = @(
        (Join-Path $Dest ".service-data\startup.log"),
        (Join-Path $Dest ".service-data\helper.log"),
        (Join-Path $Dest ".companion-data\companion.log"),
        (Join-Path $Dest ".service-data\local-ai.log"),
        (Join-Path $Dest ".service-data\local-ai-cmd.log")
    )
    $reportLines = New-Object System.Collections.Generic.List[string]
    $reportLines.Add("Trust5 setup report")
    $reportLines.Add("Date: " + (Get-Date).ToString("o"))
    $reportLines.Add("Folder: " + $Dest)
    $reportLines.Add("Node: " + $nodeExe)
    try {
        $listener = @(Get-NetTCPConnection -LocalPort 47800 -State Listen -ErrorAction SilentlyContinue) | Select-Object -First 1
        if ($listener) {
            $owner = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
            $ownerPath = ""
            try { $ownerPath = [string]$owner.Path } catch { }
            $reportLines.Add("Port 47800: held by PID " + $listener.OwningProcess + " (" + [string]$owner.ProcessName + ") " + $ownerPath)
        } else {
            $reportLines.Add("Port 47800: no listener")
        }
    } catch { $reportLines.Add("Port 47800: could not check") }
    $reportLines.Add("")
    foreach ($logFile in $logFiles) {
        Write-Host ""
        Write-Host ("--- " + $logFile + " ---")
        $tail = Get-LogTail $logFile 60
        Write-Host $tail
        $reportLines.Add("--- " + $logFile + " ---")
        $reportLines.Add($tail)
        $reportLines.Add("")
    }
    $reportPath = Join-Path $desktop "Trust5-Setup-Report.txt"
    try {
        Set-Content -LiteralPath $reportPath -Value $reportLines -Encoding UTF8
        Write-Host "A report was saved to $reportPath"
        Start-Process notepad.exe -ArgumentList "`"$reportPath`""
    } catch { }
    exit 1
}
Write-Host "Trust5 helper is running in the background."

# Wait for the Free-LLM Router to answer, up to 30 s.
$routerHealthy = $false
for ($i = 0; $i -lt 60; $i++) {
    if (Test-Router) { $routerHealthy = $true; break }
    Start-Sleep -Milliseconds 500
}
if ($routerHealthy) {
    Write-Host "Free-LLM Router is running at http://127.0.0.1:4000/v1 (dashboard: http://127.0.0.1:4000)."
} else {
    Write-Host "The Free-LLM Router is not ready yet. Trust5 starts it when you open Settings, or click LM Router in the side panel."
}
Write-Host ""

# Wait for the local AI helper to write the extension key file before Chrome
# opens, so a fresh Load unpacked finds the router key on disk.
$builtinKeyFile = Join-Path $Dest "extension\src\common\builtin-key.json"
for ($i = 0; $i -lt 20; $i++) {
    if (Test-Path -LiteralPath $builtinKeyFile) { break }
    Start-Sleep -Milliseconds 500
}

$extId = ""
# The helper saves its stable data (vault, token, pairing) in %APPDATA%\TrustFive.
# Older installs kept the same file in .service-data; check both.
$idFile = Join-Path $env:APPDATA "TrustFive\extension-id.txt"
if (-not (Test-Path -LiteralPath $idFile)) { $idFile = Join-Path $Dest ".service-data\extension-id.txt" }
if (Test-Path -LiteralPath $idFile) {
    $extId = (Get-Content -LiteralPath $idFile -Raw).Trim()
}

$browser = Find-Browser
$extFolder = Join-Path $Dest "extension"

# The saved extension id can be stale (for example from an older Trust5
# extension). Compare it with the id of the installed extension, or with the
# official Chrome Web Store id, before the launcher opens a chrome-extension://
# page; otherwise the browser shows a blocked page for an id that is not loaded.
$manifestId = ""
try {
    $idScript = Join-Path $Dest "tools\extension-id.mjs"
    if (Test-Path -LiteralPath $idScript) {
        $manifestId = (& $nodeExe $idScript (Join-Path $extFolder "manifest.json") 2>$null | Out-String).Trim()
    }
} catch { }
# Register the native helper host for the installed extension id and the store
# id now, before Chrome opens. Then the extension can wake the helper and start
# the router even when they are not running.
if ($manifestId -match "^[a-p]{32}$") {
    $regScript = Join-Path $Dest "service\register-native-hosts.mjs"
    if (Test-Path -LiteralPath $regScript) {
        try { & $nodeExe $regScript $manifestId | Out-Null } catch { }
    }
}
$hasSavedId = $extId -match "^[a-p]{32}$"
$pairedNow = $hasSavedId -and (($extId -eq $manifestId) -or ($extId -eq $storeId)) -and (-not $updated)
# Skip the store page only when this run copied no extension files and the
# paired copy is the Chrome Web Store one (Chrome updates that copy by itself).
$pairedStore = $pairedNow -and ($extId -eq $storeId)

# Trust5 is published (unlisted) in the Chrome Web Store. Chrome does not let
# this setup add an extension by itself, so open the official listing once.
# Open it also when an old folder copy is paired: the store copy updates by
# itself, and the old folder copy can be removed in chrome://extensions.
if ($WebStoreUrl -and (-not $pairedStore)) {
    Write-Host "Opening the Trust5 page in the Chrome Web Store..."
    if ($extId -eq $storeId) {
        Write-Host "The Chrome Web Store copy is already paired. If the store page shows Remove from Chrome, keep it."
        Write-Host "Open chrome://extensions and click Remove on any old Trust5 card that was loaded from a folder. Keep only the store copy."
    } elseif ($pairedNow) {
        Write-Host "An older folder copy is paired. If the store page shows Remove from Chrome, the store copy is already added."
        Write-Host "Open chrome://extensions and click Remove on any old Trust5 card that was loaded from a folder. Keep only the store copy."
    } else {
        Write-Host "Click Add to Chrome, then Add extension. Trust5 opens and connects by itself."
    }
    Write-Host "Then click the Trust5 icon in the Chrome toolbar (or press Ctrl+E) to open the side panel."
    Write-Host "If the listing is not reachable, open chrome://extensions, turn on Developer mode, click Load unpacked and pick: $extFolder"
    Start-Process $WebStoreUrl
    exit 0
}

if ($pairedStore) {
    Write-Host "Trust5 is installed and paired."
    Write-Host "Click the Trust5 icon in the Chrome toolbar (or press Ctrl+E) to open the side panel."
    Write-Host "Use the Key scanner icon in the side panel to run a scan."
    exit 0
}

if (-not $browser) {
    Write-Host "Chrome or Edge was not found. Opening the Chrome download page."
    Start-Process "https://www.google.com/chrome/"
    exit 0
}
$extPage = "chrome://extensions/"
if ([IO.Path]::GetFileName($browser) -ieq "msedge.exe") { $extPage = "edge://extensions/" }
$browserName = if ($extPage -eq "edge://extensions/") { "Edge" } else { "Chrome" }

if ($pairedNow) {
    # Trust5 is a Chrome side panel, not a desktop app. Open no tab: the user
    # clicks the Trust5 toolbar icon (or Ctrl+E) to open the side panel.
    Write-Host "Trust5 is ready. Click the Trust5 icon in Chrome (or press Ctrl+E) to open the side panel."
    Write-Host "Use the Key scanner icon in the side panel to run a scan."
} else {
    try { Set-Clipboard -Value $extFolder } catch { }
    # Chrome often ignores a chrome:// address passed from outside and opens a
    # blank tab. Open a normal window and tell the user to type the address.
    Start-Process -FilePath $browser
    Write-Host "In $browserName, type this in the address bar and press Enter: $extPage"
    Write-Host "The extension folder path is on your clipboard. Paste it with Ctrl+V in the folder box."
    if ($hasSavedId) {
        Write-Host "ONE STEP IN $($browserName.ToUpper()):"
        Write-Host "1. Find the Trust5 card on the extensions page."
        Write-Host "2. Click the Reload arrow on that card so $browserName loads the new files."
        Write-Host "   If Trust5 is not on that page, turn on Developer mode, click Load unpacked,"
        Write-Host "   press Ctrl+V in the folder box and press Enter."
        Write-Host "3. Click the Trust5 icon in the toolbar (or press Ctrl+E) to open the side panel."
        Write-Host "   $extFolder"
        Write-Host ""
        Write-Host "Then use the Key scanner icon in the side panel to run a scan."
        Write-Host "The Settings page header shows the version."
    } else {
        Write-Host "ONE-TIME STEP IN $($browserName.ToUpper()):"
        Write-Host "1. Turn on Developer mode (top right)."
        Write-Host "2. Click Load unpacked."
        Write-Host "3. In the folder box press Ctrl+V (the path is on your clipboard), then Enter:"
        Write-Host "   $extFolder"
        Write-Host ""
        Write-Host "After you pick the folder, click the Trust5 icon in the toolbar (or press Ctrl+E)."
        Write-Host "In the side panel, click Get started or use the Key scanner icon to scan."
        Write-Host "The Settings page header shows the version."
    }
}
