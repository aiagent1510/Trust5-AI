@echo off
setlocal EnableExtensions
cd /d "%~dp0"

set "T5NODE=%~dp0runtime\node\node.exe"
if exist "%T5NODE%" goto :node_ready
where node >nul 2>nul
if errorlevel 1 goto :no_node
set "T5NODE=node"
:node_ready
"%T5NODE%" -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=5)?0:1)" >nul 2>nul
if errorlevel 1 goto :old_node

"%T5NODE%" -e "fetch('http://127.0.0.1:47800/health').then(r=>r.json()).then(j=>process.exit(j&&j.service==='trust5-service'?0:1)).catch(()=>process.exit(1))"
if not errorlevel 1 goto :helper_ready

if not exist ".service-data" mkdir ".service-data"
start "" /b wscript.exe "%~dp0Run-Helper-Hidden.vbs"
set /a TRIES=0

:wait_helper
"%T5NODE%" -e "fetch('http://127.0.0.1:47800/health').then(r=>r.json()).then(j=>process.exit(j&&j.service==='trust5-service'?0:1)).catch(()=>process.exit(1))"
if not errorlevel 1 goto :helper_ready
set /a TRIES+=1
if %TRIES% GEQ 20 goto :helper_failed
ping -n 2 127.0.0.1 >nul
goto :wait_helper

:helper_ready
set "EXTID="
set "EXTIDFILE=%~dp0.service-data\extension-id.txt"
if exist "%APPDATA%\TrustFive\extension-id.txt" set "EXTIDFILE=%APPDATA%\TrustFive\extension-id.txt"
if exist "%EXTIDFILE%" set /p EXTID=<"%EXTIDFILE%"
rem The saved id can be stale (for example from an older Trust5 extension).
rem Use it only when it matches the id of the installed extension; otherwise
rem the browser shows a blocked page for an id that is not loaded.
"%T5NODE%" "%~dp0tools\extension-id.mjs" --check "%EXTIDFILE%" "%~dp0extension\manifest.json" >nul 2>nul
if not errorlevel 1 if defined EXTID goto :open_trust5
set "EXTID="

rem Not paired yet. Open the official (unlisted) Chrome Web Store listing once.
call :find_browser
if not defined BROWSER goto :no_browser
echo %~dp0extension| clip
start "" "%BROWSER%" "https://chromewebstore.google.com/detail/kephadopoalnodjmibogekilhfcoahbg"
echo.
echo Opening the Trust5 page in the Chrome Web Store...
echo Click Add to Chrome, then Add extension. Trust5 opens and connects by itself.
echo Then click the Trust5 icon in Chrome (or press Ctrl+E). Use the Key scanner icon in the side panel.
echo.
echo If the listing is not reachable, open %EXT_PAGE%, turn on Developer mode,
echo click Load unpacked, press Ctrl+V in the folder box (the path is on your clipboard), and press Enter.
ping -n 12 127.0.0.1 >nul
goto :eof

:open_trust5
call :find_browser
if not defined BROWSER goto :no_browser
rem Open the Trust5 chat, not the Settings page. The tabs already open stay
rem as they are. Chrome will not let a script open the real side panel
rem without a click; the panel layout (?layout=panel) gives the same chat in
rem a tab. Click the Trust5 icon or press Ctrl+E for the side panel itself.
start "" "%BROWSER%" "chrome-extension://%EXTID%/src/sidepanel/sidepanel.html?layout=panel"
goto :eof

:find_browser
set "BROWSER="
set "EXT_PAGE=chrome://extensions/"
for %%P in (
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  "%LocalAppData%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles%\Google\Chrome Beta\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome Beta\Application\chrome.exe"
  "%LocalAppData%\Google\Chrome Beta\Application\chrome.exe"
  "%ProgramFiles%\Google\Chrome SxS\Application\chrome.exe"
  "%LocalAppData%\Google\Chrome SxS\Application\chrome.exe"
  "%ProgramFiles%\Chromium\Application\chrome.exe"
  "%LocalAppData%\Chromium\Application\chrome.exe"
) do if not defined BROWSER if exist "%%~P" set "BROWSER=%%~P"
if defined BROWSER goto :browser_done
for %%P in (
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%LocalAppData%\Microsoft\Edge\Application\msedge.exe"
) do if not defined BROWSER if exist "%%~P" set "BROWSER=%%~P"
if defined BROWSER set "EXT_PAGE=edge://extensions/"
:browser_done
exit /b 0

:helper_failed
echo Trust5 helper did not start. See .service-data\helper.log for details.
ping -n 6 127.0.0.1 >nul
goto :eof

:no_browser
echo Open Chrome or Edge and click the Trust5 icon in the toolbar to run the scan.
ping -n 6 127.0.0.1 >nul
goto :eof

:no_node
echo Trust5 needs Node.js 22.5 or newer. Run Install-Trust5.cmd once to install it.
start "" "https://nodejs.org/en/download"
ping -n 6 127.0.0.1 >nul
goto :eof

:old_node
echo Trust5 needs Node.js 22.5 or newer. Run Install-Trust5.cmd once to install it.
start "" "https://nodejs.org/en/download"
ping -n 6 127.0.0.1 >nul
goto :eof
