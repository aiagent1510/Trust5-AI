[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][ValidatePattern('^https://')][string]$PackageUrl,
 [Parameter(Mandatory=$true)][ValidatePattern('^https://')][string]$SignatureUrl,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedSha256,
 [Parameter(Mandatory=$true)][ValidateScript({[IO.Path]::IsPathRooted($_)})][string]$InstallRoot
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$parent=Split-Path -Parent $InstallRoot
$stage=Join-Path $parent ('.trust5-stage-'+[guid]::NewGuid().ToString('N'))
$backup=Join-Path $parent ('.trust5-backup-'+[guid]::NewGuid().ToString('N'))
$extensionRoot=Join-Path $env:LOCALAPPDATA 'Trust5\Chrome-Extension'
$extensionBackup=Join-Path $parent ('.trust5-extension-backup-'+[guid]::NewGuid().ToString('N'))
$statusDir=Join-Path $env:LOCALAPPDATA 'Trust5'
$statusFile=Join-Path $statusDir 'update-status.json'
$taskName='Trust5 Windows Companion'
$hadBackup=$false
$hadExtensionBackup=$false
$taskWasRunning=$false
$installTouched=$false
$extensionTouched=$false

function Set-UpdateStatus([string]$State,[string]$Message) {
 New-Item -ItemType Directory -Path $statusDir -Force | Out-Null
 $json=@{state=$State;message=$Message;updatedAt=(Get-Date).ToUniversalTime().ToString('o')} | ConvertTo-Json -Compress
 [System.IO.File]::WriteAllText($statusFile,$json,[System.Text.UTF8Encoding]::new($false))
}
function Wait-PortClosed([int]$Port,[int]$Seconds=20) {
 $until=(Get-Date).AddSeconds($Seconds)
 do {
  $listener=Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if(-not $listener){return}
  Start-Sleep -Milliseconds 400
 } while((Get-Date)-lt $until)
 throw "Trust5 Companion did not release port $Port."
}
function Wait-Health([int]$Seconds=25) {
 $until=(Get-Date).AddSeconds($Seconds)
 do {
  try {
   $health=Invoke-RestMethod 'http://127.0.0.1:43127/v1/health' -TimeoutSec 2
   if($health.ok -and $health.service -eq 'trust5-companion'){return $true}
  } catch {}
  Start-Sleep -Milliseconds 500
 } while((Get-Date)-lt $until)
 return $false
}

