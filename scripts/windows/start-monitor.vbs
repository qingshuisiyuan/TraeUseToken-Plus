' Start the Trae Use Token CLI monitor in the background (no console window).
' Usage: wscript start-monitor.vbs [dashboardPort] [cdpPort]
Option Explicit

Dim fso, sh, dashboardPort, cdpPort
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

dashboardPort = "4317"
cdpPort = "9222"
If WScript.Arguments.Count >= 1 Then dashboardPort = WScript.Arguments(0)
If WScript.Arguments.Count >= 2 Then cdpPort = WScript.Arguments(1)

If PortListening(dashboardPort) Then WScript.Quit 0

Dim scriptDir, repoRoot
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
repoRoot = fso.GetParentFolderName(fso.GetParentFolderName(scriptDir))

Dim nodeExe
nodeExe = FindNode()
If nodeExe = "" Then
  MsgBox "Node.js not found. Install Node.js 22.5+ or make sure TRAE ships .trae-cn\binaries\node.", vbExclamation, "Trae Use Token"
  WScript.Quit 1
End If

Dim dbPath, cmd
dbPath = sh.ExpandEnvironmentStrings("%APPDATA%") & "\Trae CN\User\globalStorage\firerl.trae-use-token\usage.db"
cmd = """" & nodeExe & """ """ & repoRoot & "\src\cli.mjs"" --open=false --cdp-port=" & cdpPort & " --dashboard-port=" & dashboardPort & " --db """ & dbPath & """"
sh.Run cmd, 0, False

Function PortListening(port)
  Dim exec, line
  PortListening = False
  Set exec = sh.Exec("netstat -ano -p tcp")
  Do While Not exec.StdOut.AtEndOfStream
    line = exec.StdOut.ReadLine()
    If InStr(line, ":" & port) > 0 And InStr(line, "LISTENING") > 0 Then
      PortListening = True
      Exit Function
    End If
  Loop
End Function

Function FindNode()
  Dim exec, line, candidate
  FindNode = ""

  On Error Resume Next
  Set exec = sh.Exec("where node.exe")
  Do While Not exec.StdOut.AtEndOfStream
    line = Trim(exec.StdOut.ReadLine())
    If line <> "" And fso.FileExists(line) Then
      FindNode = line
      Exit Function
    End If
  Loop
  On Error GoTo 0

  Dim baseDir, folder, found, newestTime
  baseDir = sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\.trae-cn\binaries\node\versions"
  found = False
  newestTime = #1/1/1970#
  If fso.FolderExists(baseDir) Then
    For Each folder In fso.GetFolder(baseDir).SubFolders
      candidate = folder.Path & "\node.exe"
      If fso.FileExists(candidate) Then
        If Not found Or folder.DateLastModified > newestTime Then
          FindNode = candidate
          newestTime = folder.DateLastModified
          found = True
        End If
      End If
    Next
  End If
End Function
