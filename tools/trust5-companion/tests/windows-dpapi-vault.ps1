$ErrorActionPreference='Stop'
$companionDir=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$tempRoot=Join-Path $env:TEMP ('trust5-dpapi-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
$vaultFile=Join-Path $tempRoot 'secrets.dpapi'
$tamperedFile=Join-Path $tempRoot 'tampered.dpapi'
$testScript=Join-Path $tempRoot 'dpapi-test.cjs'
$source=@'
const fs=require("node:fs");
const path=require("node:path");
const {createSecretVault}=require(path.join(process.argv[2],"src/secretVault"));
(async()=>{
  const file=process.env.TRUST5_VAULT_FILE;
  const vault=createSecretVault({file,platform:"win32"});
  await vault.set("provider.openai","sk-dpapi-test-secret-123");
  const raw=fs.readFileSync(file,"utf8");
  if(raw.includes("sk-dpapi-test-secret-123")) throw new Error("Plaintext secret was stored in the vault file.");
  const value=await vault.get("provider.openai");
  if(value!=="sk-dpapi-test-secret-123") throw new Error("DPAPI round trip returned the wrong value.");
  const names=await vault.list();
  if(names.length!==1||names[0]!=="provider.openai") throw new Error("Vault list did not return the stored secret name.");
  const tampered=createSecretVault({file:process.env.TRUST5_TAMPERED_FILE,platform:"win32"});
  fs.writeFileSync(process.env.TRUST5_TAMPERED_FILE,JSON.stringify({"provider.openai":"AAAA"}));
  let rejected=false;
  try { await tampered.get("provider.openai"); } catch(_) { rejected=true; }
  if(!rejected) throw new Error("Tampered DPAPI blob was accepted.");
  const removed=await vault.remove("provider.openai");
  if(!removed.removed||(await vault.get("provider.openai"))!==null) throw new Error("Vault delete failed.");
  console.log("DPAPI_VAULT_OK");
})().catch((error)=>{ console.error(error.message||String(error)); process.exit(1); });
'@
[System.IO.File]::WriteAllText($testScript,$source,[System.Text.UTF8Encoding]::new($false))
$oldVaultFile=$env:TRUST5_VAULT_FILE
$oldTamperedFile=$env:TRUST5_TAMPERED_FILE
try {
 $env:TRUST5_VAULT_FILE=$vaultFile
 $env:TRUST5_TAMPERED_FILE=$tamperedFile
 & node $testScript $companionDir
 if($LASTEXITCODE -ne 0){throw 'Windows DPAPI vault integration test failed.'}
 Write-Host 'Windows DPAPI vault test passed: encrypt, decrypt, tamper rejection and delete.'
} finally {
 $env:TRUST5_VAULT_FILE=$oldVaultFile
 $env:TRUST5_TAMPERED_FILE=$oldTamperedFile
 Remove-Item $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
