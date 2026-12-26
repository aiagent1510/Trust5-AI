; Trust5 local setup (NSIS 3 / MUI2) for the extension + local helper package.
; Per-user install into %LOCALAPPDATA%\Trust5. No admin rights needed.
; Extracts the Trust5 package, stops old Trust5 processes from the same folder,
; runs Install-Trust5.ps1 (shortcuts, Windows startup, helper, local AI) and
; writes an uninstaller. Existing keys (.env, .service-data) are kept.
;
; Build on Linux or Windows with:
;   makensis -DAppVersion=0.50.0 /DPayloadDir=... /DOutputDir=... platform/installer/Trust5-Local-Setup.nsi

Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"

!ifndef AppVersion
  !define AppVersion "0.50.0"
!endif
!ifndef PayloadDir
  !define PayloadDir "..\..\dist\installer\local-payload"
!endif
!ifndef OutputDir
  !define OutputDir "..\..\dist\installer"
!endif

!define APP_NAME "Trust5"
!define APP_PUBLISHER "Trust5"
!define APP_URL "https://trustfive.co.uk"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Trust5"

Name "${APP_NAME} ${AppVersion}"
OutFile "${OutputDir}\Trust5-Setup-${AppVersion}.exe"
InstallDir "$LOCALAPPDATA\Trust5"
InstallDirRegKey HKCU "${UNINSTALL_KEY}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show
BrandingText "Trust5 · trustfive.co.uk"

VIProductVersion "${AppVersion}.0"
VIAddVersionKey "ProductName" "Trust5"
VIAddVersionKey "ProductVersion" "${AppVersion}"
VIAddVersionKey "FileVersion" "${AppVersion}"
VIAddVersionKey "FileDescription" "Trust5 Setup"
VIAddVersionKey "CompanyName" "Trust5"
VIAddVersionKey "LegalCopyright" "Trust5"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Install Trust5 ${AppVersion}"
!define MUI_WELCOMEPAGE_TEXT "This installs Trust5 on this PC: the Chrome extension files, the local helper, the Free-LLM Router, Node.js and the startup scripts.$\r$\n$\r$\nYour saved keys and settings stay in the folder you pick. They are not overwritten. No administrator password is needed.$\r$\n$\r$\nClick Next to continue."
!define MUI_DIRECTORYPAGE_TEXT_TOP "Trust5 installs into this folder. If you already use Trust5, pick your existing Trust5 folder so your keys and settings stay."
!define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "Trust5 is installed"
!define MUI_FINISHPAGE_TITLE "Trust5 is installed"
; When the extension is published, build with -DWebStoreUrl=https://chromewebstore.google.com/detail/...
; to send the user to its Chrome Web Store page instead of the manual Load unpacked step.
!ifdef WebStoreUrl
  !define MUI_FINISHPAGE_TEXT "The Trust5 helper and the local router are starting in the background.$\r$\n$\r$\nChrome opens on the Trust5 page in the Chrome Web Store. Click Add to Chrome, then Add extension.$\r$\n$\r$\nClick the Trust5 icon in Chrome. In the side panel click Get started. It starts the helper and the local router. The Local router icon starts the router if needed and opens the green router dashboard in a browser tab, and the Key scanner icon runs a scan."
  !define MUI_FINISHPAGE_LINK "Open Trust5 in the Chrome Web Store"
  !define MUI_FINISHPAGE_LINK_LOCATION "${WebStoreUrl}"
!else
  !define MUI_FINISHPAGE_TEXT "The Trust5 helper and the local router are starting in the background.$\r$\n$\r$\nChrome opens for one step:$\r$\n- If Trust5 is already on chrome://extensions, click Reload on its card.$\r$\n- If not, turn on Developer mode, click Load unpacked, press Ctrl+V in the folder box (the folder path is on your clipboard) and press Enter.$\r$\n$INSTDIR\extension$\r$\n$\r$\nAfter that, click the Trust5 icon in the Chrome toolbar (or press Ctrl+E) to open the side panel. In the side panel click Get started if it shows. The Local router icon starts the router if needed and opens the green router dashboard in a browser tab, and the Key scanner icon runs a scan."
  !define MUI_FINISHPAGE_LINK "Trust5 website: trustfive.co.uk"
  !define MUI_FINISHPAGE_LINK_LOCATION "${APP_URL}"