try {
 Set-UpdateStatus 'downloading' 'Downloading Trust5 update.'
 New-Item -ItemType Directory -Path $stage -Force | Out-Null
 $zip=Join-Path $stage 'release.zip'
 Invoke-WebRequest -Uri $PackageUrl -OutFile $zip -UseBasicParsing
 if((Get-FileHash $zip -Algorithm SHA256).Hash -ne $ExpectedSha256.ToUpperInvariant()){
  throw 'SHA-256 verification failed; installed files were not changed.'
 }
 $signature=Join-Path $stage 'release.zip.sig'
 Invoke-WebRequest -Uri $SignatureUrl -OutFile $signature -UseBasicParsing
 $verifier=Join-Path $InstallRoot 'src\verifyPackageSignature.js'
 if(-not (Test-Path $verifier)){
  throw 'This installation cannot verify signed releases. Install a signed Trust5 package manually before using automatic updates.'
 }
 $node=(Get-Command node.exe -ErrorAction Stop).Source
 & $node $verifier --file $zip --signature $signature
 if($LASTEXITCODE -ne 0){
  throw 'Trust5 publisher signature verification failed; installed files were not changed.'
 }

 Set-UpdateStatus 'verifying' 'Checking release archive.'
 $payload=Join-Path $stage 'payload'
 Expand-Archive $zip $payload -Force
 $server=Join-Path $payload 'tools\trust5-companion\src\server.js'
 $manifest=Join-Path $payload 'extensions\chrome\manifest.json'
 $releaseVerifier=Join-Path $payload 'tools\trust5-companion\src\verifyPackageSignature.js'
 $releasePublicKey=Join-Path $payload 'tools\trust5-companion\release-public-key.pem'
 if(-not (Test-Path $server) -or -not (Test-Path $manifest) -or -not (Test-Path $releaseVerifier) -or -not (Test-Path $releasePublicKey)){
  throw 'Release ZIP is missing Companion, extension or signature-verification files.'
 }
 $companionSource=Join-Path $payload 'tools\trust5-companion'
 $extensionSource=Join-Path $payload 'extensions\chrome'
 $manifestData=Get-Content $manifest -Raw | ConvertFrom-Json
 if(-not $manifestData.version){throw 'Extension manifest version is missing.'}

 $task=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
 if(-not $task){throw 'Companion scheduled task is not installed. Run install-startup.ps1 first.'}
 # Get-ScheduledTaskInfo has no State property; the state belongs to Get-ScheduledTask.
 $taskWasRunning=([string]$task.State -eq 'Running')
 if(-not $taskWasRunning){throw 'Companion is not running. Start its scheduled task before updating.'}
 Stop-ScheduledTask -TaskName $taskName
 Wait-PortClosed 43127

 Set-UpdateStatus 'installing' 'Backing up and replacing Trust5 files.'
 if(Test-Path $InstallRoot){
  Move-Item $InstallRoot $backup
  $hadBackup=$true
  $installTouched=$true
 } else {$installTouched=$true}
 if(Test-Path $extensionRoot){
  Move-Item $extensionRoot $extensionBackup
  $hadExtensionBackup=$true
  $extensionTouched=$true
 } else {$extensionTouched=$true}

 New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
 New-Item -ItemType Directory -Path $extensionRoot -Force | Out-Null
 Copy-Item (Join-Path $companionSource '*') $InstallRoot -Recurse -Force
 Copy-Item (Join-Path $extensionSource '*') $extensionRoot -Recurse -Force
 if(-not (Test-Path (Join-Path $InstallRoot 'src\server.js')) -or -not (Test-Path (Join-Path $InstallRoot 'src\verifyPackageSignature.js')) -or -not (Test-Path (Join-Path $InstallRoot 'release-public-key.pem'))){
  throw 'Companion post-install validation failed.'
 }
 $installed=Get-Content (Join-Path $extensionRoot 'manifest.json') -Raw | ConvertFrom-Json
 if($installed.version -ne $manifestData.version){throw 'Installed extension version does not match release.'}

 Start-ScheduledTask -TaskName $taskName
 if(-not (Wait-Health)){throw 'Updated Companion failed its health check.'}
 Set-UpdateStatus 'complete' ('Updated successfully; Companion health check passed. Reload unpacked Chrome extension if Chrome has not reloaded it. Extension '+$installed.version+'.')
 # Cleanup is best-effort; cleanup errors must never trigger rollback after backups are deleted.
 if($hadBackup){Remove-Item $backup -Recurse -Force -ErrorAction SilentlyContinue}
 if($hadExtensionBackup){Remove-Item $extensionBackup -Recurse -Force -ErrorAction SilentlyContinue}
} catch {
 $failure=$_.Exception.Message
 $rollbackProblems=@()
 try { Set-UpdateStatus 'rolling-back' $failure } catch { $rollbackProblems += ('Could not write rollback status: '+$_.Exception.Message) }
 try { if($installTouched -and (Test-Path $InstallRoot)){Remove-Item $InstallRoot -Recurse -Force -ErrorAction Stop} } catch { $rollbackProblems += ('Could not remove partial Companion files: '+$_.Exception.Message) }
 try { if($extensionTouched -and (Test-Path $extensionRoot)){Remove-Item $extensionRoot -Recurse -Force -ErrorAction Stop} } catch { $rollbackProblems += ('Could not remove partial extension files: '+$_.Exception.Message) }
 try { if($hadBackup -and (Test-Path $backup)){Move-Item $backup $InstallRoot -ErrorAction Stop} } catch { $rollbackProblems += ('Could not restore Companion backup: '+$_.Exception.Message) }
 try { if($hadExtensionBackup -and (Test-Path $extensionBackup)){Move-Item $extensionBackup $extensionRoot -ErrorAction Stop} } catch { $rollbackProblems += ('Could not restore extension backup: '+$_.Exception.Message) }
 if($taskWasRunning){
  try {
   Start-ScheduledTask -TaskName $taskName -ErrorAction Stop
   if(-not (Wait-Health 15)){$rollbackProblems += 'Previous Companion did not pass its health check after restart.'}
  } catch { $rollbackProblems += ('Could not restart previous Companion: '+$_.Exception.Message) }
 }
 $failureReport='Update failed: '+$failure+'. Rollback attempted.'
 if($rollbackProblems.Count){$failureReport+=' Rollback warnings: '+($rollbackProblems -join ' | ')}
 try { Set-UpdateStatus 'failed' $failureReport } catch {}
 throw
} finally {
 if(Test-Path $stage){Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue}
}
