#ifndef AssetPayload
  #error Supply the verified BabelDOC asset directory.
#endif

[Setup]
AppId=Paperpilot.BabelDOC.OfflineAssets
AppName=Paperpilot 全文翻译离线资源
AppVersion=0.7.1
AppPublisher=Paperpilot
CreateAppDir=no
Uninstallable=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
MinVersion=10.0
DisableProgramGroupPage=yes
DisableWelcomePage=no
WizardStyle=modern dynamic
SetupIconFile=..\desktop\paperpilot.ico
OutputBaseFilename=Paperpilot-PDF-Assets-Offline-Windows-x64
SetupLogging=yes
Compression=lzma2/fast
SolidCompression=yes

[Languages]
Name: "zh"; MessagesFile: "{#ChineseMessages}"

[Messages]
WelcomeLabel2=此补丁会安装全文翻译所用的版面模型、字体和字符映射。安装期间无需联网。请先退出 Paperpilot，再点击下一步。
FinishedLabel=离线资源已安装。重新打开 Paperpilot 即可重试全文翻译。

[Files]
Source: "{#AssetPayload}\*"; DestDir: "{%USERPROFILE}\.cache\babeldoc"; Flags: ignoreversion recursesubdirs
Source: "{#AssetNotices}\*"; DestDir: "{%USERPROFILE}\.cache\babeldoc\paperpilot-notices"; Flags: ignoreversion
