@echo off
setlocal
set "BRIDGE_DIR=%~dp0bridge"
set "MANIFEST=%BRIDGE_DIR%\trustfive-bridge.json"
set "EXE=%BRIDGE_DIR%\trustfive-bridge.exe"

if not exist "%EXE%" (
  echo trustfive-bridge.exe not found in %BRIDGE_DIR%
  exit /b 1
)

> "%MANIFEST%" (
  echo {
  echo   "name": "co.uk.trustfive.bridge",
  echo   "description": "TrustFive Bridge",
  echo   "path": "%EXE:\=\\%",
  echo   "type": "stdio",
  echo   "allowed_origins": ["chrome-extension://__EXTENSION_ID__/"]
  echo }
)

reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\co.uk.trustfive.bridge" /ve /d "%MANIFEST%" /f >nul
reg add "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\co.uk.trustfive.bridge" /ve /d "%MANIFEST%" /f >nul
reg add "HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\co.uk.trustfive.bridge" /ve /d "%MANIFEST%" /f >nul
reg add "HKCU\Software\Chromium\NativeMessagingHosts\co.uk.trustfive.bridge" /ve /d "%MANIFEST%" /f >nul

echo Bridge installed. Manifest: %MANIFEST%
endlocal
