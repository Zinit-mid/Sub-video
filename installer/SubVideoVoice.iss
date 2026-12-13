; Inno Setup 6 Script — Đóng gói SubVideo Voice thành 1 tệp cài đặt Windows (SubVideo-Voice-Setup.exe)
; Tải Inno Setup 6 miễn phí tại: https://jrsoftware.org/isinfo.php
; Không cần quyền Admin (cài vào %LOCALAPPDATA%\SubVideoVoice).

#define MyAppName "SubVideo Voice"
#define MyAppVersion "0.4.9"
#define MyAppPublisher "SubVideo"
#define MyAppURL "https://github.com/Zinit-mid/Sub-video"

[Setup]
AppId={{8D6B2A14-4C93-4F21-9A55-7D2F904E5C01}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
DefaultDirName={localappdata}\SubVideoVoice
DefaultGroupName={#MyAppName}
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=SubVideo-Voice-Setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableDirPage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
ArchitecturesAllowed=x64compatible
SetupLogging=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "finish_voice.py"; DestDir: "{app}\installer"; Flags: ignoreversion
Source: "get_python.ps1"; DestDir: "{app}\installer"; Flags: ignoreversion
Source: "..\server\*.py"; DestDir: "{app}\server"; Flags: ignoreversion
Source: "..\server\.env.example"; DestDir: "{app}\server"; Flags: ignoreversion
Source: "..\run_server_hidden.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\run_server.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\stop_server.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\connect_chrome.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\autostart_windows.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\THIRD_PARTY_LICENSES.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\PRIVACY.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "setup_on_first_run.bat"; DestDir: "{app}\installer"; Flags: ignoreversion

[Icons]
Name: "{group}\Bật SubVideo Voice (ẩn)"; Filename: "wscript.exe"; Parameters: """{app}\run_server_hidden.vbs"""; WorkingDir: "{app}"
Name: "{group}\Dừng SubVideo Voice"; Filename: "{app}\stop_server.bat"; WorkingDir: "{app}"
Name: "{group}\Liên kết lại với Chrome"; Filename: "{app}\connect_chrome.bat"; WorkingDir: "{app}"
Name: "{group}\Gỡ cài đặt SubVideo Voice"; Filename: "{uninstallexe}"

[Code]
procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpReady) and (not WizardSilent) then
    PostMessage(WizardForm.NextButton.Handle, $00F5, 0, 0);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
begin
  if CurStep <> ssPostInstall then Exit;
  WizardForm.StatusLabel.Caption := 'SubVideo Voice - Downloading and checking the voice engine...';
  if not Exec(ExpandConstant('{cmd}'), '/D /C ""' + ExpandConstant('{app}\installer\setup_on_first_run.bat') + '""',
      ExpandConstant('{app}'), SW_SHOW, ewWaitUntilTerminated, Code) then
    RaiseException('Cannot launch SubVideo Voice setup.');
  if Code <> 0 then
    RaiseException('SubVideo Voice setup failed. See ' + ExpandConstant('{app}\setup.log'));
end;

[UninstallRun]
Filename: "{app}\stop_server.bat"; Flags: runhidden skipifdoesntexist
