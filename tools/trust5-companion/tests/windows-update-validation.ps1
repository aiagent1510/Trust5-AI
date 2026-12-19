$ErrorActionPreference='Stop'
$p=Join-Path $PSScriptRoot '..\Update-Trust5.ps1'; $tokens=$null; $errors=$null
[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $p),[ref]$tokens,[ref]$errors)|Out-Null
if($errors.Count){$errors|Format-List|Out-String|Write-Error}
$s=Get-Content $p -Raw
if($s.IndexOf('Get-FileHash') -gt $s.IndexOf('Move-Item $InstallRoot')){throw 'Checksum must precede replacement.'}
foreach($x in @('rolling-back','Wait-Health','Start-ScheduledTask','Stop-ScheduledTask','Chrome-Extension')){if($s -notmatch [regex]::Escape($x)){throw "Missing updater safety step: $x"}}
Write-Host 'PowerShell updater syntax and safety checks passed.'

# Exercise the real updater entry point on Windows with a deliberately unreachable HTTPS
# endpoint. This proves a download failure cannot remove or alter the installed files.
$tempRoot=Join-Path $env:TEMP ('trust5-update-negative-'+[guid]::NewGuid().ToString('N'))
$install=Join-Path $tempRoot 'installed-companion'
$localAppData=Join-Path $tempRoot 'localappdata'
New-Item -ItemType Directory -Path $install -Force | Out-Null
New-Item -ItemType Directory -Path $localAppData -Force | Out-Null
Set-Content -Path (Join-Path $install 'preserve-me.txt') -Value 'existing-install'
$oldLocalAppData=$env:LOCALAPPDATA
try {
 $env:LOCALAPPDATA=$localAppData
 try { & (Resolve-Path $p) -PackageUrl 'https://127.0.0.1:1/unreachable.zip' -ExpectedSha256 ('0'*64) -InstallRoot $install; throw 'Expected download failure did not occur.' } catch {
   if($_.Exception.Message -eq 'Expected download failure did not occur.'){throw}
 }
 $marker=Get-Content (Join-Path $install 'preserve-me.txt') -Raw
 if($marker.Trim() -ne 'existing-install'){throw 'Updater changed the existing installation after a download failure.'}
 Write-Host 'Windows updater negative integration test passed: pre-install download failure preserved the current installation.'
} finally {
 $env:LOCALAPPDATA=$oldLocalAppData
 Remove-Item $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
