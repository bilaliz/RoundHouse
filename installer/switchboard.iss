; Switchboard for Windows: a per-user install (no administrator rights) with its own Node.js, a launcher program and the
; prebuilt process helper. Made by scripts/build-installer.ps1, which fills the staging folder and passes its path.
; Unsigned for now: Windows SmartScreen warns until code signing is in place.
#ifndef Stage
  #error Build with scripts/build-installer.ps1
#endif
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6C1E4F7A-3B52-4C1D-9E8B-5A7D2F0C9B41}
AppName=Switchboard
AppVersion={#AppVersion}
AppPublisher=The Switchboard authors
DefaultDirName={localappdata}\Programs\Switchboard
DefaultGroupName=Switchboard
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=
OutputDir={#Stage}\..\out
OutputBaseFilename=Switchboard-{#AppVersion}-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\Switchboard.exe
LicenseFile={#Stage}\LICENSE
SetupLogging=yes

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion createallsubdirs

[Icons]
Name: "{userprograms}\Switchboard"; Filename: "{app}\Switchboard.exe"; WorkingDir: "{app}"; Comment: "Start any local model on any engine"
Name: "{userdesktop}\Switchboard"; Filename: "{app}\Switchboard.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Put Switchboard on the desktop"; Flags: unchecked

[Run]
Filename: "{app}\Switchboard.exe"; Description: "Open Switchboard"; Flags: nowait postinstall skipifsilent

[UninstallRun]
; Switchboard itself, if it is running from this folder. Engines it started are its own children and stop with it.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -NonInteractive -Command ""Get-Process node -ErrorAction SilentlyContinue | Where-Object {{ $_.Path -eq '{app}\node\node.exe' } | Stop-Process -Force"""; Flags: runhidden; RunOnceId: "StopSwitchboard"

[UninstallDelete]
; the start-with-Windows shortcut, if the person turned it on; their data folder (%LOCALAPPDATA%\Switchboard) is kept
Type: files; Name: "{userstartup}\Switchboard.lnk"

[Code]
// an older copy that is running would keep its files locked
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Code: Integer;
begin
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    ExpandConstant('-NoProfile -NonInteractive -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object {{ $_.Path -eq ''{app}\node\node.exe'' } | Stop-Process -Force"'),
    '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
    MsgBox('Switchboard is removed. Your settings, sign-ins and run history are still in ' + ExpandConstant('{localappdata}') + '\Switchboard, and your model files were not touched. Delete that folder too if you want them gone.', mbInformation, MB_OK);
end;
