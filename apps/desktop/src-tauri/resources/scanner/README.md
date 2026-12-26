# Scanner resources

`scripts/prepare-resources.mjs` copies `packages/scanner` and `packages/vault`
here before `cargo tauri build`. The installed layout is:

```
resources/
  scanner/src/index.js
  scanner/fixtures/known-fakes.json
  vault/src/*.mjs
  bridge/trustfive-bridge.exe
  bridge/trustfive-bridge.json.template
```
