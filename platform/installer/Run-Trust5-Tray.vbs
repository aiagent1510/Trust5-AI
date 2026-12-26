' Starts the Trust5 tray icon with no console window.
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
tray = fso.GetParentFolderName(WScript.ScriptFullName) & "\Trust5-Tray.ps1"
shell.Run "powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & tray & """", 0, False
