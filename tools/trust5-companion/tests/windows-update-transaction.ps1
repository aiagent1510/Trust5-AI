$ErrorActionPreference='Stop'
$updater=Join-Path $PSScriptRoot '..\Update-Trust5.ps1'
$tempRoot=Join-Path $env:TEMP ('trust5-update-transaction-'+[guid]::NewGuid().ToString('N'))
$oldLocalAppData=$env:LOCALAPPDATA
$global:Trust5TestFakeZip=Join-Path $tempRoot 'release.zip'
$global:Trust5TestFakeSignature=Join-Path $tempRoot 'release.zip.sig'
$global:Trust5TestFailDestination=$null
$global:Trust5TestStartCount=0

# Mock only the Windows task, TCP and download boundaries. ZIP extraction, SHA-256,
# Ed25519 verification, file replacement, status writes and rollback execute for real.
function Get-ScheduledTask { [CmdletBinding()] param([string]$TaskName) [pscustomobject]@{State='Running'} }
function Stop-ScheduledTask { [CmdletBinding()] param([string]$TaskName) }
function Get-NetTCPConnection { [CmdletBinding()] param([int]$LocalPort,[string]$State) }
function Start-ScheduledTask { [CmdletBinding()] param([string]$TaskName) $global:Trust5TestStartCount++ }
function Invoke-RestMethod { param([string]$Uri,[int]$TimeoutSec) [pscustomobject]@{ok=$true;service='trust5-companion'} }
function Invoke-WebRequest {
 param([string]$Uri,[string]$OutFile,[switch]$UseBasicParsing)
 if($Uri.EndsWith('.sig')){[System.IO.File]::Copy($global:Trust5TestFakeSignature,$OutFile,$true)}
 else{[System.IO.File]::Copy($global:Trust5TestFakeZip,$OutFile,$true)}
}
function Copy-Item {
 [CmdletBinding()]
 param([Parameter(Position=0)][string]$Path,[Parameter(Position=1)][string]$Destination,[switch]$Recurse,[switch]$Force)
 if($global:Trust5TestFailDestination -and $Destination -eq $global:Trust5TestFailDestination){throw 'Injected mid-install copy failure for rollback test.'}
 Microsoft.PowerShell.Management\Copy-Item -Path $Path -Destination $Destination -Recurse:$Recurse -Force:$Force
}

