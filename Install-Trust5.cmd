@echo off
setlocal
title Trust5 setup
rem First run only: ask once for optional free keys (hidden typing).
if exist "%~dp0runtime\node\node.exe" (
  if exist "%~dp0tools\setup-local-ai.mjs" "%~dp0runtime\node\node.exe" "%~dp0tools\setup-local-ai.mjs" --if-needed
) else (
  where node >nul 2>nul
  if not errorlevel 1 if exist "%~dp0tools\setup-local-ai.mjs" node "%~dp0tools\setup-local-ai.mjs" --if-needed
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-Trust5.ps1"
set "CODE=%ERRORLEVEL%"
echo.
pause
exit /b %CODE%
