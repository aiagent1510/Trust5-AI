# Trust5 Authenticode signing

The release workflow signs the Windows PowerShell scripts with Authenticode before it builds the ZIP and the Ed25519 package signature.

Signed files:

- `tools/trust5-companion/Update-Trust5.ps1`
- `tools/trust5-companion/install-startup.ps1`
- `tools/trust5-companion/uninstall-startup.ps1`

## Required GitHub Actions secrets

| Secret | Value |
| --- | --- |
| `TRUST5_WINDOWS_CERT_PFX_BASE64` | Base64 text of a code-signing `.pfx` file |
| `TRUST5_WINDOWS_CERT_PASSWORD` | Password for that `.pfx` file |

The certificate must chain to a Windows-trusted code-signing CA. The tag release job signs each script with SHA-256 and a DigiCert timestamp, then verifies each signature. The job fails closed when either secret is missing or a signature is not `Valid`.

```powershell
# Create the base64 text for the secret without printing the certificate.
[Convert]::ToBase64String([IO.File]::ReadAllBytes('C:\secure\trust5-codesign.pfx'))
```

## Verify a downloaded script

```powershell
Get-AuthenticodeSignature .\Update-Trust5.ps1 | Format-List Status, StatusMessage, SignerCertificate
```

`Status` must be `Valid`. The ZIP also has the detached Ed25519 signature published by the release workflow. Authenticode signs the PowerShell files inside the ZIP; the Ed25519 signature covers the whole ZIP and binds it to the update feed.

## Branch and pull-request builds

Branch and pull-request builds use unsigned copies of the scripts so CI can test packaging without a certificate. Only tagged releases require Authenticode signatures. The Windows Companion CI also has a self-signed certificate test that signs a temporary copy and checks that tampering produces `HashMismatch`.

## Important limits

- Authenticode does not sign `node.exe` or the ZIP container. Install Node.js from a trusted source and verify the Trust5 ZIP with the pinned Ed25519 key.
- Do not commit the `.pfx` file or its password. Store both only as GitHub Actions secrets.
- Losing the certificate delays future releases until a replacement certificate is configured.
