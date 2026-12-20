$ErrorActionPreference='Stop'
$updater=Join-Path $PSScriptRoot '..\Update-Trust5.ps1'
$tokens=$null; $errors=$null
[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $updater),[ref]$tokens,[ref]$errors)|Out-Null
if($errors.Count){$errors|Format-List|Out-String|Write-Error}
$updaterText=Get-Content $updater -Raw
if($updaterText.IndexOf('Get-FileHash') -gt $updaterText.IndexOf('Move-Item $InstallRoot')){throw 'Checksum must precede replacement.'}
foreach($required in @('rolling-back','Wait-Health','Start-ScheduledTask','Stop-ScheduledTask','Chrome-Extension','[string]$task.State','installTouched','extensionTouched','rollbackProblems','UTF8Encoding]::new($false)','SignatureUrl','verifyPackageSignature.js','release-public-key.pem','$LASTEXITCODE')){
 if($updaterText -notmatch [regex]::Escape($required)){throw "Missing updater safety step: $required"}
}
if($updaterText -match 'Get-ScheduledTaskInfo[^\r\n]*\.State'){throw 'Scheduled-task state must be read from Get-ScheduledTask, not Get-ScheduledTaskInfo.'}
if($updaterText -match 'Set-Content -Path \$statusFile -Encoding UTF8'){throw 'Status JSON must be written without a UTF-8 BOM for Node JSON.parse compatibility.'}

$setup=Join-Path $PSScriptRoot '..\install-startup.ps1'
$setupTokens=$null; $setupErrors=$null
[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $setup),[ref]$setupTokens,[ref]$setupErrors)|Out-Null
if($setupErrors.Count){$setupErrors|Format-List|Out-String|Write-Error}
$setupText=Get-Content $setup -Raw
foreach($required in @('RandomNumberGenerator]::Create()','FileSystemAccessRule','Start-ScheduledTask','Stop-ScheduledTask','Get-NetTCPConnection','companion-config.json','verifyPackageSignature.js','release-public-key.pem','^[a-p]{32}$')){
 if($setupText -notmatch [regex]::Escape($required)){throw "Missing Companion setup requirement: $required"}
}
if($setupText.Contains('RandomNumberGenerator]::Fill') -or $setupText.Contains('ToHexString(')){throw 'Setup must remain compatible with Windows PowerShell 5.1/.NET Framework.'}
$dpapi=Join-Path $PSScriptRoot '..\\Dpapi-Config.ps1'
$dpapiTokens=$null; $dpapiErrors=$null
[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $dpapi),[ref]$dpapiTokens,[ref]$dpapiErrors)|Out-Null
if($dpapiErrors.Count){$dpapiErrors|Format-List|Out-String|Write-Error}
$dpapiText=Get-Content $dpapi -Raw
foreach($required in @('CryptProtectData','CryptUnprotectData','crypt32.dll','Trust5DpapiNative')){
 if($dpapiText -notmatch [regex]::Escape($required)){throw "Missing native DPAPI implementation: $required"}
}
if($dpapiText -match 'CRYPTPROTECT_LOCAL_MACHINE|ConvertTo-SecureString'){throw 'DPAPI must remain user-scoped and must not depend on the PowerShell Security module.'}
if($setupText -notmatch [regex]::Escape('Dpapi-Config.ps1')){throw 'Companion setup must use the shared native DPAPI helper.'}

Write-Host 'PowerShell updater and Companion setup syntax/safety checks passed.'

# Exercise the real updater entry point with a deliberately unreachable HTTPS endpoint.
# The existing installation must remain untouched when a download fails before mutation.
$tempRoot=Join-Path $env:TEMP ('trust5-update-negative-'+[guid]::NewGuid().ToString('N'))
$install=Join-Path $tempRoot 'installed-companion'
$localAppData=Join-Path $tempRoot 'localappdata'
New-Item -ItemType Directory -Path $install -Force | Out-Null
New-Item -ItemType Directory -Path $localAppData -Force | Out-Null
Set-Content -Path (Join-Path $install 'preserve-me.txt') -Value 'existing-install'
$oldLocalAppData=$env:LOCALAPPDATA
try {
 $env:LOCALAPPDATA=$localAppData
 try {
  & (Resolve-Path $updater) -PackageUrl 'https://127.0.0.1:1/unreachable.zip' -SignatureUrl 'https://127.0.0.1:1/unreachable.sig' -ExpectedSha256 ('0'*64) -InstallRoot $install
  throw 'Expected download failure did not occur.'
 } catch {
  if($_.Exception.Message -eq 'Expected download failure did not occur.'){throw}
 }
 $marker=Get-Content (Join-Path $install 'preserve-me.txt') -Raw
 if($marker.Trim() -ne 'existing-install'){throw 'Updater changed the existing installation after a download failure.'}
 Write-Host 'Windows updater negative integration test passed: pre-install download failure preserved the current installation.'
} finally {
 $env:LOCALAPPDATA=$oldLocalAppData
 Remove-Item $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
