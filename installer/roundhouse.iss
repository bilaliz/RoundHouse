; RoundHouse for Windows: a per-user install (no administrator rights) with its own Node.js, a launcher program and the
; prebuilt process helper. Made by scripts/build-installer.js, which fills the staging folder and passes its path.
; Without a window:  RoundHouse-<version>-windows-x64-setup.exe /VERYSILENT /SUPPRESSMSGBOXES
;   without the desktop icon: add /MERGETASKS="!desktopicon"
; Unsigned for now, so Windows SmartScreen warns. SignCommand is the hook for a certificate (docs in build-installer.js).
#ifndef Stage
  #error Build with scripts/build-installer.js
#endif
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6C1E4F7A-3B52-4C1D-9E8B-5A7D2F0C9B41}
AppName=RoundHouse
AppVersion={#AppVersion}
AppVerName=RoundHouse {#AppVersion}
AppPublisher=The RoundHouse authors
AppPublisherURL=https://github.com/bilaliz/RoundHouse
DefaultDirName={localappdata}\Programs\RoundHouse
DefaultGroupName=RoundHouse
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=
OutputDir={#Out}
OutputBaseFilename=RoundHouse-{#AppVersion}-windows-x64-setup
SetupIconFile={#Stage}\public\icon.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
UninstallDisplayIcon={app}\RoundHouse.exe
UninstallDisplayName=RoundHouse
LicenseFile={#Stage}\LICENSE
SetupLogging=yes
CloseApplications=no
#ifdef SignCommand
SignTool=roundhouse
SignedUninstaller=yes
#endif

[Messages]
FinishedLabel=RoundHouse is installed. Open it with its icon at any time.%n%nIts settings and history are kept in your own data folder, also when you update or remove it.

[InstallDelete]
; files a newer version no longer has must not stay behind (a removed engine plug-in would still be listed)
Type: filesandordirs; Name: "{app}\engines"
Type: filesandordirs; Name: "{app}\lib"
Type: filesandordirs; Name: "{app}\public"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion createallsubdirs

[Tasks]
; Ticked unless the person refused or threw away the icon before; then a second one, not ticked, offers it again.
Name: "desktopicon"; Description: "Create a desktop icon"; Check: not IconUnwanted
Name: "desktopiconagain"; Description: "Create a desktop icon (you removed it before)"; Flags: unchecked; Check: IconUnwanted

[Icons]
Name: "{userprograms}\RoundHouse"; Filename: "{app}\RoundHouse.exe"; WorkingDir: "{app}"; Comment: "Start any local model on any engine"
Name: "{userdesktop}\RoundHouse"; Filename: "{app}\RoundHouse.exe"; WorkingDir: "{app}"; Comment: "Start any local model on any engine"; Tasks: desktopicon desktopiconagain

[Run]
; written down, so RoundHouse itself does not ask again
Filename: "{app}\node\node.exe"; Parameters: """{app}\lib\installed.js"" settle made"; WorkingDir: "{app}"; Flags: runhidden; StatusMsg: "Finishing..."; Tasks: desktopicon desktopiconagain
Filename: "{app}\node\node.exe"; Parameters: """{app}\lib\installed.js"" settle refused"; WorkingDir: "{app}"; Flags: runhidden; StatusMsg: "Finishing..."; Tasks: not (desktopicon or desktopiconagain)
Filename: "{app}\RoundHouse.exe"; Description: "Open RoundHouse"; Flags: nowait postinstall skipifsilent

[UninstallRun]
; RoundHouse is closed the way Quit does it, with the models it started, and its icon and start with Windows go. It waits for a slow computer (lib/installed.js).
Filename: "{app}\node\node.exe"; Parameters: """{app}\lib\installed.js"" clean"; WorkingDir: "{app}"; Flags: runhidden; RunOnceId: "CleanRoundHouse"

[Code]
var IconAsked, IconNo: Boolean;

// Did the person refuse the icon, remove it in Settings, or throw it away? RoundHouse keeps that in desktop-icon.json.
function IconUnwanted: Boolean;
var Text: AnsiString; Note: String;
begin
  if not IconAsked then begin
    IconAsked := True;
    if LoadStringFromFile(ExpandConstant('{localappdata}\RoundHouse\desktop-icon.json'), Text) then begin
      Note := String(Text);
      IconNo := (Pos('"refused"', Note) > 0) or (Pos('"removed"', Note) > 0)
        or ((Pos('"made"', Note) > 0) and not FileExists(ExpandConstant('{userdesktop}\RoundHouse.lnk')));
    end;
  end;
  Result := IconNo;
end;

// Ends what runs from this folder's own Node.js. The folder is the command's working folder, so no
// letter in it can be read as part of the command.
procedure EndLeftovers;
var Code: Integer;
begin
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -Command "$p = Join-Path (Get-Location).ProviderPath ''node\node.exe''; Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $p } | Stop-Process -Force"',
    ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code);
end;

// an older copy that is running would keep its files locked
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Code: Integer;
begin
  Result := '';
  if not FileExists(ExpandConstant('{app}\node\node.exe')) then exit;
  if FileExists(ExpandConstant('{app}\lib\installed.js')) then
    Exec(ExpandConstant('{app}\node\node.exe'), ExpandConstant('"{app}\lib\installed.js" stop'), ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code);
  EndLeftovers;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
    SuppressibleMsgBox('RoundHouse is removed. Your settings, sign-ins and run history are still in ' + ExpandConstant('{localappdata}') + '\RoundHouse, and your model files were not touched. Delete that folder too if you want them gone.', mbInformation, MB_OK, IDOK);
end;
