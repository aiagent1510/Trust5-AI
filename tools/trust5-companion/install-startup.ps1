[CmdletBinding()]
param([string]$ExtensionId = "")
$ErrorActionPreference = "Stop"
$sourceRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$packageRoot = Split-Path -Parent (Split-Path -Parent $sourceRoot)
$sourceExtension = Join-Path $packageRoot "extensions\chrome"
$configDir = Join-Path $env:LOCALAPPDATA "Trust5"
$configPath = Join-Path $configDir "companion-config.json"
$secureConfigPath = Join-Path $configDir "companion-config.dpapi"
$installRoot = Join-Path $configDir "Companion"
$extensionRoot = Join-Path $configDir "Chrome-Extension"
$node = (Get-Command node.exe -ErrorAction Stop).Source
$taskName = "Trust5 Windows Companion"

if (-not (Test-Path (Join-Path $sourceRoot "src\server.js"))) {
    throw "Run this setup script from the complete Trust5 release package or the installed Companion folder."
}

New-Item -ItemType Directory -Path $configDir -Force | Out-Null

# Stop the old task before replacing binaries or changing the CORS allowlist.
$existingTask = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existingTask -and $existingTask.State -eq "Running") {
    Stop-ScheduledTask -TaskName $taskName
    $stopDeadline = (Get-Date).AddSeconds(20)
    do {
        $listener = Get-NetTCPConnection -LocalPort 43127 -State Listen -ErrorAction SilentlyContinue
        if (-not $listener) { break }
        Start-Sleep -Milliseconds 400
    } while ((Get-Date) -lt $stopDeadline)
    if ($listener) { throw "The existing Trust5 Companion did not release port 43127." }
}

