$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$taskName = "Trust5 Windows Companion"
$node = (Get-Command node.exe -ErrorAction Stop).Source
$manifest = Get-Content -LiteralPath (Join-Path $root "package.json") -Raw | ConvertFrom-Json
if ($manifest.name -ne "trust5-windows-companion" -or $manifest.version -ne "1.0.1") {
    throw "This bootstrap script must be run from the Trust5 Companion 1.0.1 package."
}
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if (-not $task -or -not $task.Actions -or $task.Actions.Count -lt 1) {
    throw "The existing Trust5 Companion startup task was not found. Run install-startup.ps1 for a first installation."
}
$oldAction = $task.Actions[0]
$port = if ($env:TRUST5_COMPANION_PORT) { $env:TRUST5_COMPANION_PORT } else { "43127" }
$newAction = New-ScheduledTaskAction -Execute $node -Argument ('"' + (Join-Path $root "src\server.js") + '"') -WorkingDirectory $root
try {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    $stopped = $false
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Seconds 1
        $state = (Get-ScheduledTask -TaskName $taskName).State
        if ($state -ne "Running") { $stopped = $true; break }
    }
    if (-not $stopped) { throw "The old Companion process did not stop in time." }
    Set-ScheduledTask -TaskName $taskName -Action $newAction | Out-Null
    Start-ScheduledTask -TaskName $taskName
    $healthy = $false
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Seconds 2
        try {
            $health = Invoke-RestMethod -Uri ("http://127.0.0.1:" + $port + "/v1/health") -TimeoutSec 2
            if ($health.ok -and $health.version -eq $manifest.version) { $healthy = $true; break }
        } catch {}
    }
    if (-not $healthy) { throw "Companion 1.0.1 did not become healthy." }
    Write-Host "Trust5 Companion upgraded successfully to $($manifest.version)." -ForegroundColor Green
} catch {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Set-ScheduledTask -TaskName $taskName -Action $oldAction | Out-Null
    Start-ScheduledTask -TaskName $taskName
    throw "Bootstrap failed. The previous Companion startup action has been restored. $($_.Exception.Message)"
}
