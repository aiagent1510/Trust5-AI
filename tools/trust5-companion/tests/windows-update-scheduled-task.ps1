$ErrorActionPreference='Stop'
$taskName='Trust5 Windows Companion'
$tempRoot=Join-Path $env:TEMP ('trust5-real-task-'+[guid]::NewGuid().ToString('N'))
$oldLocalAppData=$env:LOCALAPPDATA
$global:Trust5TaskZip=Join-Path $tempRoot 'release.zip'
$global:Trust5TaskSignature=Join-Path $tempRoot 'release.zip.sig'
$global:Trust5TaskFailDestination=$null
$taskRegistered=$false

function Invoke-WebRequest {
 param([string]$Uri,[string]$OutFile,[switch]$UseBasicParsing)
 if($Uri.EndsWith('.sig')){[System.IO.File]::Copy($global:Trust5TaskSignature,$OutFile,$true)}
 else{[System.IO.File]::Copy($global:Trust5TaskZip,$OutFile,$true)}
}
function Copy-Item {
 [CmdletBinding()]
 param([Parameter(Position=0)][string]$Path,[Parameter(Position=1)][string]$Destination,[switch]$Recurse,[switch]$Force)
 if($global:Trust5TaskFailDestination -and $Destination -eq $global:Trust5TaskFailDestination){throw 'Injected real-task rollback failure during extension copy.'}
 Microsoft.PowerShell.Management\Copy-Item -Path $Path -Destination $Destination -Recurse:$Recurse -Force:$Force
}
function Wait-LocalHealth([int]$Seconds=20) {
 $deadline=(Get-Date).AddSeconds($Seconds)
 do {
  try { $h=Invoke-RestMethod 'http://127.0.0.1:43127/v1/health' -TimeoutSec 2; if($h.ok -and $h.service -eq 'trust5-companion'){return $true} } catch {}
  Start-Sleep -Milliseconds 400
 } while((Get-Date)-lt $deadline)
 return $false
}

try {
 New-Item -ItemType Directory -Path $tempRoot -Force|Out-Null
 $env:LOCALAPPDATA=Join-Path $tempRoot 'localappdata'
 $configDir=Join-Path $env:LOCALAPPDATA 'Trust5'
 New-Item -ItemType Directory -Path $configDir -Force|Out-Null
 $installRoot=Join-Path $configDir 'Companion'
 $extensionRoot=Join-Path $configDir 'Chrome-Extension'
 $packageRoot=Join-Path $tempRoot 'payload'
 $companionRoot=Join-Path $packageRoot 'tools\trust5-companion'
 $companionSrc=Join-Path $companionRoot 'src'
 $extensionSrc=Join-Path $packageRoot 'extensions\chrome'
 New-Item -ItemType Directory -Path $companionSrc -Force|Out-Null
 New-Item -ItemType Directory -Path (Join-Path $extensionSrc 'dist') -Force|Out-Null

 $serverSource=@'
const http=require("node:http");
http.createServer((req,res)=>{
 if(req.url==="/v1/health"){res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({ok:true,service:"trust5-companion"}));return;}
 res.writeHead(404);res.end();
}).listen(43127,"127.0.0.1");
'@
 [System.IO.File]::WriteAllText((Join-Path $companionSrc 'server.js'),$serverSource,[System.Text.UTF8Encoding]::new($false))
 Set-Content (Join-Path $extensionSrc 'manifest.json') '{"manifest_version":3,"version":"0.2.0"}'
 Set-Content (Join-Path $extensionSrc 'dist\background.bundle.js') 'new-extension'

 # Create a test-only keypair and verifier so the actual updater verifies a real signature.
 $keygen=Join-Path $tempRoot 'keygen.cjs'
 $keygenSource=@'
const fs=require("node:fs"),crypto=require("node:crypto");
const {privateKey,publicKey}=crypto.generateKeyPairSync("ed25519");
fs.writeFileSync(process.argv[2],privateKey.export({type:"pkcs8",format:"pem"}));
fs.writeFileSync(process.argv[3],publicKey.export({type:"spki",format:"pem"}));
'@
 [System.IO.File]::WriteAllText($keygen,$keygenSource,[System.Text.UTF8Encoding]::new($false))
 $privateKey=Join-Path $tempRoot 'private.pem'; $publicKey=Join-Path $tempRoot 'public.pem'
 & node $keygen $privateKey $publicKey
 if($LASTEXITCODE -ne 0){throw 'Could not create temporary signing key.'}
 $publicKeyJson=Get-Content $publicKey -Raw|ConvertTo-Json -Compress
 $verifier=@"
