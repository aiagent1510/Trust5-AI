# Remove TrustFive MCP entries from user tool configs. Used by uninstall and
# by scripts/verify-uninstall.ps1. Only entries whose name starts with
# trust5, trustfive or free-llm are touched. Every other entry is kept.

param(
  [switch]$ReportOnly
)

$ErrorActionPreference = "SilentlyContinue"
$files = @(
  (Join-Path $env:USERPROFILE ".claude.json"),
  (Join-Path $env:APPDATA "Claude\claude_desktop_config.json"),
  (Join-Path $env:APPDATA "Code\User\mcp.json")
)
$pattern = '\s*"(trust5|trustfive|free-llm)[^"]*"\s*:\s*\{[^{}]*\}\s*,?'
$found = @()

foreach ($file in $files) {
  if (-not (Test-Path $file)) { continue }
  $raw = Get-Content -Raw $file
  if (-not $raw) { continue }
  if ($raw -match $pattern) {
    $found += $file
    if (-not $ReportOnly) {
      $new = [regex]::Replace($raw, $pattern, '')
      Set-Content -Path $file -Value $new -Encoding UTF8
    }
  }
}

$legacy = Join-Path $env:USERPROFILE ".trustfive"
if (Test-Path $legacy) {
  $found += $legacy
  if (-not $ReportOnly) {
    Remove-Item -Recurse -Force $legacy
  }
}

if ($ReportOnly) {
  if ($found.Count -eq 0) {
    Write-Output "MCP entries: clean"
    exit 0
  } else {
    Write-Output ("MCP entries remain: " + ($found -join ", "))
    exit 1
  }
}

Write-Output ("Removed TrustFive MCP entries from " + $found.Count + " location(s).")
