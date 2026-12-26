@echo off
setlocal
reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\co.uk.trustfive.bridge" /f >nul 2>nul
reg delete "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\co.uk.trustfive.bridge" /f >nul 2>nul
reg delete "HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\co.uk.trustfive.bridge" /f >nul 2>nul
reg delete "HKCU\Software\Chromium\NativeMessagingHosts\co.uk.trustfive.bridge" /f >nul 2>nul
echo Bridge registry entries removed.
echo The vault in %APPDATA%\TrustFive was kept. Remove that folder yourself to delete all saved keys.
endlocal
