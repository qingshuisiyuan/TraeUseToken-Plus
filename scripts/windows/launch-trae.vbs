' Launch TRAE CN with the CDP debugging port and make sure the monitor is running.
' Usage: wscript launch-trae.vbs [dashboardPort] [cdpPort]
' Optional env: TRAE_CN_EXE = full path to Trae CN.exe
Option Explicit

Dim fso, sh, dashboardPort, cdpPort, scriptDir, traeExe
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

dashboardPort = "4317"
cdpPort = "9222"
If WScript.Arguments.Count >= 1 Then dashboardPort = WScript.Arguments(0)
If WScript.Arguments.Count >= 2 Then cdpPort = WScript.Arguments(1)

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Run "wscript.exe """ & scriptDir & "\start-monitor.vbs"" " & dashboardPort & " " & cdpPort, 0, False

traeExe = FindTrae()
If traeExe = "" Then
  MsgBox "TRAE CN not found. Set TRAE_CN_EXE to the full path of Trae CN.exe.", vbExclamation, "Trae Use Token"
  WScript.Quit 1
End If

sh.Run """" & traeExe & """ --remote-debugging-port=" & cdpPort, 1, False

Function FindTrae()
  Dim candidates, i, p
  FindTrae = ""

  p = sh.ExpandEnvironmentStrings("%TRAE_CN_EXE%")
  If p <> "%TRAE_CN_EXE%" And fso.FileExists(p) Then
    FindTrae = p
    Exit Function
  End If

  candidates = Array( _
    sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\Trae CN\Trae CN.exe", _
    sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Trae CN\Trae CN.exe", _
    sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Trae CN\Trae CN.exe")
  For i = 0 To UBound(candidates)
    If fso.FileExists(candidates(i)) Then
      FindTrae = candidates(i)
      Exit Function
    End If
  Next
End Function
