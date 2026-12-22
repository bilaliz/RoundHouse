# Builds the Windows installer: dist\out\RoundHouse-<version>-setup.exe
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-installer.ps1 [-Node <path to node.exe>]
# It stages the tracked files (git ls-files, without tests and CI; of docs/, the guide and the plug-in spec), copies Node.js from this computer (no download),
# compiles the process helper and the launcher once with the C# compiler that is part of Windows, writes the helper's
# SHA-256 next to it, and runs Inno Setup 6 (ISCC.exe), which must be installed. Nothing here is signed yet.
param([string]$Node = '')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root

$version = (node -e "process.stdout.write(require('./lib/version').VERSION)")
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist 'stage'
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $stage, (Join-Path $stage 'bin'), (Join-Path $stage 'node') | Out-Null

# 1. the app: tracked files only, so nothing from a working copy (data, logs, keys) can slip in
$skip = '^(test/|\.github/|\.githooks/|scripts/|installer/|community/|docs/(?!GUIDE\.md$|ENGINE-SPEC-v2\.md$)|\.git)'
foreach ($f in (git ls-files)) {
  if ($f -match $skip) { continue }
  $to = Join-Path $stage $f
  New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
  Copy-Item -LiteralPath (Join-Path $root $f) -Destination $to
}
node scripts/secret-scan.js --dir $stage
if ($LASTEXITCODE -ne 0) { throw 'The secret scan found something in the staged files.' }

# 2. Node.js from this computer
if (-not $Node) { $Node = (Get-Command node).Source }
$nodeVersion = & $Node -p 'process.versions.node'
if ([int]($nodeVersion.Split('.')[0]) -lt 24) { throw "Node.js 24 or newer is needed; $Node is $nodeVersion." }
Copy-Item $Node (Join-Path $stage 'node\node.exe')
$nodeLicense = Join-Path (Split-Path $Node) 'LICENSE'
if (Test-Path $nodeLicense) { Copy-Item $nodeLicense (Join-Path $stage 'node\LICENSE') }

# 3. the process helper and the launcher, compiled here so the user's computer never compiles anything
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw 'The C# compiler that comes with Windows (.NET Framework 4) is not on this computer.' }
& $csc /nologo /optimize+ /target:exe "/out:$stage\bin\sbproc.exe" lib\win\sbproc.cs
if ($LASTEXITCODE -ne 0) { throw 'The process helper did not compile.' }
& $csc /nologo /optimize+ /target:winexe "/out:$stage\RoundHouse.exe" installer\launcher.cs
if ($LASTEXITCODE -ne 0) { throw 'The launcher did not compile.' }
(Get-FileHash "$stage\bin\sbproc.exe" -Algorithm SHA256).Hash.ToLower() | Set-Content -Encoding ascii "$stage\bin\sbproc.sha256"

# 4. the installer
$iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { Write-Output "Staged in $stage. Inno Setup 6 is not installed, so no installer was made. Install it from https://jrsoftware.org/isinfo.php and run this again."; exit 2 }
& $iscc "/DStage=$stage" "/DAppVersion=$version" installer\roundhouse.iss
if ($LASTEXITCODE -ne 0) { throw 'Inno Setup failed.' }
Get-ChildItem (Join-Path $dist 'out') -Filter '*.exe' | ForEach-Object { "$($_.FullName)  $((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower())" }
