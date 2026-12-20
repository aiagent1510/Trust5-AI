# Trust5 release signing

Trust5 release ZIPs are signed with Ed25519. The matching public key is pinned in `release-public-key.pem` and included in the installed Companion. The updater verifies the detached `.sig` file before it extracts or replaces any installed files.

## Configure GitHub Actions

1. Download the private key generated for this Trust5 public key and keep a secure offline backup.
2. Open the repository on GitHub.
3. Go to **Settings → Secrets and variables → Actions**.
4. Choose **New repository secret**.
5. Set the name to exactly `TRUST5_RELEASE_PRIVATE_KEY`.
6. Paste the complete PEM contents of the private key file as the secret value.
7. Save the secret. Do not commit the private key or put it in an issue, PR comment, source file or workflow log.

The release workflow checks that the private key matches the pinned public key by signing and verifying the package before it publishes a tag release. If the secret is missing or the key does not match, the release job fails closed. Branch CI packages are unsigned test artifacts and are never published as releases.

## First signed release

Install the first signed Trust5 package manually. This bootstraps `src/verifyPackageSignature.js` and `release-public-key.pem` into the stable Companion folder. Later automatic updates require both the ZIP and its detached signature asset.

## Key rotation

Do not replace the private key alone. A rotation requires a planned transition with a new public key pinned in the installed updater, a compatibility period for existing clients, and a separately reviewed release. Losing the private key means a new keypair and a manual bootstrap update are required.
