param(
  [string]$Version = "",
  [string]$Target = "x86_64-pc-windows-msvc",
  [switch]$SkipTests
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Lock = Get-Content (Join-Path $Root "versions.lock.json") -Raw | ConvertFrom-Json
if (-not $Version) { $Version = [string]$Lock.agentVersion }

Push-Location $Root
try {
  node scripts/verify-pins.mjs --online
  if ($LASTEXITCODE -ne 0) { throw "verify-pins failed" }

  if (-not $SkipTests) {
    $tests = Get-ChildItem -Path (Join-Path $Root "packages") -Recurse -Filter "*.test.mjs"
    foreach ($test in $tests) {
      node --test $test.FullName
      if ($LASTEXITCODE -ne 0) { throw "Test failed: $($test.FullName)" }
    }
  }

  node scripts/prepare-node.mjs
  if ($LASTEXITCODE -ne 0) { throw "prepare-node failed" }

  node scripts/prepare-resources.mjs
  if ($LASTEXITCODE -ne 0) { throw "prepare-resources failed" }

  node scripts/build-bridge-exe.mjs
  if ($LASTEXITCODE -ne 0) { throw "build-bridge-exe failed" }

  Push-Location (Join-Path $Root "apps\desktop")
  try {
    if (Test-Path package-lock.json) { npm ci } else { npm install }
    if ($LASTEXITCODE -ne 0) { throw "npm install for apps/desktop failed" }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
    npx tauri build --target $Target
    if ($LASTEXITCODE -ne 0) { throw "Tauri build failed" }
  } finally {
    Pop-Location
  }

  $TargetDir = Join-Path $Root "apps\desktop\src-tauri\target\$Target"
  $Installer = Get-ChildItem -Path $TargetDir -Recurse -Filter "*setup.exe" |
    Where-Object { $_.FullName -match "nsis" } |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if (-not $Installer) { throw "NSIS installer was not produced." }

  $Dist = Join-Path $Root "dist"
  New-Item -ItemType Directory -Force -Path $Dist | Out-Null
  $InstallerOut = Join-Path $Dist "TrustFive-Agent-$Version-setup.exe"
  Copy-Item $Installer.FullName $InstallerOut -Force

  $thumb = $env:TRUST5_WINDOWS_CERT_THUMBPRINT
  if ($thumb) {
    $signFiles = @(
      $InstallerOut,
      (Join-Path $Root "apps\desktop\src-tauri\binaries\node-x86_64-pc-windows-msvc.exe"),
      (Join-Path $Root "apps\desktop\src-tauri\resources\bridge\trustfive-bridge.exe")
    )
    $appExe = Join-Path $TargetDir "release\trustfive-agent.exe"
    if (Test-Path $appExe) { $signFiles += $appExe }
    foreach ($file in $signFiles) {
      if (-not (Test-Path $file)) { continue }
      & signtool sign /tr http://timestamp.digicert.com /td sha256 /fd sha256 /sha1 $thumb $file
      if ($LASTEXITCODE -ne 0) { throw "signtool failed for $file" }
    }
    Write-Output "[build-installer] Signed installer and binaries with certificate $thumb."
  } elseif ($env:TRUST5_REQUIRE_SIGNING -eq "1") {
    throw "TRUST5_WINDOWS_CERT_THUMBPRINT is missing. Signed release builds require a certificate."
  } else {
    Write-Warning "Unsigned build: SmartScreen will warn users. Set TRUST5_WINDOWS_CERT_THUMBPRINT for release."
  }

  & (Join-Path $PSScriptRoot "build-portable-zip.ps1") -Version $Version
  if ($LASTEXITCODE -ne 0) { throw "Portable zip build failed" }

  Write-Output "[build-installer] OK: $InstallerOut"
  Write-Output "[build-installer] OK: $(Join-Path $Dist "TrustFive-Portable-$Version.zip")"
} finally {
  Pop-Location
}
