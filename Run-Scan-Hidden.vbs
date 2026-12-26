Option Explicit
Dim fso, shell, here
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = here
' Start Scan-Trust5.cmd with no console window. It opens the Key scanner in
' Trust5 Settings in Chrome, not the side panel page in a tab.
shell.Run "cmd.exe /c """ & here & "\Scan-Trust5.cmd""", 0, False
