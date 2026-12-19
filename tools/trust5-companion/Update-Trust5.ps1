[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][ValidatePattern('^https://')][string]$PackageUrl,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedSha256,
 [Parameter(Mandatory=$true)][ValidateScript({[IO.Path]::IsPathRooted($_)})][string]$InstallRoot,
 [ValidateScript({ -not $_ -or $_ -match '^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$' })][string]$ExpectedVersion=''
)
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
$parent=Split-Path -Parent $InstallRoot
$stage=Join-Path $parent ('.trust5-stage-'+[guid]::NewGuid().ToString('N'))
$backup=Join-Path $parent ('.trust5-backup-'+[guid]::NewGuid().ToString('N'))
$extensionRoot=Join-Path $env:LOCALAPPDATA 'Trust5\Chrome-Extension'
$extensionBackup=Join-Path $parent ('.trust5-extension-backup-'+[guid]::NewGuid().ToString('N'))
$statusDir=Join-Path $env:LOCALAPPDATA 'Trust5'; $statusFile=Join-Path $statusDir 'update-status.json'
$taskName=if($env:TRUST5_COMPANION_TASK_NAME){$env:TRUST5_COMPANION_TASK_NAME}else{'Trust5 Windows Companion'}
$port=43127
if($env:TRUST5_COMPANION_PORT){
 $requestedPort=0
 if(-not [int]::TryParse($env:TRUST5_COMPANION_PORT,[ref]$requestedPort) -or $requestedPort -lt 1 -or $requestedPort -gt 65535){throw 'TRUST5_COMPANION_PORT is invalid.'}
 $port=$requestedPort
}
$healthUrl="http://127.0.0.1:$port/v1/health"
$hadBackup=$false; $hadExtensionBackup=$false; $taskWasRunning=$false; $mutationStarted=$false
function Set-UpdateStatus([string]$State,[string]$Message) {
 New-Item -ItemType Directory -Path $statusDir -Force | Out-Null
 @{state=$State;message=$Message;updatedAt=(Get-Date).ToUniversalTime().ToString('o')} | ConvertTo-Json | Set-Content -Path $statusFile -Encoding UTF8
}
function Wait-PortClosed([int]$Seconds=20) {
 $until=(Get-Date).AddSeconds($Seconds)
 do { $listener=Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue; if(-not $listener){return}; Start-Sleep -Milliseconds 400 } while((Get-Date)-lt $until)
 throw "Trust5 Companion did not release port $port."
}
function Wait-Health([int]$Seconds=25) {
 $until=(Get-Date).AddSeconds($Seconds)
 do { try { $h=Invoke-RestMethod $healthUrl -TimeoutSec 2; if($h.ok -and $h.service -eq 'trust5-companion'){return $true} } catch {}; Start-Sleep -Milliseconds 500 } while((Get-Date)-lt $until)
 return $false
}
try {
 Set-UpdateStatus 'downloading' 'Downloading Trust5 update.'
 New-Item -ItemType Directory -Path $stage -Force | Out-Null
 $zip=Join-Path $stage 'release.zip'
 $download=@{Uri=$PackageUrl;OutFile=$zip}; if($PSVersionTable.PSVersion.Major -lt 6){$download.UseBasicParsing=$true}
 Invoke-WebRequest @download
 if((Get-FileHash $zip -Algorithm SHA256).Hash -ne $ExpectedSha256.ToUpperInvariant()){throw 'SHA-256 verification failed; installed files were not changed.'}
 Set-UpdateStatus 'verifying' 'Checking release archive.'
 $payload=Join-Path $stage 'payload'; Expand-Archive $zip $payload -Force
 $server=Join-Path $payload 'tools\trust5-companion\src\server.js'
 $manifest=Join-Path $payload 'extensions\chrome\manifest.json'
 $companionPackage=Join-Path $payload 'tools\trust5-companion\package.json'
 if(-not (Test-Path $server) -or -not (Test-Path $manifest) -or -not (Test-Path $companionPackage)){throw 'Release ZIP must contain tools/trust5-companion/src/server.js, tools/trust5-companion/package.json and extensions/chrome/manifest.json at its root.'}
 $companionSource=Join-Path $payload 'tools\trust5-companion'; $extensionSource=Join-Path $payload 'extensions\chrome'
 $manifestData=Get-Content $manifest -Raw | ConvertFrom-Json
 if(-not $manifestData.version){throw 'Extension manifest version is missing.'}
 if($ExpectedVersion -and $manifestData.version -ne $ExpectedVersion){throw "Release extension version $($manifestData.version) does not match expected version $ExpectedVersion."}
 $releasePackage=Get-Content $companionPackage -Raw | ConvertFrom-Json
 if(-not $releasePackage.version -or $releasePackage.version -ne $manifestData.version){throw 'Release Companion version does not match the extension version.'}
 $task=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
 if(-not $task){throw "Companion scheduled task '$taskName' is not installed. Run install-startup.ps1 first."}
 $taskWasRunning=(Get-ScheduledTask -TaskName $taskName).State -eq 'Running'
 if(-not $taskWasRunning){throw 'Companion is not running. Start its scheduled task before updating.'}
 Stop-ScheduledTask -TaskName $taskName; Wait-PortClosed
 Set-UpdateStatus 'installing' 'Backing up and replacing Trust5 files.'
 if(Test-Path $InstallRoot){Move-Item $InstallRoot $backup; $hadBackup=$true}
 if(Test-Path $extensionRoot){Move-Item $extensionRoot $extensionBackup; $hadExtensionBackup=$true}
 $mutationStarted=$true
 New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
 New-Item -ItemType Directory -Path $extensionRoot -Force | Out-Null
 Copy-Item (Join-Path $companionSource '*') $InstallRoot -Recurse -Force
 Copy-Item (Join-Path $extensionSource '*') $extensionRoot -Recurse -Force
 if(-not (Test-Path (Join-Path $InstallRoot 'src\server.js'))){throw 'Companion post-install validation failed.'}
 $installed=Get-Content (Join-Path $extensionRoot 'manifest.json') -Raw | ConvertFrom-Json
 $installedPackage=Get-Content (Join-Path $InstallRoot 'package.json') -Raw | ConvertFrom-Json
 if($installed.version -ne $manifestData.version -or $installedPackage.version -ne $manifestData.version){throw 'Installed release versions do not match.'}
 Start-ScheduledTask -TaskName $taskName
 if(-not (Wait-Health)){throw 'Updated Companion failed its health check.'}
 Set-UpdateStatus 'complete' ('Updated successfully; Companion health check passed. Reload unpacked Chrome extension if Chrome has not reloaded it. Extension '+$installed.version+'.')
 if($hadBackup){Remove-Item $backup -Recurse -Force -ErrorAction SilentlyContinue}
 if($hadExtensionBackup){Remove-Item $extensionBackup -Recurse -Force -ErrorAction SilentlyContinue}
} catch {
 Set-UpdateStatus 'rolling-back' $_.Exception.Message
 if($mutationStarted -and (Test-Path $InstallRoot)){Remove-Item $InstallRoot -Recurse -Force}
 if($mutationStarted -and (Test-Path $extensionRoot)){Remove-Item $extensionRoot -Recurse -Force}
 if($hadBackup -and (Test-Path $backup)){Move-Item $backup $InstallRoot}
 if($hadExtensionBackup -and (Test-Path $extensionBackup)){Move-Item $extensionBackup $extensionRoot}
 if($taskWasRunning){Start-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue; [void](Wait-Health 15)}
 Set-UpdateStatus 'failed' ('Previous files restored where available. '+$_.Exception.Message)
 throw
} finally { if(Test-Path $stage){Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue} }
