; Trust5 Windows installer (Inno Setup 6).
; Built in CI on windows-latest after the payload folder is prepared.
; The per-user setup script does the real install, startup setup and health check.
#ifndef AppVersion
  #define AppVersion "0.36.0"
#endif
#ifndef PayloadDir
  #define PayloadDir "..\..\dist\installer\payload"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\dist\installer"
#endif

[Setup]
AppId={{8F3C2A54-5B0E-4B9E-9C3B-7E5D2A6F1A10}
AppName=Trust5
AppVersion={#AppVersion}
AppPublisher=Trust5
AppPublisherURL=https://trustfive.co.uk
DefaultDirName={localappdata}\Trust5
DefaultGroupName=Trust5
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir={#OutputDir}
OutputBaseFilename=Trust5-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayName=Trust5
VersionInfoVersion={#AppVersion}.0
SetupLogging=yes

[Files]
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Run]
Filename: "powershell.exe"; Parameters: "-NoLogo -NoProfile -ExecutionPolicy Bypass -File ""{app}\platform\installer\Trust5-Setup.ps1"" -InstallDir ""{app}"""; StatusMsg: "Installing Trust5, starting Companion and checking health…"; Flags: runhidden waituntilterminated
Filename: "{app}\platform\installer\Trust5-Desktop.cmd"; Description: "Open Trust5 Desktop"; Flags: postinstall nowait skipifsilent shellexec

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoLogo -NoProfile -ExecutionPolicy Bypass -File ""{app}\platform\installer\Trust5-Setup.ps1"" -InstallDir ""{app}"" -Uninstall"; Flags: runhidden waituntilterminated

[UninstallDelete]
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\src"
Type: filesandordirs; Name: "{app}\platform"
Type: filesandordirs; Name: "{app}\service"
Type: filesandordirs; Name: "{app}\agent"
Type: filesandordirs; Name: "{app}\tools"
Type: filesandordirs; Name: "{app}\docs"
Type: filesandordirs; Name: "{app}\icons"
