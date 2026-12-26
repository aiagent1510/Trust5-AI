param(
  [string]$Version = "",
  [string]$Configuration = "release"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Lock = Get-Content (Join-Path $Root "versions.lock.json") -Raw | ConvertFrom-Json
if (-not $Version) { $Version = [string]$Lock.agentVersion }

$ExtId = [string]$Lock.extensionId
if ($ExtId -notmatch '^[a-p]{32}$') { throw "versions.lock.json extensionId is invalid." }

$Exe = Join-Path $Root "apps\desktop\src-tauri\target\x86_64-pc-windows-msvc\$Configuration\trustfive-agent.exe"
if (-not (Test-Path $Exe)) { $Exe = Join-Path $Root "apps\desktop\src-tauri\target\$Configuration\trustfive-agent.exe" }
if (-not (Test-Path $Exe)) { throw "TrustFive.exe not found. Build the Tauri app first." }

$NodeExe = Join-Path $Root "apps\desktop\src-tauri\binaries\node-x86_64-pc-windows-msvc.exe"
if (-not (Test-Path $NodeExe)) { throw "node.exe not found. Run scripts/prepare-node.mjs." }

$BridgeExe = Join-Path $Root "apps\desktop\src-tauri\resources\bridge\trustfive-bridge.exe"
if (-not (Test-Path $BridgeExe)) { throw "trustfive-bridge.exe not found. Run scripts/build-bridge-exe.mjs." }

$StageRoot = Join-Path $Root "dist\portable"
$Stage = Join-Path $StageRoot "TrustFive-Portable"
if (Test-Path $StageRoot) { Remove-Item -Recurse -Force $StageRoot }
New-Item -ItemType Directory -Force -Path $Stage | Out-Null

Copy-Item $Exe (Join-Path $Stage "TrustFive.exe")
Copy-Item $NodeExe (Join-Path $Stage "node.exe")
Copy-Item -Recurse (Join-Path $Root "apps\desktop\src-tauri\resources\scanner") (Join-Path $Stage "scanner")
Copy-Item -Recurse (Join-Path $Root "apps\desktop\src-tauri\resources\vault") (Join-Path $Stage "vault")
Copy-Item -Recurse (Join-Path $Root "apps\desktop\src-tauri\resources\bridge") (Join-Path $Stage "bridge")
Copy-Item (Join-Path $Root "apps\desktop\src-tauri\windows\remove-mcp-entries.ps1") (Join-Path $Stage "remove-mcp-entries.ps1")

foreach ($Name in @("install-bridge.cmd", "uninstall-bridge.cmd", "start.cmd")) {
  $Source = Join-Path $Root "scripts\templates\$Name"
  $Text = Get-Content $Source -Raw
  $Text = $Text.Replace("__EXTENSION_ID__", $ExtId)
  if ($Text -match "__EXTENSION_ID__") { throw "Extension id placeholder still in $Name" }
  Set-Content -Path (Join-Path $Stage $Name) -Value $Text -Encoding ASCII -NoNewline
}

$Zip = Join-Path $Root "dist\TrustFive-Portable-$Version.zip"
if (Test-Path $Zip) { Remove-Item -Force $Zip }
Compress-Archive -Path (Join-Path $Stage "*") -DestinationPath $Zip -CompressionLevel Optimal
Write-Output "[build-portable] OK: $Zip"
