$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = (Get-Command node.exe -ErrorAction Stop).Source
$taskName = "Trust5 Windows Companion"
$token = [Environment]::GetEnvironmentVariable("TRUST5_COMPANION_TOKEN", "User")
if ([string]::IsNullOrWhiteSpace($token) -or $token.Length -lt 32) {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
    $token = [Convert]::ToHexString($bytes)
    [Environment]::SetEnvironmentVariable("TRUST5_COMPANION_TOKEN", $token, "User")
}
Write-Host "A local API token has been generated and stored in your Windows user environment."
Write-Host "The extension pairing screen will use this token in a later integration step. Do not share it."
$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + (Join-Path $root "src\server.js") + '"') -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description "Trust5 local companion runtime" -Force | Out-Null
Write-Host "Installed scheduled startup task: $taskName"
Write-Host "Sign out and back in, or start the task from Task Scheduler."
