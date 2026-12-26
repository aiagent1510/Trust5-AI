' Starts Trust5 Desktop with no console window.
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
If fso.FileExists(shell.ExpandEnvironmentStrings("%LOCALAPPDATA%\Trust5\platform\installer\Trust5-Desktop.cmd")) Then
  shell.Run """" & shell.ExpandEnvironmentStrings("%LOCALAPPDATA%\Trust5\platform\installer\Trust5-Desktop.cmd") & """", 0, False
Else
  shell.Run """" & fso.GetParentFolderName(WScript.ScriptFullName) & "\Trust5-Desktop.cmd" & """", 0, False
End If
