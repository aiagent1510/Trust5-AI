@echo off
rem Chrome native messaging bridge for Trust5. Chrome starts this file when
rem the extension asks for shared vault providers. Stdout must stay clean for frames.
setlocal
cd /d "%~dp0"
set "T5NODE=%~dp0runtime\node\node.exe"
if not exist "%T5NODE%" set "T5NODE=node"
"%T5NODE%" "%~dp0service\trustfive-bridge.mjs"
