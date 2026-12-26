param(
  [Parameter(Mandatory = $true, Position = 0)]
  [string]$Url,
  [string]$Fields = "",
  [string]$Out = "",
  [switch]$Raw,
  [switch]$LocalOnly
)

# Trust5 helper for api-anything on Windows PowerShell 5.1 and PowerShell 7.
# It runs the api-anything CLI, reads its JSON answer safely, and never makes
# you paste JSON into the prompt. Plain HTTP only (tier 1, no browser).
# -LocalOnly is kept for compatibility: this script is always plain HTTP only.

$ErrorActionPreference = "Stop"

function Fail([string]$message) {
  [Console]::Error.WriteLine($message)
  exit 1
}

function Find-Node {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @()
  if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles "nodejs\node.exe") }
  if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} "nodejs\node.exe") }
  if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe") }
  foreach ($c in $candidates) {
    if (Test-Path -LiteralPath $c) { return $c }
  }
  return $null
}

$node = Find-Node
if (-not $node) {
  Fail "Node.js was not found. Install Node 22.13 or newer from https://nodejs.org, then try again."
}
$nodeDir = Split-Path -Parent $node
$env:PATH = "$nodeDir;$env:PATH"

$versionText = (& $node -p "process.versions.node" 2>$null | Select-Object -First 1)
$versionText = ("$versionText").Trim()
$nodeVersion = $null
try { $nodeVersion = [version]$versionText } catch { $nodeVersion = $null }
if (-not $nodeVersion -or $nodeVersion -lt [version]"22.13.0") {
  Fail "Node $versionText is too old. api-anything needs Node 22.13 or newer. Install a newer Node from https://nodejs.org, then try again."
}

$npxPath = $null
$npxCmd = Get-Command npx.cmd -ErrorAction SilentlyContinue
if ($npxCmd) {
  $npxPath = $npxCmd.Source
} else {
  $nextToNode = Join-Path $nodeDir "npx.cmd"
  if (Test-Path -LiteralPath $nextToNode) { $npxPath = $nextToNode }
}
if (-not $npxPath) {
  Fail "npx was not found next to Node. Install Node from https://nodejs.org (it includes npm and npx), then try again."
}

$cliArgs = @("-y", "api-anything", "call", $Url)
if ($Fields) { $cliArgs += @("--fields", $Fields) }
if ($Out) {
  if ([System.IO.Path]::IsPathRooted($Out)) { $outPath = $Out } else { $outPath = Join-Path (Get-Location).Path $Out }
  $cliArgs += @("--out", $outPath)
}
# Always tier 1: plain HTTP only, no browser window and no profile cookies.
$cliArgs += @("--max-tier", "1")

$outLines = & $npxPath @cliArgs 2>&1 | ForEach-Object { "$_" }
$exitCode = $LASTEXITCODE
$jsonLine = ($outLines | Where-Object { $_.TrimStart().StartsWith("{") } | Select-Object -Last 1)
if (-not $jsonLine) {
  $text = ($outLines -join "`n").Trim()
  if ($text) { [Console]::Error.WriteLine($text) }
  Fail "api-anything did not answer (exit $exitCode). Check your internet connection and the address, then try again."
}

$result = $null
try {
  $result = $jsonLine | ConvertFrom-Json
} catch {
  [Console]::Error.WriteLine($jsonLine)
  Fail "The answer was not valid JSON (exit $exitCode)."
}

if ($result.ok -ne $true) {
  $class = "error"
  if ($result.class) { $class = [string]$result.class }
  $reason = [string]$result.error
  if ($result.reason) { $reason = [string]$result.reason }
  $next = ""
  if ($result.next) { $next = [string]$result.next }
  if (-not $next) {
    $nextLine = ($outLines | Where-Object { $_ -match '^next:\s*' } | Select-Object -Last 1)
    if ($nextLine) { $next = ($nextLine -replace '^next:\s*', '') }
  }
  [Console]::Error.WriteLine("Failed (" + $class + "): " + $reason)
  if ($next) { [Console]::Error.WriteLine("Next: " + $next) }
  exit 1
}

if ($Raw) {
  Write-Output $jsonLine
  exit 0
}

if ($result.path -and $null -ne $result.rows) {
  Write-Output ("Saved " + $result.rows + " rows to " + $result.path + " (tier " + $result.tier + ")")
  exit 0
}

$where = ""
if ($result.resolved -and $result.resolved.site) {
  $where = [string]$result.resolved.site + "/" + [string]$result.resolved.op
}
Write-Output ("ok=True tier=" + $result.tier + " ms=" + $result.ms + " " + $where)

$data = $result.data
if ($null -eq $data) {
  Write-Output "(empty answer)"
  exit 0
}
if ($data -is [System.Array]) {
  $rows = @($data)
  Write-Output ("Rows: " + $rows.Count)
  if ($Fields) {
    $cols = @($Fields.Split(",") | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    $rows | Select-Object -Property $cols | Format-Table -AutoSize | Out-String -Width 200 | Write-Output
  } else {
    $rows | Format-Table -AutoSize | Out-String -Width 200 | Write-Output
  }
} else {
  $data | ConvertTo-Json -Depth 6
}
exit 0
