@echo off
rem Chrome native messaging host for Trust5. Chrome starts this file when the
rem extension asks to wake the local helper. Stdout must stay clean for frames.
setlocal
cd /d "%~dp0"
set "T5NODE=%~dp0runtime\node\node.exe"
if not exist "%T5NODE%" set "T5NODE=node"
"%T5NODE%" "%~dp0service\native-helper.mjs"
