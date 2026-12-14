$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = (Get-Command node.exe -ErrorAction Stop).Source
$taskName = "Trust5 Windows Companion"
$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + (Join-Path $root "src\server.js") + '"') -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
Write-Host "Set TRUST5_COMPANION_TOKEN securely before installing startup. This script does not create or store a token."
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description "Trust5 local companion runtime" -Force | Out-Null
Write-Host "Installed scheduled startup task: $taskName"
