@echo off
rem Start the Trust5 helper in the background, open Trust5 in Chrome and start
rem the scan when the extension is already loaded. Otherwise open Chrome's
rem extensions page and the extension folder for the one-time Load unpacked step.
rem Also start the local AI stack (Free-LLM Router and ngrok when configured)
rem hidden. Status goes to .service-data\local-ai.log.
rem Uses Trust5's private Node.js when present, so Windows PATH is not needed.
rem First run only: ask once for optional free keys (hidden typing).
rem Press Enter to skip; the free guest router mode works with no keys.
setlocal
set "T5NODE=%~dp0runtime\node\node.exe"
if not exist "%T5NODE%" set "T5NODE=node"
if exist "%~dp0tools\setup-local-ai.mjs" (
  "%T5NODE%" "%~dp0tools\setup-local-ai.mjs" --if-needed
)
if exist "%~dp0tools\start-local-ai.mjs" (
  start "" /b "%T5NODE%" "%~dp0tools\start-local-ai.mjs" --quiet >nul 2>nul
)
call "%~dp0Scan-Trust5.cmd" %*
