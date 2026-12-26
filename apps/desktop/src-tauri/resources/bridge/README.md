# Bridge resources

The build copies `packages/bridge` here and compiles `src/index.js` into
`trustfive-bridge.exe`. `trustfive-bridge.json.template` is the native
messaging manifest template. Installers and `install-bridge.cmd` replace the
placeholders with the absolute bridge path and extension id.
