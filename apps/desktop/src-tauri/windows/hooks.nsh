; TrustFive Agent NSIS hooks.
; Per-user install (no UAC). Writes the native messaging manifest with an
; absolute path and registers it for every Chromium browser. Uninstall removes
; every registry key, the TrustFive data folder and TrustFive MCP entries.

!define TF_HOST "co.uk.trustfive.bridge"
!define TF_EXT_ID "chrome-extension://ffbhpfbnjblaomhnaokegekcbaglbolb/"

!macro NSIS_HOOK_POSTINSTALL
  ; Write manifest with absolute path (relative paths silently fail in Chrome).
  FileOpen $0 "$INSTDIR\trustfive-bridge.json" w
  FileWrite $0 '{'
  FileWrite $0 '"name":"${TF_HOST}",'
  FileWrite $0 '"description":"TrustFive Bridge",'
  FileWrite $0 '"path":"$INSTDIR\trustfive-bridge.exe",'
  FileWrite $0 '"type":"stdio",'
  FileWrite $0 '"allowed_origins":["${TF_EXT_ID}"]'
  FileWrite $0 '}'
  FileClose $0

  ; Register for Chrome, Edge, Brave and Chromium (current user only).
  WriteRegStr HKCU "Software\Google\Chrome\NativeMessagingHosts\${TF_HOST}" "" "$INSTDIR\trustfive-bridge.json"
  WriteRegStr HKCU "Software\Microsoft\Edge\NativeMessagingHosts\${TF_HOST}" "" "$INSTDIR\trustfive-bridge.json"
  WriteRegStr HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\${TF_HOST}" "" "$INSTDIR\trustfive-bridge.json"
  WriteRegStr HKCU "Software\Chromium\NativeMessagingHosts\${TF_HOST}" "" "$INSTDIR\trustfive-bridge.json"

  ; Create vault directory.
  CreateDirectory "$APPDATA\TrustFive"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Remove registry keys for all Chromium browsers.
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\${TF_HOST}"
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\${TF_HOST}"
  DeleteRegKey HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\${TF_HOST}"
  DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\${TF_HOST}"
  DeleteRegKey HKCU "Software\TrustFive"

  ; Remove TrustFive MCP entries from common user config files.
  FileOpen $0 "$TEMP\trustfive-remove-mcp.ps1" w
  FileWrite $0 '$$ErrorActionPreference = "SilentlyContinue"$\r$\n'
  FileWrite $0 'foreach ($$f in @("$$env:USERPROFILE\.claude.json","$$env:APPDATA\Claude\claude_desktop_config.json","$$env:APPDATA\Code\User\mcp.json")) {$\r$\n'
  FileWrite $0 '  if (Test-Path $$f) {$\r$\n'
  FileWrite $0 '    $$raw = Get-Content -Raw $$f$\r$\n'
  FileWrite $0 '    $$new = [regex]::Replace($$raw, ''\s*"(trust5|trustfive|free-llm)[^"]*"\s*:\s*\{[^{}]*\}\s*,?'', '''')$\r$\n'
  FileWrite $0 '    if ($$new -ne $$raw) { Set-Content -Path $$f -Value $$new -Encoding UTF8 }$\r$\n'
  FileWrite $0 '  }$\r$\n'
  FileWrite $0 '}$\r$\n'
  FileWrite $0 'Remove-Item -Recurse -Force "$$env:USERPROFILE\.trustfive" -ErrorAction SilentlyContinue$\r$\n'
  FileClose $0
  nsExec::ExecToLog 'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$TEMP\trustfive-remove-mcp.ps1"'
  Delete "$TEMP\trustfive-remove-mcp.ps1"

  ; Remove the vault, consent and logs folder.
  RMDir /r "$APPDATA\TrustFive"
!macroend
