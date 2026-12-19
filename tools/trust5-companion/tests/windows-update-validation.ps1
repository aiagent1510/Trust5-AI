$ErrorActionPreference='Stop'
$p=Join-Path $PSScriptRoot '..\Update-Trust5.ps1'; $tokens=$null; $errors=$null
[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $p),[ref]$tokens,[ref]$errors)|Out-Null
if($errors.Count){$errors|Format-List|Out-String|Write-Error}
$s=Get-Content $p -Raw
if($s.IndexOf('Get-FileHash') -gt $s.IndexOf('Move-Item $InstallRoot')){throw 'Checksum must precede replacement.'}
foreach($x in @('rolling-back','Wait-Health','Start-ScheduledTask','Stop-ScheduledTask','Chrome-Extension')){if($s -notmatch [regex]::Escape($x)){throw "Missing updater safety step: $x"}}
Write-Host 'PowerShell updater syntax and safety checks passed.'