const fs=require("node:fs"),crypto=require("node:crypto");
const publicKey=$publicKeyJson,args=process.argv.slice(2);
const file=args[args.indexOf("--file")+1],sigPath=args[args.indexOf("--signature")+1];
const sig=Buffer.from(fs.readFileSync(sigPath,"utf8").trim(),"base64");
if(!crypto.verify(null,fs.readFileSync(file),publicKey,sig)){process.exit(1);}
"@
 [System.IO.File]::WriteAllText((Join-Path $companionSrc 'verifyPackageSignature.js'),$verifier,[System.Text.UTF8Encoding]::new($false))
 [System.IO.File]::Copy($publicKey,(Join-Path $companionRoot 'release-public-key.pem'),$true)
 Compress-Archive -Path (Join-Path $packageRoot '*') -DestinationPath $global:Trust5TaskZip -Force
 $signer=Join-Path $tempRoot 'sign.cjs'
 $signerSource=@'
const fs=require("node:fs"),crypto=require("node:crypto");
const key=crypto.createPrivateKey(fs.readFileSync(process.argv[3],"utf8"));
fs.writeFileSync(process.argv[4],crypto.sign(null,fs.readFileSync(process.argv[2]),key).toString("base64"));
'@
 [System.IO.File]::WriteAllText($signer,$signerSource,[System.Text.UTF8Encoding]::new($false))
 & node $signer $global:Trust5TaskZip $privateKey $global:Trust5TaskSignature
 if($LASTEXITCODE -ne 0){throw 'Could not sign the temporary release package.'}
 $hash=(Get-FileHash $global:Trust5TaskZip -Algorithm SHA256).Hash

 # Seed an existing install and register a real Windows scheduled task pointing to it.
 New-Item -ItemType Directory -Path (Join-Path $installRoot 'src') -Force|Out-Null
 [System.IO.File]::WriteAllText((Join-Path $installRoot 'src\server.js'),$serverSource,[System.Text.UTF8Encoding]::new($false))
 [System.IO.File]::WriteAllText((Join-Path $installRoot 'src\verifyPackageSignature.js'),$verifier,[System.Text.UTF8Encoding]::new($false))
 New-Item -ItemType Directory -Path $extensionRoot -Force|Out-Null
 Set-Content (Join-Path $extensionRoot 'old-extension-marker.txt') 'original-extension'
 $node=(Get-Command node.exe -ErrorAction Stop).Source
 $action=New-ScheduledTaskAction -Execute $node -Argument ('"' + (Join-Path $installRoot 'src\server.js') + '"') -WorkingDirectory $installRoot
 $trigger=New-ScheduledTaskTrigger -AtLogOn
 $principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Highest
 $settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
 Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force|Out-Null
 $taskRegistered=$true
 Start-ScheduledTask -TaskName $taskName
 if(-not (Wait-LocalHealth)){throw 'Real scheduled task did not start the local Companion health server.'}

 # Run a successful signed update through the actual Task Scheduler and TCP listener.
 & (Join-Path $PSScriptRoot '..\Update-Trust5.ps1') -PackageUrl 'https://example.invalid/trust5.zip' -SignatureUrl 'https://example.invalid/trust5.zip.sig' -ExpectedSha256 $hash -InstallRoot $installRoot
 if(-not (Test-Path (Join-Path $installRoot 'src\verifyPackageSignature.js'))){throw 'Real task update omitted signature verifier.'}
 if(-not (Test-Path (Join-Path $extensionRoot 'manifest.json'))){throw 'Real task update omitted extension files.'}
 if(-not (Wait-LocalHealth)){throw 'Updated real scheduled task did not restart its Companion.'}
 Write-Host 'Real Windows scheduled-task signed update passed.'

 # Force a second update to fail after the Companion folder is replaced. The real task
 # must be restarted against the restored files and pass its health endpoint.
 Set-Content (Join-Path $installRoot 'preserve-companion.txt') 'original-companion'
 Remove-Item (Join-Path $extensionRoot 'manifest.json') -Force
 Set-Content (Join-Path $extensionRoot 'preserve-extension.txt') 'original-extension'
 $global:Trust5TaskFailDestination=$extensionRoot
 $failed=$false
 try { & (Join-Path $PSScriptRoot '..\Update-Trust5.ps1') -PackageUrl 'https://example.invalid/trust5.zip' -SignatureUrl 'https://example.invalid/trust5.zip.sig' -ExpectedSha256 $hash -InstallRoot $installRoot }
 catch { $failed=$true }
 if(-not $failed){throw 'Injected real-task mid-install failure did not fail.'}
 if((Get-Content (Join-Path $installRoot 'preserve-companion.txt') -Raw).Trim() -ne 'original-companion'){throw 'Real-task rollback did not restore Companion files.'}
 if((Get-Content (Join-Path $extensionRoot 'preserve-extension.txt') -Raw).Trim() -ne 'original-extension'){throw 'Real-task rollback did not restore extension files.'}
 if(-not (Wait-LocalHealth)){throw 'Real scheduled task did not recover after rollback.'}
 Write-Host 'Real Windows scheduled-task forced rollback passed.'
} finally {
 try { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch {}
 if($taskRegistered){Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue}
 $env:LOCALAPPDATA=$oldLocalAppData
 Remove-Item $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
