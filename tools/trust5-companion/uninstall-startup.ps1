$ErrorActionPreference = "Stop"
Unregister-ScheduledTask -TaskName "Trust5 Windows Companion" -Confirm:$false -ErrorAction SilentlyContinue
Write-Host "Removed Trust5 Windows Companion startup task."

[Environment]::SetEnvironmentVariable("TRUST5_AUTO_START_WORKER", "0", "User")