!endif

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Section "Trust5" SecMain
  SectionIn RO

  ; Stop old Trust5 helper, router and Companion from this folder before files
  ; are replaced. Other Node.js programs are not touched.
  InitPluginsDir
  File "/oname=$PLUGINSDIR\Stop-Trust5.ps1" "${PayloadDir}\Stop-Trust5.ps1"
  DetailPrint "Stopping any Trust5 processes from $INSTDIR..."
  nsExec::ExecToLog 'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\Stop-Trust5.ps1" -Folder "$INSTDIR"'

  SetOutPath "$INSTDIR"
  SetOverwrite on
  ; Continue if a file is briefly locked (for example by antivirus).
  ; node.exe is copied separately below: it is the one file that a running
  ; Trust5 helper uses, so Trust5 or antivirus can lock it for a moment.
  DetailPrint "Copying Trust5 files..."
  File /nonfatal /r /x "node.exe" "${PayloadDir}\*.*"

  ; Copy runtime\node\node.exe from a temp copy and retry until the old file is
  ; free. This stops the "Error opening file for writing" prompt when Trust5
  ; or antivirus holds node.exe during an update.
  DetailPrint "Installing the Trust5 Node.js runtime..."
  File "/oname=$PLUGINSDIR\node.exe" "${PayloadDir}\runtime\node\node.exe"
  CreateDirectory "$INSTDIR\runtime\node"
  FileOpen $0 "$PLUGINSDIR\node.exe" r
  FileSeek $0 0 END $1
  FileClose $0
  StrCpy $2 0
  StrCpy $3 0
  ${Do}
    Delete "$INSTDIR\runtime\node\node.exe"
    CopyFiles /SILENT "$PLUGINSDIR\node.exe" "$INSTDIR\runtime\node\node.exe"
    FileOpen $0 "$INSTDIR\runtime\node\node.exe" r
    ${If} $0 != ""
      FileSeek $0 0 END $4
      FileClose $0
      ${If} $4 == $1
        StrCpy $3 1
        ${ExitDo}
      ${EndIf}
    ${EndIf}
    ; The file is still locked. Stop Trust5 again (the extension can start the
    ; helper again) and wait for Windows to free the file.
    ${If} $2 < 3
      nsExec::ExecToLog 'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\Stop-Trust5.ps1" -Folder "$INSTDIR"'
      Pop $5
    ${EndIf}
    Sleep 1000
    IntOp $2 $2 + 1
  ${LoopWhile} $2 < 20
  ${If} $3 == 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "Trust5 could not replace its Node.js runtime because another program is still using it.$\r$\n$\r$\nClose Trust5 and Chrome, then run Trust5 Setup again."
  ${EndIf}

  DetailPrint "Setting up shortcuts, Windows startup, the helper and the local API..."
!ifdef WebStoreUrl
  nsExec::ExecToLog 'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\Install-Trust5.ps1" -WebStoreUrl "${WebStoreUrl}"'
!else
  nsExec::ExecToLog 'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\Install-Trust5.ps1"'
!endif
  Pop $0
  ${If} $0 != 0
    DetailPrint "Trust5 setup reported code $0. Read the setup details above, or see Trust5-Setup-Report.txt on your Desktop."
    MessageBox MB_OK|MB_ICONEXCLAMATION "Trust5 files are copied, but setup did not finish (code $0).$\r$\n$\r$\nIf Trust5-Setup-Report.txt opened on your Desktop, send that file for help.$\r$\nOtherwise run Install-Trust5.cmd in this folder:$\r$\n$INSTDIR"
  ${EndIf}

  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Trust5"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${AppVersion}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "URLInfoAbout" "${APP_URL}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  ; Stop running Trust5 processes from this folder.
  IfFileExists "$INSTDIR\Stop-Trust5.ps1" 0 +2
    nsExec::ExecToLog 'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\Stop-Trust5.ps1" -Folder "$INSTDIR"'

  Delete "$DESKTOP\Trust5 Scan.lnk"
  Delete "$SMPROGRAMS\Trust5 Scan.lnk"
  Delete "$SMSTARTUP\Trust5 Helper.lnk"

  ; Remove program files. Saved keys (.env) and local data stay unless chosen below.
  RMDir /r "$INSTDIR\extension"
  RMDir /r "$INSTDIR\agent"
  RMDir /r "$INSTDIR\brand"
  RMDir /r "$INSTDIR\docs"
  RMDir /r "$INSTDIR\platform"
  RMDir /r "$INSTDIR\runtime"
  RMDir /r "$INSTDIR\service"
  RMDir /r "$INSTDIR\src"
  RMDir /r "$INSTDIR\tools"
  Delete "$INSTDIR\manifest.json"
  Delete "$INSTDIR\package.json"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\LICENSE-APACHE-2.0"
  Delete "$INSTDIR\THIRD_PARTY_NOTICES.md"
  Delete "$INSTDIR\START-HERE.txt"
  Delete "$INSTDIR\.env.example"
  Delete "$INSTDIR\Install-Trust5.ps1"
  Delete "$INSTDIR\Install-Trust5.cmd"
  Delete "$INSTDIR\Stop-Trust5.ps1"
  Delete "$INSTDIR\Start-Trust5.cmd"
  Delete "$INSTDIR\Scan-Trust5.cmd"
  Delete "$INSTDIR\Trust5-Startup.cmd"
  Delete "$INSTDIR\Trust5-Native-Host.cmd"
  Delete "$INSTDIR\Trust5-Bridge-Host.cmd"
  Delete "$INSTDIR\install-bridge.cmd"
  Delete "$INSTDIR\Run-Helper-Hidden.vbs"
  Delete "$INSTDIR\Run-Scan-Hidden.vbs"
  Delete "$INSTDIR\Uninstall.exe"

  MessageBox MB_YESNO|MB_ICONQUESTION "Also delete your saved keys and settings in $INSTDIR?" IDNO keep_data
  RMDir /r "$INSTDIR"
  Goto done
keep_data:
  RMDir "$INSTDIR"
done:
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