try {
 New-Item -ItemType Directory -Path $tempRoot -Force|Out-Null
 $payload=Join-Path $tempRoot 'payload'
 $companion=Join-Path $payload 'tools\trust5-companion\src'
 $extension=Join-Path $payload 'extensions\chrome\dist'
 New-Item -ItemType Directory -Path $companion -Force|Out-Null
 New-Item -ItemType Directory -Path $extension -Force|Out-Null
 Set-Content (Join-Path $companion 'server.js') 'new-companion-build'
 Set-Content (Join-Path $extension 'background.bundle.js') 'new-extension-build'
 Set-Content (Join-Path $payload 'extensions\chrome\manifest.json') '{"manifest_version":3,"version":"0.2.0"}'

 # Generate an ephemeral test-only Ed25519 key and embed its public key in the
 # old-install verifier and the fake release package. Production pins the Trust5 key.
 $keygen=Join-Path $tempRoot 'generate-test-key.cjs'
 $keygenSource=@'
const fs=require("node:fs");
const crypto=require("node:crypto");
const {privateKey,publicKey}=crypto.generateKeyPairSync("ed25519");
fs.writeFileSync(process.argv[2],privateKey.export({type:"pkcs8",format:"pem"}));
fs.writeFileSync(process.argv[3],publicKey.export({type:"spki",format:"pem"}));
'@
 [System.IO.File]::WriteAllText($keygen,$keygenSource,[System.Text.UTF8Encoding]::new($false))
 $privateKeyPath=Join-Path $tempRoot 'test-private.pem'
 $publicKeyPath=Join-Path $tempRoot 'test-public.pem'
 & node $keygen $privateKeyPath $publicKeyPath
 if($LASTEXITCODE -ne 0){throw 'Could not create ephemeral test signing key.'}
 $publicKeyJson=Get-Content $publicKeyPath -Raw|ConvertTo-Json -Compress
 $verifierSource=@"
const fs=require("node:fs");
const crypto=require("node:crypto");
const publicKey=$publicKeyJson;
const args=process.argv.slice(2);
const file=args[args.indexOf("--file")+1];
const signaturePath=args[args.indexOf("--signature")+1];
const signature=Buffer.from(fs.readFileSync(signaturePath,"utf8").trim(),"base64");
if(!crypto.verify(null,fs.readFileSync(file),publicKey,signature)){process.stderr.write("Test signature rejected.\\n");process.exit(1);}
"@
 [System.IO.File]::WriteAllText((Join-Path $companion 'verifyPackageSignature.js'),$verifierSource,[System.Text.UTF8Encoding]::new($false))
 [System.IO.File]::Copy($publicKeyPath,(Join-Path (Split-Path -Parent $companion) 'release-public-key.pem'),$true)
 Compress-Archive -Path (Join-Path $payload '*') -DestinationPath $global:Trust5TestFakeZip -Force
 $signer=Join-Path $tempRoot 'sign-test-package.cjs'
 $signerSource=@'
const fs=require("node:fs");
const crypto=require("node:crypto");
const privateKey=crypto.createPrivateKey(fs.readFileSync(process.argv[3],"utf8"));
const zip=process.argv[2],signature=process.argv[4];
fs.writeFileSync(signature,crypto.sign(null,fs.readFileSync(zip),privateKey).toString("base64"));
'@
 [System.IO.File]::WriteAllText($signer,$signerSource,[System.Text.UTF8Encoding]::new($false))
 & node $signer $global:Trust5TestFakeZip $privateKeyPath $global:Trust5TestFakeSignature
 if($LASTEXITCODE -ne 0){throw 'Could not create test package signature.'}
 $env:LOCALAPPDATA=Join-Path $tempRoot 'localappdata'
 $extensionRoot=Join-Path $env:LOCALAPPDATA 'Trust5\Chrome-Extension'
 $statusFile=Join-Path $env:LOCALAPPDATA 'Trust5\update-status.json'
 $hash=(Get-FileHash $global:Trust5TestFakeZip -Algorithm SHA256).Hash

 # Successful update: signature passes, old files are replaced and task is restarted.
 $successRoot=Join-Path $tempRoot 'success\Companion'
 New-Item -ItemType Directory -Path (Join-Path $successRoot 'src') -Force|Out-Null
 [System.IO.File]::WriteAllText((Join-Path $successRoot 'src\verifyPackageSignature.js'),$verifierSource,[System.Text.UTF8Encoding]::new($false))
 Set-Content (Join-Path $successRoot 'old-marker.txt') 'old'
 New-Item -ItemType Directory -Path $extensionRoot -Force|Out-Null
 Set-Content (Join-Path $extensionRoot 'old-extension-marker.txt') 'old'
 & (Resolve-Path $updater) -PackageUrl 'https://example.invalid/trust5.zip' -SignatureUrl 'https://example.invalid/trust5.zip.sig' -ExpectedSha256 $hash -InstallRoot $successRoot
 if(-not (Test-Path (Join-Path $successRoot 'src\server.js'))){throw 'Successful update did not install Companion files.'}
 if(-not (Test-Path (Join-Path $successRoot 'src\verifyPackageSignature.js'))){throw 'Successful update did not retain the release verifier.'}
 if(-not (Test-Path (Join-Path $extensionRoot 'manifest.json'))){throw 'Successful update did not install extension files.'}
 if(Test-Path (Join-Path $successRoot 'old-marker.txt')){throw 'Successful update did not replace the old Companion directory.'}
 $statusBytes=[System.IO.File]::ReadAllBytes($statusFile)
 if($statusBytes.Length -ge 3 -and $statusBytes[0] -eq 239 -and $statusBytes[1] -eq 187 -and $statusBytes[2] -eq 191){throw 'Update status JSON unexpectedly contains a UTF-8 BOM.'}
 $status=Get-Content $statusFile -Raw|ConvertFrom-Json
 if($status.state -ne 'complete'){throw 'Successful update did not report complete status.'}
 if($global:Trust5TestStartCount -lt 1){throw 'Successful update did not restart the Companion scheduled task.'}
 Write-Host 'Windows updater signed success transaction passed.'

 # Inject a mid-install failure after signature verification and Companion replacement.
 $rollbackRoot=Join-Path $tempRoot 'rollback\Companion'
 New-Item -ItemType Directory -Path (Join-Path $rollbackRoot 'src') -Force|Out-Null
 [System.IO.File]::WriteAllText((Join-Path $rollbackRoot 'src\verifyPackageSignature.js'),$verifierSource,[System.Text.UTF8Encoding]::new($false))
 Set-Content (Join-Path $rollbackRoot 'preserve-companion.txt') 'original-companion'
 Remove-Item $extensionRoot -Recurse -Force
 New-Item -ItemType Directory -Path $extensionRoot -Force|Out-Null
 Set-Content (Join-Path $extensionRoot 'preserve-extension.txt') 'original-extension'
 $global:Trust5TestFailDestination=$extensionRoot
 $beforeStarts=$global:Trust5TestStartCount
 $failed=$false
 try { & (Resolve-Path $updater) -PackageUrl 'https://example.invalid/trust5.zip' -SignatureUrl 'https://example.invalid/trust5.zip.sig' -ExpectedSha256 $hash -InstallRoot $rollbackRoot }
 catch { $failed=$true }
 if(-not $failed){throw 'Injected mid-install failure did not fail the update.'}
 if((Get-Content (Join-Path $rollbackRoot 'preserve-companion.txt') -Raw).Trim() -ne 'original-companion'){throw 'Rollback did not restore the previous Companion directory.'}
 if((Get-Content (Join-Path $extensionRoot 'preserve-extension.txt') -Raw).Trim() -ne 'original-extension'){throw 'Rollback did not restore the previous Chrome extension directory.'}
 if($global:Trust5TestStartCount -le $beforeStarts){throw 'Rollback did not restart the Companion scheduled task.'}
 $status=Get-Content $statusFile -Raw|ConvertFrom-Json
 if($status.state -ne 'failed'){throw 'Failed update did not report failed status.'}
 Write-Host 'Windows updater forced signed mid-install rollback transaction passed.'
} finally {
 $env:LOCALAPPDATA=$oldLocalAppData
 Remove-Item $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
