@echo off
setlocal
set "ROOT=%~dp0..\.."
if exist "%LOCALAPPDATA%\Trust5\platform\bin\trust5.mjs" set "ROOT=%LOCALAPPDATA%\Trust5"
set "NODE=node"
if exist "%ROOT%\runtime\node\node.exe" set "NODE=%ROOT%\runtime\node\node.exe"
if not exist "%ROOT%\desktop" mkdir "%ROOT%\desktop" >nul 2>nul
if not defined TRUST5_DESKTOP_DATA set "TRUST5_DESKTOP_DATA=%LOCALAPPDATA%\Trust5\desktop"
"%NODE%" "%ROOT%\platform\bin\trust5.mjs" serve >> "%TRUST5_DESKTOP_DATA%\desktop.log" 2>&1
