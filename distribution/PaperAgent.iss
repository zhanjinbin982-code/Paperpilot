#define AppName "Paperpilot"
#ifndef AppVersion
  #error Build with the release version from desktop/release.json
#endif
#define PythonWindow "{app}\runtime\pythonw.exe"

[Setup]
AppId={{8CCA6E06-6002-445B-A919-4C52A647CBE0}
AppName={#AppName}
AppVersion={#AppVersion}
VersionInfoVersion={#AppVersion}
AppPublisher={#AppName}
DefaultDirName={localappdata}\Programs\PaperAgent
DefaultGroupName={#AppName}
UsePreviousGroup=no
DisableProgramGroupPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern dynamic
SetupIconFile={#Payload}\desktop\paperpilot.ico
UninstallDisplayIcon={app}\desktop\paperpilot.ico
#ifdef UpdateOnly
OutputBaseFilename=Paperpilot-Update-Windows-x64
#else
OutputBaseFilename=Paperpilot-Setup-Windows-x64
#endif
Compression=lzma2/fast
SolidCompression=yes
SetupLogging=yes
SetupMutex=Local\PaperAgentSetup
RestartApplications=no

[Languages]
Name: "zh"; MessagesFile: "{#ChineseMessages}"

[Messages]
#ifdef UpdateOnly
WelcomeLabel2=更新向导将把现有 Paperpilot 升级到 {#AppVersion}。会沿用已经安装的翻译依赖、模型配置和阅读数据。
#else
WelcomeLabel2=安装向导将为当前 Windows 账户安装 Paperpilot 论文工作台。翻译依赖已随安装包提供。安装完成后，可以从桌面或开始菜单打开。
#endif

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"

[InstallDelete]
Type: files; Name: "{app}\Create Shortcut.vbs"; Check: IsPreviousInstall
Type: files; Name: "{app}\Launch PaperAgent.vbs"; Check: IsPreviousInstall

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Excludes: "glossary.csv,prompt.txt"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#Payload}\glossary.csv"; DestDir: "{app}"; Flags: onlyifdoesntexist uninsneveruninstall
Source: "{#Payload}\prompt.txt"; DestDir: "{app}"; Flags: onlyifdoesntexist uninsneveruninstall
#ifndef UpdateOnly
#ifdef OfflineAssets
Source: "{#OfflineAssets}\babeldoc\*"; DestDir: "{%USERPROFILE}\.cache\babeldoc"; Flags: ignoreversion recursesubdirs uninsneveruninstall
Source: "{#OfflineAssets}\eng.traineddata"; DestDir: "{%LOCALAPPDATA}\PaperAgent\tessdata"; Flags: ignoreversion uninsneveruninstall
#endif
Source: "{#WebViewBootstrapper}"; DestName: "MicrosoftEdgeWebview2Setup.exe"; Flags: dontcopy nocompression
#endif

[Icons]
Name: "{group}\{#AppName}"; Filename: "{#PythonWindow}"; Parameters: "-E -B ""{app}\agent.py"""; WorkingDir: "{app}"; IconFilename: "{app}\desktop\paperpilot.ico"; AppUserModelID: "PaperAgent.Desktop"
Name: "{userdesktop}\{#AppName}"; Filename: "{#PythonWindow}"; Parameters: "-E -B ""{app}\agent.py"""; WorkingDir: "{app}"; IconFilename: "{app}\desktop\paperpilot.ico"; AppUserModelID: "PaperAgent.Desktop"; Tasks: desktopicon

[Run]
Filename: "{#PythonWindow}"; Parameters: "-E -B ""{app}\agent.py"""; WorkingDir: "{app}"; Description: "打开 Paperpilot"; Flags: postinstall nowait skipifsilent

#ifdef UpdateOnly
Filename: "{#PythonWindow}"; Parameters: "-E -B ""{app}\agent.py"""; WorkingDir: "{app}"; Flags: nowait; Check: RestartRequested
#endif

[UninstallDelete]
Type: filesandordirs; Name: "{app}\.venv"

[Code]
const
  WebViewClient = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

var
  ProgressLabel: TNewStaticText;
  LastPercent: Integer;

function RestartRequested: Boolean;
begin
  Result := WizardSilent and (ExpandConstant('{param:RESTARTAPP|0}') = '1');
end;

procedure InitializeWizard;
begin
  LastPercent := -1;
  ProgressLabel := TNewStaticText.Create(WizardForm);
  ProgressLabel.Parent := WizardForm.ProgressGauge.Parent;
  ProgressLabel.Left := WizardForm.ProgressGauge.Left;
  ProgressLabel.Top := WizardForm.ProgressGauge.Top + WizardForm.ProgressGauge.Height + ScaleY(8);
end;

procedure CurInstallProgressChanged(CurProgress, MaxProgress: Integer);
var
  Percent: Integer;
begin
  if MaxProgress <= 0 then Exit;
  Percent := Trunc((CurProgress * 100.0) / MaxProgress);
  if Percent = LastPercent then Exit;
  LastPercent := Percent;
  ProgressLabel.Caption := Format('已完成 %d%%', [Percent]);
end;

function HasWebViewVersion(Root: Integer): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(Root, WebViewClient, 'pv', Version) and
    (Version <> '') and (Version <> '0.0.0.0');
end;

function HasWebView: Boolean;
begin
  Result := HasWebViewVersion(HKLM32) or HasWebViewVersion(HKCU);
end;

function IsPreviousInstall: Boolean;
begin
  Result := FileExists(ExpandConstant('{app}\installer.version'));
end;

#ifdef UpdateOnly
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  InstalledDirectory, InstalledVersion, Requirements: String;
  Current, NewVersion: Int64;
begin
  Result := '更新包需要已安装的 Paperpilot。请在原安装目录更新，或使用完整安装包。';
  if not RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{8CCA6E06-6002-445B-A919-4C52A647CBE0}_is1', 'InstallLocation', InstalledDirectory) or
     (CompareText(RemoveBackslashUnlessRoot(InstalledDirectory), ExpandConstant('{app}')) <> 0) or
     not IsPreviousInstall or not FileExists(ExpandConstant('{#PythonWindow}')) or
     not FileExists(ExpandConstant('{app}\runtime\bundled-dependencies.ready')) then Exit;
  if not RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{8CCA6E06-6002-445B-A919-4C52A647CBE0}_is1', 'DisplayVersion', InstalledVersion) or
     not StrToVersion(InstalledVersion, Current) or not StrToVersion('{#AppVersion}', NewVersion) then Exit;
  if ComparePackedVersion(Current, NewVersion) >= 0 then begin
    Result := '已安装此版本或更高版本，无需再次更新。';
    Exit;
  end;
  Result := '现有翻译依赖与新版不匹配。请使用完整安装包覆盖升级。';
  Requirements := ExpandConstant('{app}\requirements.txt');
  if not FileExists(Requirements) then Exit;
  try
    if CompareText(GetSHA256OfFile(Requirements), '{#RequirementsHash}') <> 0 then Exit;
  except
    Exit;
  end;
  Result := '';
end;
#else
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ExitCode: Integer;
  Bootstrapper: String;
  ProgressPage: TOutputProgressWizardPage;
begin
  Result := '';
  if DirExists(ExpandConstant('{app}\.venv')) and
     not FileExists(ExpandConstant('{app}\installer.version')) and
     not FileExists(ExpandConstant('{app}\.venv\paperagent-installer-env')) then
  begin
    Result := '此目录已有其他 Python 环境。请选择独立的 Paperpilot 安装目录。';
    Exit;
  end;
  if HasWebView then
  begin
    Log('Microsoft Edge WebView2 Runtime is already installed.');
    Exit;
  end;
  ProgressPage := CreateOutputProgressPage('正在准备桌面组件', 'Microsoft Edge WebView2 Runtime');
  ProgressPage.SetText('正在提取 Microsoft 安装程序', '第 1 步，共 2 步');
  ProgressPage.SetProgress(0, 2);
  ProgressPage.Show;
  try
    ExtractTemporaryFile('MicrosoftEdgeWebview2Setup.exe');
    ProgressPage.SetText('正在安装 Microsoft WebView2', '第 2 步，共 2 步');
    ProgressPage.SetProgress(1, 2);
    Bootstrapper := ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe');
    ExitCode := -1;
    if not Exec(Bootstrapper, '/silent /install', ExpandConstant('{tmp}'), SW_HIDE,
                ewWaitUntilTerminated, ExitCode) or not HasWebView then
    begin
      Log('WebView2 setup exit code: ' + IntToStr(ExitCode));
      Result := 'Microsoft Edge WebView2 安装未完成。请检查系统安装权限后重试。';
    end
    else ProgressPage.SetProgress(2, 2);
  finally
    ProgressPage.Hide;
  end;
end;
#endif
