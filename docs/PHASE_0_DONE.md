# Phase 0 done — Tauri shell and branded installer skeleton

## What was built

- `apps/desktop/src-tauri/` Tauri v2 shell with `Cargo.toml`, `build.rs`,
  `main.rs`, `lib.rs`, `capabilities/default.json` and the complete
  `tauri.conf.json` (product name, identifier, window size, CSP, NSIS
  currentUser, externalBin `binaries/node`, bundled scanner/bridge/vault
  resources, brand icon and header images).
- Plain HTML/CSS/JS setup UI in `apps/desktop/src/` using TrustFive brand
  tokens: status checklist, consent screen, scan screen, add-extension prompt,
  done screen, error card with Retry and Reset vault.
- `apps/desktop/scripts/build.mjs` copies the static frontend to `dist/`;
  `dev-server.mjs` serves `localhost:1420` for `tauri dev`.
- `brand/` tokens, `icon.ico` and installer header bitmap (`installer-header.bmp`).
- `versions.lock.json` with Node 24.22.1 LTS, Tauri CLI/crate/API 2.0.0,
  bundled NSIS, x86_64-pc-windows-msvc, extension id and build tools.
- `scripts/verify-pins.mjs`, `scripts/prepare-node.mjs`,
  `scripts/prepare-resources.mjs`.
- `apps/desktop/src-tauri/windows/hooks.nsh` writes the bridge manifest with an
  absolute path, registers Chrome, Edge, Brave and Chromium per user, creates
  `%APPDATA%\TrustFive`, and removes keys, data, MCP entries on uninstall.
- `apps/extension/` copy of the existing extension with `nativeMessaging`.
- `scripts/verify-uninstall.ps1` post-uninstall check.

## How to verify

- `node scripts/verify-pins.mjs` → OK.
- `node scripts/prepare-node.mjs --check` → prints Node 24.22.1 URL and SHA-256.
- `node scripts/prepare-resources.mjs` → copies scanner, vault, bridge, brand.
- `npm run build --prefix apps/desktop` → writes `apps/desktop/dist/`.
- `node --test tests/agent-shell.test.js` → Tauri config, hooks, brand and
  template checks pass.
- On Windows: run `scripts/build-installer.ps1 -SkipTests` (unsigned) and
  install on a clean Windows 10 VM. Check the branded window opens, installs
  under `%LOCALAPPDATA%\Programs\TrustFive Agent`, and uninstall removes it.

## Known limitations

- Rust/Tauri code was not compiled in this Linux VM; no cargo, MSVC or WebView2.
- NSIS installer EXE was not produced here.
- A signed installer cannot be made until the certificate secrets exist.
- Store extension ID is not known; the fixed development ID is used.

## Next

Phase 1 adds the native bridge, extension pull and `bridge_connections` status
flip.
