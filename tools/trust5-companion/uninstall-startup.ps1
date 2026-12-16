$ErrorActionPreference = "Stop"
Unregister-ScheduledTask -TaskName "Trust5 Windows Companion" -Confirm:$false -ErrorAction SilentlyContinue
Write-Host "Removed Trust5 Windows Companion startup task."

[executed on device: DESKTOP-E6D7TMP (08e7ead1-93fb-4284-9a22-a4c63919de08)]