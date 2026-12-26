@echo off
setlocal
rem Trust5 one-click Windows setup. No admin rights needed.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Trust5-Setup.ps1" %*
if errorlevel 1 (
  echo.
  echo Trust5 setup did not finish. Read the message above.
  pause
  exit /b 1
)
exit /b 0
