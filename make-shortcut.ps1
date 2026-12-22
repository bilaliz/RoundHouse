# Puts a "RoundHouse" shortcut on the desktop. Run it again any time to make it again; Settings in RoundHouse does the same.
# RoundHouse runs this too (lib\desktopicon.js), and then says in RH_... variables where the shortcut goes and what it opens.
# The shell's own link object is used, because WScript.Shell cannot save paths with letters outside this computer's code page.
param([string]$Folder = '')
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
if (-not $Folder) { $Folder = [Environment]::GetFolderPath('DesktopDirectory') }   # also when OneDrive has moved it
$link = if ($env:RH_LINK) { $env:RH_LINK } else { Join-Path $Folder 'RoundHouse.lnk' }
$exe  = Join-Path $root 'RoundHouse.exe'
if ($env:RH_TARGET) { $target = $env:RH_TARGET; $arguments = "$env:RH_ARGS"; $cwd = $env:RH_CWD; $icon = $env:RH_ICON }
else {
  $cwd = $root; $icon = Join-Path $root 'public\icon.ico'
  if (Test-Path -LiteralPath $exe) { $target = $exe; $arguments = '' }
  else { $target = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'; $arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$root\launch.ps1`"" }
}
$dir = Split-Path -Parent $link
try {
  [IO.File]::WriteAllBytes($link, [byte[]]@())   # the shell opens a link that is there, even an empty one
  $item = (New-Object -ComObject Shell.Application).NameSpace($dir).ParseName((Split-Path -Leaf $link))
  $l = $item.GetLink
  $l.Path = $target; $l.Arguments = $arguments; $l.WorkingDirectory = $cwd; $l.Description = 'Start any local model on any engine'
  $l.ShowCommand = $(if ((Split-Path -Leaf $target) -eq 'RoundHouse.exe') { 1 } else { 7 })   # 7: minimised, so a script's console does not flash up
  $l.SetIconLocation($icon, 0)
  $l.Save($link)
} catch {
  if ((Test-Path -LiteralPath $link) -and (Get-Item -LiteralPath $link).Length -eq 0) { Remove-Item -LiteralPath $link -Force }
  [Console]::Error.WriteLine("The shortcut could not be made: $($_.Exception.Message)"); exit 1
}
Write-Output "Shortcut created: $link"
