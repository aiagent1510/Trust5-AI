Option Explicit
Dim fso, shell, here, dataDir, q, nodePath, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = here
dataDir = here & "\.service-data"
If Not fso.FolderExists(dataDir) Then fso.CreateFolder(dataDir)
q = Chr(34)
' 0 = hidden window. The Trust5 startup wrapper starts the helper and the
' Companion, generates the local pairing secret, and checks health.
' Logs go to .service-data\startup.log for diagnosis.
' Use Trust5's private Node.js when it exists, so Windows PATH is not needed.
If fso.FileExists(here & "\runtime\node\node.exe") Then
  nodePath = here & "\runtime\node\node.exe"
  cmd = "cmd.exe /c " & q & q & nodePath & q & " " & q & "service\startup-wrapper.mjs" & q & " >> " & q & ".service-data\startup.log" & q & " 2>&1" & q
  shell.Run cmd, 0, False
  ' Start the local AI stack (Free-LLM Router and ngrok when configured) hidden.
  ' Status goes to .service-data\local-ai.log.
  If fso.FileExists(here & "\tools\start-local-ai.mjs") Then
    cmd = "cmd.exe /c " & q & q & nodePath & q & " " & q & "tools\start-local-ai.mjs" & q & " --quiet >> " & q & ".service-data\local-ai-cmd.log" & q & " 2>&1" & q
    shell.Run cmd, 0, False
  End If
Else
  shell.Run "cmd.exe /c node service\startup-wrapper.mjs >> .service-data\startup.log 2>&1", 0, False
  If fso.FileExists(here & "\tools\start-local-ai.mjs") Then
    shell.Run "cmd.exe /c node tools\start-local-ai.mjs --quiet >> .service-data\local-ai-cmd.log 2>&1", 0, False
  End If
End If
