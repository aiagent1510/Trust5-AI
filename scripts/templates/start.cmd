@echo off
setlocal
set "HERE=%~dp0"
set "WANT=%HERE%bridge\trustfive-bridge.json"

rem Portable zip breaks on folder move: check the registered manifest path.
set "REGSET="
for /f "tokens=2,*" %%A in ('reg query "HKCU\Software\Google\Chrome\NativeMessagingHosts\co.uk.trustfive.bridge" /ve 2^>nul ^| findstr /i "REG_SZ"') do set "REGSET=%%B"
if /i not "%REGSET%"=="%WANT%" (
  if exist "%HERE%install-bridge.cmd" call "%HERE%install-bridge.cmd" >nul
)

set "PATH=%HERE%;%PATH%"
start "" "%HERE%TrustFive.exe"
endlocal