function Install-PackageFolder([string]$Source,[string]$Destination) {
    if (-not (Test-Path $Source)) { throw "Trust5 package folder is missing: $Source" }
    $sourceFull = (Resolve-Path $Source).Path.TrimEnd('\')
    if (Test-Path $Destination) {
        $destinationFull = (Resolve-Path $Destination).Path.TrimEnd('\')
        if ([string]::Equals($sourceFull,$destinationFull,[StringComparison]::OrdinalIgnoreCase)) { return }
    }
    $stage = Join-Path $configDir ('.trust5-install-stage-' + [guid]::NewGuid().ToString('N'))
    $backup = Join-Path $configDir ('.trust5-install-backup-' + [guid]::NewGuid().ToString('N'))
    $hadBackup = $false
    try {
        New-Item -ItemType Directory -Path $stage -Force | Out-Null
        Copy-Item (Join-Path $Source '*') $stage -Recurse -Force
        if (Test-Path $Destination) {
            Move-Item $Destination $backup
            $hadBackup = $true
        }
        try {
            Move-Item $stage $Destination
        } catch {
            if (Test-Path $Destination) { Remove-Item $Destination -Recurse -Force -ErrorAction SilentlyContinue }
            if ($hadBackup -and (Test-Path $backup)) { Move-Item $backup $Destination }
            throw
        }
        if ($hadBackup) { Remove-Item $backup -Recurse -Force -ErrorAction SilentlyContinue }
    } finally {
        if (Test-Path $stage) { Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

# Install into stable per-user folders. Chrome must load the extension from this same
# Chrome-Extension folder so future updater replacements update the folder Chrome uses.
Install-PackageFolder $sourceRoot $installRoot
if (-not (Test-Path (Join-Path $installRoot "src\verifyPackageSignature.js")) -or -not (Test-Path (Join-Path $installRoot "release-public-key.pem"))) {
    throw "The installed Companion is missing the pinned release signature verifier or public key."
}
if (Test-Path (Join-Path $sourceExtension "manifest.json")) {
    Install-PackageFolder $sourceExtension $extensionRoot
} elseif (-not (Test-Path (Join-Path $extensionRoot "manifest.json"))) {
    throw "The release package must include extensions\chrome\manifest.json."
}
if (-not (Test-Path (Join-Path $extensionRoot "dist\background.bundle.js"))) {
    throw "The installed Chrome extension is incomplete; dist\background.bundle.js is missing."
}

if ($ExtensionId -notmatch '^[a-p]{32}$') {
    Write-Host "In Chrome, enable Developer mode and choose Load unpacked."
    Write-Host "Select this folder: $extensionRoot"
    Write-Host "Then copy the Trust5 extension ID shown on chrome://extensions."
    if ([string]::IsNullOrWhiteSpace($ExtensionId)) {
        $ExtensionId = Read-Host "Paste the Trust5 extension ID from chrome://extensions"
    }
}
if ($ExtensionId -notmatch '^[a-p]{32}$') {
    throw "Invalid Chrome extension ID. The 32-character ID must use letters a through p."
}

$token = ""
if (Test-Path $secureConfigPath) {
    try {
        $dpapiScript = Join-Path $sourceRoot "Dpapi-Config.ps1"
        $previousPayload = $env:TRUST5_DPAPI_PAYLOAD
        try {
            $env:TRUST5_DPAPI_PAYLOAD = (Get-Content $secureConfigPath -Raw).Trim()
            $plain = & powershell.exe -NoLogo -NoProfile -NonInteractive -File $dpapiScript -Mode unprotect
            if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace(($plain -join ""))) { throw "DPAPI decryption failed." }
            $existing = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($plain -join "").Trim())) | ConvertFrom-Json
        } finally {
            if ($null -eq $previousPayload) { Remove-Item Env:TRUST5_DPAPI_PAYLOAD -ErrorAction SilentlyContinue }
            else { $env:TRUST5_DPAPI_PAYLOAD = $previousPayload }
        }
        if ($existing.token -is [string] -and $existing.token.Length -ge 32) { $token = $existing.token }
    } catch {
        throw "Existing DPAPI-protected Trust5 Companion configuration is unreadable. It was not overwritten."
    }
} elseif (Test-Path $configPath) {
    try {
        $existing = Get-Content $configPath -Raw | ConvertFrom-Json
        if ($existing.token -is [string] -and $existing.token.Length -ge 32) { $token = $existing.token }
    } catch {
        throw "Existing Trust5 Companion configuration is unreadable. It was not overwritten."
    }
}
if ([string]::IsNullOrWhiteSpace($token)) {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $token = [BitConverter]::ToString($bytes).Replace("-", "").ToLowerInvariant()
}

# Protect the pairing token and extension ID with Windows DPAPI CurrentUser.
$config = @{ schemaVersion = 2; token = $token; extensionId = $ExtensionId }
$json = $config | ConvertTo-Json -Compress
$dpapiScript = Join-Path $sourceRoot "Dpapi-Config.ps1"
if (-not (Test-Path $dpapiScript)) { throw "Trust5 DPAPI helper is missing: $dpapiScript" }
$previousPayload = $env:TRUST5_DPAPI_PAYLOAD
try {
    $env:TRUST5_DPAPI_PAYLOAD = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))
    $protectedConfig = & powershell.exe -NoLogo -NoProfile -NonInteractive -File $dpapiScript -Mode protect
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace(($protectedConfig -join ""))) { throw "Windows DPAPI could not protect the Companion configuration." }
    [System.IO.File]::WriteAllText($secureConfigPath, ($protectedConfig -join "").Trim(), [System.Text.UTF8Encoding]::new($false))
} finally {
    if ($null -eq $previousPayload) { Remove-Item Env:TRUST5_DPAPI_PAYLOAD -ErrorAction SilentlyContinue }
    else { $env:TRUST5_DPAPI_PAYLOAD = $previousPayload }
}
$acl = Get-Acl $secureConfigPath
$acl.SetAccessRuleProtection($true, $false)
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$rule = New-Object -TypeName System.Security.AccessControl.FileSystemAccessRule -ArgumentList @($identity, [Security.AccessControl.FileSystemRights]::FullControl, [Security.AccessControl.AccessControlType]::Allow)
$acl.SetAccessRule($rule)
Set-Acl -Path $secureConfigPath -AclObject $acl
# Remove legacy plaintext only after the encrypted replacement and ACL are durable.
if (Test-Path $configPath) { Remove-Item $configPath -Force }

$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + (Join-Path $installRoot "src\server.js") + '"') -WorkingDirectory $installRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description "Trust5 local companion runtime" -Force | Out-Null
Start-ScheduledTask -TaskName $taskName

$ready = $false
$deadline = (Get-Date).AddSeconds(15)
do {
    try {
        $health = Invoke-RestMethod "http://127.0.0.1:43127/v1/health" -TimeoutSec 2
        if ($health.ok -and $health.authenticated) { $ready = $true; break }
    } catch {}
    Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)

Write-Host "Installed and started: $taskName"
Write-Host "Companion folder: $installRoot"
Write-Host "Load the unpacked Chrome extension from: $extensionRoot"
Write-Host "Trust5 extension ID configured: $ExtensionId"
if (-not $ready) {
    Write-Warning "The Companion did not become healthy. Check Task Scheduler and the Trust5 Companion logs before pairing."
}
Write-Host ""
Write-Host "Copy this local pairing token into Trust5 > Options > Privacy & keys > Local companion pairing token:"
Write-Host $token
Write-Warning "This token grants access to your local Companion. Do not share it or paste it into a public chat."
