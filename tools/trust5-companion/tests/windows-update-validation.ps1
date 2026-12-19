$ErrorActionPreference='Stop'
$updater=Join-Path $PSScriptRoot '..\Update-Trust5.ps1'
$tokens=$null; $errors=$null
[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $updater),[ref]$tokens,[ref]$errors)|Out-Null
if($errors.Count){$errors|Format-List|Out-String|Write-Error}
$source=Get-Content $updater -Raw
if($source.IndexOf('Get-FileHash') -gt $source.IndexOf('Move-Item $InstallRoot')){throw 'Checksum must precede replacement.'}
foreach($x in @('rolling-back','Wait-Health','Start-ScheduledTask','Stop-ScheduledTask','Chrome-Extension','ExpectedVersion','package.json')){if($source -notmatch [regex]::Escape($x)){throw "Missing updater safety step: $x"}}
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
 try { & $updater -PackageUrl 'https://127.0.0.1:1/unreachable.zip' -ExpectedSha256 ('0'*64) -InstallRoot $install; throw 'Expected download failure did not occur.' } catch {
   if($_.Exception.Message -eq 'Expected download failure did not occur.'){throw}
 }
 $marker=Get-Content (Join-Path $install 'preserve-me.txt') -Raw
 if($marker.Trim() -ne 'existing-install'){throw 'Updater changed the existing installation after a download failure.'}
 Write-Host 'Windows updater negative integration test passed: pre-install download failure preserved the current installation.'
} finally {
 $env:LOCALAPPDATA=$oldLocalAppData
 Remove-Item $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}

if($env:OS -ne 'Windows_NT'){Write-Host 'Skipping Windows deployment integration tests on this platform.'; exit 0}

# Full deployment integration test on a disposable Windows runner:
# healthy update, corrupt checksum, invalid ZIP layout, and health-failure rollback.
$root=Join-Path $env:TEMP ('trust5-update-e2e-'+[guid]::NewGuid().ToString('N'))
$serveDir=Join-Path $root 'www'; $apps=Join-Path $root 'apps'; $install=Join-Path $apps 'companion'
$tempLocal=Join-Path $root 'localappdata'; $extensionRoot=Join-Path $tempLocal 'Trust5\Chrome-Extension'
$taskName='Trust5 Update Test '+[guid]::NewGuid().ToString('N').Substring(0,8)
$port=43127; $healthUrl="http://127.0.0.1:$port/v1/health"
$oldLocal=$env:LOCALAPPDATA; $oldTask=$env:TRUST5_COMPANION_TASK_NAME; $oldPort=$env:TRUST5_COMPANION_PORT
$fileServer=$null; $certFile=Join-Path $root 'cert.pem'; $keyFile=Join-Path $root 'key.pem'
New-Item -ItemType Directory -Path $serveDir,$apps,$tempLocal -Force | Out-Null

