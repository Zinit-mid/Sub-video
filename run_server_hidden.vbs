Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = baseDir

candidates = Array( _
    baseDir & "\.venv\Scripts\pythonw.exe", _
    fso.BuildPath(baseDir, "..\.venv\Scripts\pythonw.exe"), _
    fso.BuildPath(baseDir, "..\..\.venv\Scripts\pythonw.exe"), _
    baseDir & "\.venv\Scripts\python.exe", _
    fso.BuildPath(baseDir, "..\.venv\Scripts\python.exe"), _
    fso.BuildPath(baseDir, "..\..\.venv\Scripts\python.exe") _
)

pyExe = "pythonw.exe"
For Each p In candidates
    If fso.FileExists(p) Then
        pyExe = p
        Exit For
    End If
Next

' 0 = an hoan toan cua so, False = khong doi tien trinh ket thuc
shell.Run """" & pyExe & """ -m server.main", 0, False
