[CmdletBinding()]
param(
    [ValidateSet("stable", "beta")]
    [string]$Channel = "stable"
)

$ErrorActionPreference = "Stop"
$script:Trust5ReleaseApi = "https://api.github.com/repos/aiagent1510/Trust5-AI/releases?per_page=100"
$script:Trust5AssetName = "Trust5-Platform-Companion-Windows.zip"
$script:Trust5TaskName = "Trust5 Windows Companion"

function Get-Trust5LatestRelease {
    param([string]$ReleaseChannel = "stable")
    $headers = @{ "User-Agent" = "Trust5-Windows-Companion-Updater"; "Accept" = "application/vnd.github+json" }
    $releases = Invoke-RestMethod -Uri $script:Trust5ReleaseApi -Headers $headers -Method Get -TimeoutSec 20
    $valid = @($releases | Where-Object {
        $_ -and -not $_.draft -and ($ReleaseChannel -eq "beta" -or -not $_.prerelease) -and
        $_.tag_name -match '^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$'
    } | Sort-Object published_at -Descending)
    if ($valid.Count -eq 0) { throw "No Trust5 $ReleaseChannel Companion release is published." }
    return $valid[0]
}

function Get-Trust5ReleaseAsset {
    param([Parameter(Mandatory = $true)]$Release)
    $asset = @($Release.assets | Where-Object { $_.name -ceq $script:Trust5AssetName }) | Select-Object -First 1
    if (-not $asset) { throw "The selected Trust5 release has no $script:Trust5AssetName asset." }
    $uri = $null
    if (-not [Uri]::TryCreate([string]$asset.browser_download_url, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Scheme -ne "https" -or $uri.Host -ne "github.com" -or
        $uri.AbsolutePath -notlike "/aiagent1510/Trust5-AI/releases/download/*") {
        throw "The Windows Companion asset URL is not from the official Trust5 GitHub repository."
    }
    if ($asset.size -isnot [long] -and $asset.size -isnot [int] -or [long]$asset.size -lt 1 -or [long]$asset.size -gt 209715200) {
        throw "The release asset has an invalid or excessive size."
    }
    if ([string]$asset.digest -notmatch '^sha256:([a-fA-F0-9]{64})$') {
        throw "The GitHub release asset has no published SHA-256 digest; refusing to update."
    }
    return [pscustomobject]@{ Name = $script:Trust5AssetName; Url = $uri.AbsoluteUri; Size = [long]$asset.size; Sha256 = $Matches[1].ToLowerInvariant() }
}

function Stop-Trust5ScheduledTask {
    $task = Get-ScheduledTask -TaskName $script:Trust5TaskName -ErrorAction SilentlyContinue
    if (-not $task) { throw "The Trust5 Companion startup task is not installed. Run install-startup.ps1 first." }
    Stop-ScheduledTask -TaskName $script:Trust5TaskName -ErrorAction SilentlyContinue
    $deadline = (Get-Date).AddSeconds(20)
    do {
        Start-Sleep -Milliseconds 250
        $state = (Get-ScheduledTask -TaskName $script:Trust5TaskName -ErrorAction Stop).State
    } while ($state -eq "Running" -and (Get-Date) -lt $deadline)
    if ($state -eq "Running") { throw "The Companion did not stop cleanly; existing files were left untouched." }
}

function Start-Trust5ScheduledTask {
    Start-ScheduledTask -TaskName $script:Trust5TaskName -ErrorAction Stop
}

function Test-Trust5CompanionHealth {
    param([int]$TimeoutSeconds = 30)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        try {
            $response = Invoke-RestMethod -Uri "http://127.0.0.1:43127/v1/health" -Method Get -TimeoutSec 2
            if ($response.ok -eq $true) { return $true }
        } catch { }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    return $false
}

function Invoke-Trust5CompanionUpdate {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Release,
        [string]$InstallRoot = $PSScriptRoot,
        [scriptblock]$Download = $null,
        [scriptblock]$StopTask = ${function:Stop-Trust5ScheduledTask},
        [scriptblock]$StartTask = ${function:Start-Trust5ScheduledTask},
        [scriptblock]$HealthCheck = ${function:Test-Trust5CompanionHealth}
    )
    $root = [IO.Path]::GetFullPath($InstallRoot).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    if (-not (Test-Path -LiteralPath (Join-Path $root "src/server.js") -PathType Leaf)) { throw "InstallRoot is not an installed Trust5 Companion directory." }
    $asset = Get-Trust5ReleaseAsset -Release $Release
    $parent = Split-Path -Parent $root
    $id = [Guid]::NewGuid().ToString("N")
    $downloadPath = Join-Path $parent (".trust5-update-" + $id + ".zip")
    $stagingPath = Join-Path $parent (".trust5-stage-" + $id)
    $backupPath = $root + ".backup-" + (Get-Date -Format "yyyyMMdd-HHmmss")
    $failedPath = $root + ".failed-" + $id
    $swapped = $false
    try {
        if ($Download) { & $Download $asset $downloadPath }
        else { Invoke-WebRequest -Uri $asset.Url -OutFile $downloadPath -UseBasicParsing -MaximumRedirection 5 -TimeoutSec 120 }
        $download = Get-Item -LiteralPath $downloadPath -ErrorAction Stop
        if ([long]$download.Length -ne $asset.Size) { throw "Downloaded package size does not match the official release metadata." }
        $actualHash = (Get-FileHash -LiteralPath $downloadPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -cne $asset.Sha256) { throw "Downloaded package SHA-256 does not match the official release metadata." }

        New-Item -ItemType Directory -Path $stagingPath -Force | Out-Null
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive = [System.IO.Compression.ZipFile]::OpenRead($downloadPath)
        try {
            if ($archive.Entries.Count -gt 10000) { throw "Companion archive contains too many entries." }
            $expandedBytes = [long]0
            foreach ($entry in $archive.Entries) {
                $normalized = ([string]$entry.FullName).Replace('\', '/')
                if ([string]::IsNullOrWhiteSpace($normalized) -or $normalized.StartsWith('/') -or $normalized -match '(^|/)\.\.(?:/|$)' -or $normalized -match '^[A-Za-z]:' -or $normalized -notlike 'Trust5-Platform-Companion/*') { throw "Companion archive contains an unsafe path." }
                if (($entry.ExternalAttributes -band 0xF0000000) -eq 0xA0000000) { throw "Companion archive contains a symbolic link." }
                $expandedBytes += [long]$entry.Length
                if ($expandedBytes -gt 500MB) { throw "Companion archive expands beyond the safe size limit." }
            }
        } finally { $archive.Dispose() }
        Expand-Archive -LiteralPath $downloadPath -DestinationPath $stagingPath -Force
        $stagedRoot = Join-Path $stagingPath "Trust5-Platform-Companion"
        foreach ($required in @("package.json", "install-startup.ps1", "uninstall-startup.ps1", "src/server.js")) {
            if (-not (Test-Path -LiteralPath (Join-Path $stagedRoot $required) -PathType Leaf)) { throw "Verified archive is missing required Companion file: $required" }
        }
        $package = Get-Content -LiteralPath (Join-Path $stagedRoot "package.json") -Raw | ConvertFrom-Json
        if ($package.name -ne "trust5-windows-companion" -or [string]$package.version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$') { throw "Downloaded package metadata does not identify a supported Trust5 Companion release." }
        $installedPackage = Get-Content -LiteralPath (Join-Path $root "package.json") -Raw | ConvertFrom-Json
        if ([string]$installedPackage.version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$') { throw "Installed Companion version cannot be safely compared; refusing downgrade risk." }
        if ([version]$package.version -le [version]$installedPackage.version) { throw "The published Companion package is not newer than the installed version." }

        & $StopTask
        try { Move-Item -LiteralPath $root -Destination $backupPath -ErrorAction Stop }
        catch { & $StartTask; throw }
        try {
            Move-Item -LiteralPath $stagedRoot -Destination $root -ErrorAction Stop
            $swapped = $true
            & $StartTask
            if (-not (& $HealthCheck)) { throw "The updated Companion did not pass its post-restart health check." }
        } catch {
            & $StopTask
            if (Test-Path -LiteralPath $root) { Move-Item -LiteralPath $root -Destination $failedPath -ErrorAction SilentlyContinue }
            if (Test-Path -LiteralPath $backupPath) { Move-Item -LiteralPath $backupPath -Destination $root -ErrorAction Stop }
            $swapped = $false
            & $StartTask
            throw "Update failed and the previous Companion was restored. Recovery details: $($_.Exception.Message)"
        }
        return [pscustomobject]@{ Updated = $true; Tag = [string]$Release.tag_name; Sha256 = $actualHash; BackupPath = $backupPath }
    } finally {
        Remove-Item -LiteralPath $downloadPath -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $stagingPath -Recurse -Force -ErrorAction SilentlyContinue
        if (-not $swapped) { Remove-Item -LiteralPath $failedPath -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

if ($MyInvocation.InvocationName -ne ".") {
    try {
        $release = Get-Trust5LatestRelease -ReleaseChannel $Channel
        $result = Invoke-Trust5CompanionUpdate -Release $release -InstallRoot $PSScriptRoot
        Write-Host ("Trust5 Companion updated to " + $result.Tag + ". SHA-256: " + $result.Sha256)
        Write-Host ("Previous installation retained at: " + $result.BackupPath)
        Write-Host "User configuration and the Companion data directory were not replaced."
    } catch {
        Write-Error $_
        exit 1
    }
}