function Wait-Health([int]$Seconds=15) {
 $until=(Get-Date).AddSeconds($Seconds)
 do { try { $h=Invoke-RestMethod $healthUrl -TimeoutSec 2; if($h.ok -and $h.service -eq 'trust5-companion'){return $true} } catch {}; Start-Sleep -Milliseconds 300 } while((Get-Date)-lt $until)
 return $false
}
function New-StubServer([string]$Version,[bool]$Healthy) {
 if(-not $Healthy){return "process.exit(1);`n"}
 return @"
const http=require('node:http');
const server=http.createServer((req,res)=>{
  if(req.url==='/v1/health'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,service:'trust5-companion',version:'$Version'}));return;}
  res.writeHead(404,{'content-type':'application/json'});res.end('{}');
});
server.listen($port,'127.0.0.1');
"@
}
function Set-Installed([string]$Version,[bool]$Healthy) {
 New-Item -ItemType Directory -Path (Join-Path $install 'src') -Force | Out-Null
 Set-Content -Path (Join-Path $install 'src\server.js') -Value (New-StubServer $Version $Healthy) -Encoding UTF8
 Set-Content -Path (Join-Path $install 'package.json') -Value (@{name='trust5-windows-companion';version=$Version}|ConvertTo-Json) -Encoding UTF8
 New-Item -ItemType Directory -Path $extensionRoot -Force | Out-Null
 Set-Content -Path (Join-Path $extensionRoot 'manifest.json') -Value (@{manifest_version=3;name='Trust5 Test';version=$Version}|ConvertTo-Json) -Encoding UTF8
}
function Build-Release([string]$Version,[bool]$Healthy,[string]$Name,[switch]$MissingManifest) {
 $src=Join-Path $root ('package-'+$Name)
 New-Item -ItemType Directory -Path (Join-Path $src 'tools\trust5-companion\src'),(Join-Path $src 'extensions\chrome') -Force | Out-Null
 Set-Content -Path (Join-Path $src 'tools\trust5-companion\src\server.js') -Value (New-StubServer $Version $Healthy) -Encoding UTF8
 Set-Content -Path (Join-Path $src 'tools\trust5-companion\package.json') -Value (@{name='trust5-windows-companion';version=$Version}|ConvertTo-Json) -Encoding UTF8
 if(-not $MissingManifest){Set-Content -Path (Join-Path $src 'extensions\chrome\manifest.json') -Value (@{manifest_version=3;name='Trust5 Test';version=$Version}|ConvertTo-Json) -Encoding UTF8}
 $zip=Join-Path $serveDir ($Name+'.zip')
 Compress-Archive -Path (Join-Path $src '*') -DestinationPath $zip -Force
 return @{Url="https://localhost:$filePort/$Name.zip";Sha=(Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()}
}
function Invoke-Updater([hashtable]$Pkg,[string]$ExpectedVersion,[string]$ShaOverride='') {
 $sha=if($ShaOverride){$ShaOverride}else{$Pkg.Sha}
 & $updater -PackageUrl $Pkg.Url -ExpectedSha256 $sha -ExpectedVersion $ExpectedVersion -InstallRoot $install
}
try {
 # Self-signed localhost certificate for a trusted HTTPS download server.
 $openssl=(Get-Command openssl -ErrorAction SilentlyContinue).Source
 if(-not $openssl){$openssl='C:\Program Files\Git\usr\bin\openssl.exe'}
 if(-not (Test-Path $openssl)){throw 'OpenSSL is required for the local HTTPS update test.'}
 & $openssl req -x509 -newkey rsa:2048 -nodes -keyout $keyFile -out $certFile -days 1 -subj '/CN=localhost' -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' 2>$null | Out-Null
 if($LASTEXITCODE -ne 0 -or -not (Test-Path $certFile)){throw 'Could not create the test HTTPS certificate.'}
 if($PSVersionTable.PSVersion.Major -ge 6){$PSDefaultParameterValues['Invoke-WebRequest:SkipCertificateCheck']=$true}else{Import-Certificate -FilePath $certFile -CertStoreLocation 'Cert:\CurrentUser\Root' | Out-Null}
 Write-Host 'E2E checkpoint: test certificate ready.'

 $portFile=Join-Path $root 'file-port.txt'
 $fileServerJs=Join-Path $root 'file-server.cjs'
 Set-Content -Path $fileServerJs -Encoding UTF8 -Value @"
const https=require('node:https'),fs=require('node:fs'),path=require('node:path');
const [key,cert,dir,portFile]=process.argv.slice(2);
const server=https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)},(req,res)=>{
  const name=path.basename(new URL(req.url,'https://localhost').pathname);
  const file=path.join(dir,name);
  if(!fs.existsSync(file)){res.writeHead(404);res.end('not found');return;}
  res.writeHead(200,{'content-type':'application/octet-stream','content-length':fs.statSync(file).size});
  fs.createReadStream(file).pipe(res);
});
server.listen(0,'127.0.0.1',()=>fs.writeFileSync(portFile,String(server.address().port)));
"@
 $node=(Get-Command node).Source
 $fileServer=Start-Process -FilePath $node -ArgumentList @($fileServerJs,$keyFile,$certFile,$serveDir,$portFile) -PassThru -WindowStyle Hidden
 $until=(Get-Date).AddSeconds(15); while(-not (Test-Path $portFile) -and (Get-Date) -lt $until){Start-Sleep -Milliseconds 200}
 if(-not (Test-Path $portFile)){throw 'Local HTTPS test server did not start.'}
 $filePort=[int](Get-Content $portFile -Raw).Trim()
 Write-Host 'E2E checkpoint: local HTTPS server ready.'

 $env:LOCALAPPDATA=$tempLocal
 $env:TRUST5_COMPANION_TASK_NAME=$taskName
 $env:TRUST5_COMPANION_PORT=[string]$port
 Set-Installed '0.1.0' $true
 $taskCommand='"'+$node+'" "'+$install+'\src\server.js"'
 & schtasks.exe /Create /TN $taskName /TR $taskCommand /SC ONCE /ST 23:59 /F | Out-Null
 if($LASTEXITCODE -ne 0){throw 'Could not register the test Companion scheduled task.'}
 Start-ScheduledTask -TaskName $taskName
 if(-not (Wait-Health 15)){throw 'Test Companion task did not become healthy.'}
 Write-Host 'E2E checkpoint: fake Companion task healthy.'

 # 1. Healthy update installs, restarts, health-checks, and removes backups.
 $healthy=Build-Release '9.9.9' $true 'healthy'
 Invoke-Updater $healthy '9.9.9'
 $status=Get-Content (Join-Path $tempLocal 'Trust5\update-status.json') -Raw | ConvertFrom-Json
 if($status.state -ne 'complete'){throw "Healthy update did not complete: $($status.state) $($status.message)"}
 if((Get-Content (Join-Path $install 'package.json') -Raw | ConvertFrom-Json).version -ne '9.9.9'){throw 'Companion files were not replaced.'}
 if((Get-Content (Join-Path $extensionRoot 'manifest.json') -Raw | ConvertFrom-Json).version -ne '9.9.9'){throw 'Extension files were not replaced.'}
 if(-not (Wait-Health 15)){throw 'Updated Companion was not healthy.'}
 if(Get-ChildItem $apps -Directory -Filter '.trust5-backup-*'){throw 'Successful update left a backup folder behind.'}
 Write-Host 'Windows updater E2E passed: healthy install, restart, validation and health check.'

 # 2. Corrupt checksum fails before any installed files change.
 $badHash=Build-Release '9.9.8' $true 'badhash'
 try { Invoke-Updater $badHash '9.9.8' ('0'*64); throw 'Expected checksum failure did not occur.' } catch { if($_.Exception.Message -eq 'Expected checksum failure did not occur.'){throw} }
 if((Get-Content (Join-Path $install 'package.json') -Raw | ConvertFrom-Json).version -ne '9.9.9'){throw 'Bad checksum changed the installed files.'}
 if(-not (Wait-Health 10)){throw 'Companion stopped after a bad checksum.'}
 Write-Host 'Windows updater E2E passed: corrupt checksum preserved the running install.'

 # 3. Invalid ZIP layout fails before any installed files change.
 $badLayout=Build-Release '9.9.7' $true 'badlayout' -MissingManifest
 try { Invoke-Updater $badLayout '9.9.7'; throw 'Expected layout failure did not occur.' } catch { if($_.Exception.Message -eq 'Expected layout failure did not occur.'){throw} }
 if((Get-Content (Join-Path $install 'package.json') -Raw | ConvertFrom-Json).version -ne '9.9.9'){throw 'Invalid ZIP layout changed the installed files.'}
 if(-not (Wait-Health 10)){throw 'Companion stopped after an invalid ZIP.'}
 Write-Host 'Windows updater E2E passed: invalid release layout preserved the running install.'

 # 4. Restart health failure rolls back to the previous files and restarts the old health check.
 Set-Installed '0.1.0' $true
 Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
 $portUntil=(Get-Date).AddSeconds(10)
 do { $listener=Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue; if(-not $listener){break}; Start-Sleep -Milliseconds 300 } while((Get-Date)-lt $portUntil)
 Start-ScheduledTask -TaskName $taskName
 if(-not (Wait-Health 15)){throw 'Baseline Companion task did not become healthy before rollback test.'}
 $broken=Build-Release '9.9.6' $false 'broken'
 try { Invoke-Updater $broken '9.9.6'; throw 'Expected health failure did not occur.' } catch { if($_.Exception.Message -eq 'Expected health failure did not occur.'){throw} }
 $status=Get-Content (Join-Path $tempLocal 'Trust5\update-status.json') -Raw | ConvertFrom-Json
 if($status.state -ne 'failed'){throw "Broken update did not record failure: $($status.state)"}
 if((Get-Content (Join-Path $install 'package.json') -Raw | ConvertFrom-Json).version -ne '0.1.0'){throw 'Rollback did not restore Companion files.'}
 if((Get-Content (Join-Path $extensionRoot 'manifest.json') -Raw | ConvertFrom-Json).version -ne '0.1.0'){throw 'Rollback did not restore extension files.'}
 if(-not (Wait-Health 15)){throw 'Rollback did not restart the previous healthy Companion.'}
 Write-Host 'Windows updater E2E passed: restart health failure rolled back and restarted the previous install.'
} finally {
 $env:LOCALAPPDATA=$oldLocal; $env:TRUST5_COMPANION_TASK_NAME=$oldTask; $env:TRUST5_COMPANION_PORT=$oldPort
 if($taskName){& schtasks.exe /Delete /TN $taskName /F 2>$null | Out-Null}
 if($fileServer){Stop-Process -Id $fileServer.Id -Force -ErrorAction SilentlyContinue}
 Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
}
