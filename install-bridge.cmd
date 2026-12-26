@echo off
rem Register the per-user Trust5 native messaging hosts (no admin rights).
rem Chrome only allows exact extension ids. Copy your extension id into
rem .service-data\extension-id.txt, or pass it as the first argument.
setlocal
cd /d "%~dp0"
set "T5NODE=%~dp0runtime\node\node.exe"
if not exist "%T5NODE%" set "T5NODE=node"
"%T5NODE%" "%~dp0service\register-native-hosts.mjs" %*
