; Trust5 Windows installer (NSIS 3 / MUI2).
; Per-user install into %LOCALAPPDATA%\Trust5. No admin rights needed.
; The real work (Node check, startup, Companion, pairing, desktop shortcut
; verification, install state) is done by Trust5-Setup.ps1 after files are copied.
; Build on Linux or Windows with:
;   makensis -DAppVersion=0.36.0 /DPayloadDir=... /DOutputDir=... platform/installer/Trust5-Setup.nsi

Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"

!ifndef AppVersion
  !define AppVersion "0.36.0"
!endif
!ifndef PayloadDir
  !define PayloadDir "..\..\dist\installer\payload"
!endif
!ifndef OutputDir
  !define OutputDir "..\..\dist\installer"
!endif

!define APP_NAME "Trust5"
!define APP_PUBLISHER "Trust5"
!define APP_URL "https://trustfive.co.uk"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Trust5"
!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"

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
VIAddVersionKey "FileDescription" "Trust5 Desktop Setup"
VIAddVersionKey "CompanyName" "Trust5"
VIAddVersionKey "LegalCopyright" "Trust5"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Welcome to Trust5"
!define MUI_WELCOMEPAGE_TEXT "This installs Trust5 Desktop, the Trust5 Companion, the Trust5 CLI, the local AI helper (llama.cpp via Trust5) and the Chrome Native Messaging host.$\r$\n$\r$\nTrust5 installs for your Windows account only. No administrator password is needed. Your data stays separate from program files.$\r$\n$\r$\nClick Next to continue."
!define MUI_DIRECTORYPAGE_TEXT_TOP "Trust5 installs into this folder. Your settings, credentials and models stay here during upgrades."
!define MUI_FINISHPAGE_TITLE "Trust5 is installed"
!define MUI_FINISHPAGE_TEXT "Trust5 is starting the Companion and opening the Setup wizard. The wizard detects your PC, recommends local AI, downloads and verifies the model, connects Chrome and runs health checks.$\r$\n$\r$\nIf the Chrome extension is missing, open the Trust5 listing in the Chrome Web Store. Chrome controls extension installs and updates."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchTrust5
!define MUI_FINISHPAGE_RUN_TEXT "Open Trust5 now"
!define MUI_FINISHPAGE_LINK "Trust5 website: trustfive.co.uk"
!define MUI_FINISHPAGE_LINK_LOCATION "${APP_URL}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Function LaunchTrust5
  Exec '"$WINDIR\System32\wscript.exe" "$INSTDIR\platform\installer\Run-Trust5-Desktop.vbs"'
FunctionEnd

Section "Trust5" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${PayloadDir}\*.*"

  ; Start Menu and desktop shortcuts.
  SetOutPath "$INSTDIR"
  CreateShortCut "$SMPROGRAMS\Trust5.lnk" "$WINDIR\System32\wscript.exe" '"$INSTDIR\platform\installer\Run-Trust5-Desktop.vbs"' "" 0 SW_SHOWNORMAL "" "Open Trust5 Desktop"
  CreateShortCut "$DESKTOP\Trust5.lnk" "$WINDIR\System32\wscript.exe" '"$INSTDIR\platform\installer\Run-Trust5-Desktop.vbs"' "" 0 SW_SHOWNORMAL "" "Open Trust5 Desktop"
  CreateShortCut "$SMPROGRAMS\Trust5 Companion.lnk" "$WINDIR\System32\wscript.exe" '"$INSTDIR\Run-Helper-Hidden.vbs"' "" 0 SW_SHOWNORMAL "" "Trust5 helper and Companion"

  ; Windows startup for the Companion and tray (per user).
  WriteRegStr HKCU "${RUN_KEY}" "Trust5 Startup" '"$WINDIR\System32\wscript.exe" "$INSTDIR\Run-Helper-Hidden.vbs"'
  WriteRegStr HKCU "${RUN_KEY}" "Trust5 Tray" '"$WINDIR\System32\wscript.exe" "$INSTDIR\platform\installer\Run-Trust5-Tray.vbs"'

  ; Run the per-user setup: Node check, Chrome Native Messaging, pairing secret,
  ; Companion start, health check, shortcuts verification and install-state.json.
  DetailPrint "Setting up Trust5 Companion, Chrome pairing and health check..."
  nsExec::ExecToLog 'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\platform\installer\Trust5-Setup.ps1" -InstallDir "$INSTDIR" -SourceDir "$INSTDIR" -NoLaunch'
  Pop $0
  ${If} $0 != 0
    DetailPrint "Trust5 setup reported code $0. You can run the Setup wizard from Trust5 Desktop to finish."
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
  ; Stop services and remove startup registration, shortcuts and native host.
  nsExec::ExecToLog 'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\platform\installer\Trust5-Setup.ps1" -InstallDir "$INSTDIR" -Uninstall'
  Pop $0

  Delete "$SMPROGRAMS\Trust5.lnk"
  Delete "$SMPROGRAMS\Trust5 Scan.lnk"
  Delete "$SMPROGRAMS\Trust5 Companion.lnk"
  Delete "$DESKTOP\Trust5.lnk"
  Delete "$DESKTOP\Trust5 Scan.lnk"
  DeleteRegValue HKCU "${RUN_KEY}" "Trust5 Startup"
  DeleteRegValue HKCU "${RUN_KEY}" "Trust5 Tray"
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.trust5.helper"
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\co.uk.trustfive.bridge"
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.trust5.helper"
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\co.uk.trustfive.bridge"
  DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\com.trust5.helper"
  DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\co.uk.trustfive.bridge"

  ; Remove program files. User data stays unless the user chooses to delete it.
  RMDir /r "$INSTDIR\runtime"
  RMDir /r "$INSTDIR\bin"
  RMDir /r "$INSTDIR\src"
  RMDir /r "$INSTDIR\icons"
  RMDir /r "$INSTDIR\agent"
  RMDir /r "$INSTDIR\service"
  RMDir /r "$INSTDIR\platform"
  RMDir /r "$INSTDIR\tools"
  RMDir /r "$INSTDIR\docs"
  RMDir /r "$INSTDIR\brand"
  Delete "$INSTDIR\manifest.json"
  Delete "$INSTDIR\package.json"
  Delete "$INSTDIR\Install-Trust5.ps1"
  Delete "$INSTDIR\Install-Trust5.cmd"
  Delete "$INSTDIR\Start-Trust5.cmd"
  Delete "$INSTDIR\Scan-Trust5.cmd"
  Delete "$INSTDIR\Trust5-Startup.cmd"
  Delete "$INSTDIR\Trust5-Native-Host.cmd"
  Delete "$INSTDIR\Trust5-Bridge-Host.cmd"
  Delete "$INSTDIR\install-bridge.cmd"
  Delete "$INSTDIR\Run-Helper-Hidden.vbs"
  Delete "$INSTDIR\Run-Scan-Hidden.vbs"
  Delete "$INSTDIR\START-HERE.txt"
  Delete "$INSTDIR\install-state.json"
  Delete "$INSTDIR\Uninstall.exe"

  MessageBox MB_YESNO|MB_ICONQUESTION "Also delete your Trust5 settings, saved credentials, downloaded models and logs?" IDYES purge_data IDNO keep_data
  purge_data:
    RMDir /r "$INSTDIR"
    Goto done
  keep_data:
    ; Remove the folder only if it is empty; data folders are kept.
    RMDir "$INSTDIR"
  done:
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
