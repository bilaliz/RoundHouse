# Builds the Windows installer: dist\out\RoundHouse-<version>-windows-x64-setup.exe. Everything is in build-installer.js.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-installer.ps1 [-Node <path to node.exe, else it is downloaded>]
param([string]$Node = '')
$more = if ($Node) { @('--node', $Node) } else { @() }
& node (Join-Path $PSScriptRoot 'build-installer.js') --target windows-x64 @more
exit $LASTEXITCODE
