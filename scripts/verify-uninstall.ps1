param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\TrustFive Agent")
)

# Post-uninstall check. Reports whether every TrustFive Agent trace is gone.
$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $PSScriptRoot
$script:failures = 0

function Check-Gone([string]$Label, [bool]$Exists) {
  if ($Exists) {
    Write-Output "FAIL  $Label is still present"
    $script:failures += 1
  } else {
    Write-Output "OK    $Label is gone"
  }
}

$hostName = "co.uk.trustfive.bridge"
$regKeys = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostName",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$hostName",
  "HKCU:\Software\Chromium\NativeMessagingHosts\$hostName"
)
foreach ($key in $regKeys) {
  Check-Gone "Registry $key" (Test-Path $key)
}
Check-Gone "Registry HKCU:\Software\TrustFive" (Test-Path "HKCU:\Software\TrustFive")
Check-Gone "%APPDATA%\TrustFive" (Test-Path (Join-Path $env:APPDATA "TrustFive"))
Check-Gone "Install folder $InstallDir" (Test-Path $InstallDir)

$removeScript = Join-Path $Root "apps\desktop\src-tauri\windows\remove-mcp-entries.ps1"
if (Test-Path $removeScript) {
  & $removeScript -ReportOnly | ForEach-Object { Write-Output $_ }
  if ($LASTEXITCODE -ne 0) { $script:failures += 1 }
} else {
  Check-Gone "MCP cleanup script" $true
}

if ($script:failures -gt 0) {
  Write-Output "Uninstall verification FAILED: $script:failures item(s) need cleanup."
  exit 1
}
Write-Output "Uninstall verification passed: registry keys, %APPDATA%\TrustFive, install folder and MCP entries are clean."
exit 0
