@echo off
setlocal
title Trust5 startup
cd /d "%~dp0"
set "T5NODE=%~dp0runtime\node\node.exe"
if exist "%T5NODE%" goto :node_ready
where node >nul 2>nul
if errorlevel 1 (
  echo Trust5 needs Node.js 22.5 or newer. Run Install-Trust5.cmd once.
  pause
  exit /b 1
)
set "T5NODE=node"
:node_ready
if exist "%~dp0tools\setup-local-ai.mjs" "%T5NODE%" "%~dp0tools\setup-local-ai.mjs" --if-needed
if exist "%~dp0tools\start-local-ai.mjs" "%T5NODE%" "%~dp0tools\start-local-ai.mjs" --quiet
"%T5NODE%" "%~dp0service\startup-wrapper.mjs"
set "CODE=%ERRORLEVEL%"
echo.
if "%CODE%"=="0" (echo Trust5 startup and health check passed.) else (echo Trust5 startup health check failed. See .service-data\startup.log)
echo You can close this window.
pause
exit /b %CODE%
