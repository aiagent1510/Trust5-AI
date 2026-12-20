$ErrorActionPreference='Stop'
$tempRoot=Join-Path $env:TEMP ('trust5-authenticode-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
$certificate=$null
try {
 $certificate=New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Trust5 CI Test Code Signing' -CertStoreLocation 'Cert:\CurrentUser\My' -NotAfter (Get-Date).AddDays(1) -KeyExportPolicy Exportable
 if(-not $certificate){throw 'Could not create a test code-signing certificate.'}
 $source=Join-Path $PSScriptRoot '..\Update-Trust5.ps1'
 $signedCopy=Join-Path $tempRoot 'Update-Trust5.ps1'
 Copy-Item $source $signedCopy
 $signature=Set-AuthenticodeSignature -FilePath $signedCopy -Certificate $certificate -HashAlgorithm SHA256
 if($signature.Status -eq 'HashMismatch' -or -not $signature.SignerCertificate){throw "Authenticode signing failed: $($signature.Status) $($signature.StatusMessage)"}
 $signedText=Get-Content $signedCopy -Raw
 if($signedText -notmatch 'SIG # Begin signature block'){throw 'Signed script is missing the Authenticode signature block.'}
 $check=Get-AuthenticodeSignature -FilePath $signedCopy
 if($check.SignerCertificate.Thumbprint -ne $certificate.Thumbprint){throw 'Signed script certificate does not match the test certificate.'}
 $tokens=$null; $errors=$null
 [System.Management.Automation.Language.Parser]::ParseFile($signedCopy,[ref]$tokens,[ref]$errors)|Out-Null
 if($errors.Count){throw 'Signed PowerShell script no longer parses.'}
 $newlineIndex=$signedText.IndexOf("`n")
 if($newlineIndex -lt 0){throw 'Signed script has no line break to tamper.'}
 $tamperedText=$signedText.Insert($newlineIndex+1,"# tampered test content`n")
 Set-Content -Path $signedCopy -Value $tamperedText -Encoding utf8 -NoNewline
 $tampered=Get-AuthenticodeSignature -FilePath $signedCopy
 if($tampered.Status -ne 'HashMismatch'){throw "Tampering was not detected; signature status was $($tampered.Status)."}
 Write-Host 'Authenticode test passed: script signed and tampering detected.'
} finally {
 if($certificate){Remove-Item ("Cert:\CurrentUser\My\"+$certificate.Thumbprint) -Force -ErrorAction SilentlyContinue}
 Remove-Item $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
