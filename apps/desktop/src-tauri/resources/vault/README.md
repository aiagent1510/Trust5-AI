# Vault resources

The encrypted SQLite vault package is copied here by
`scripts/prepare-resources.mjs`. It is read by both the scanner sidecar and
the native bridge; Rust reads it only for status and env injection.
