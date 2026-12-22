# Starts RoundHouse in the background, without opening its window. What the Startup shortcut runs when
# "Start in the background" is chosen. Does nothing if RoundHouse is already running.
param([int]$Port = 7777, [string]$Data = '')
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$url  = "http://127.0.0.1:$Port/"

function Test-Up {
  try { [void](Invoke-WebRequest "$($url)api/ping" -UseBasicParsing -TimeoutSec 2); $true }
  catch { $null -ne $_.Exception.Response }   # any answer at all (an older RoundHouse has no /api/ping) means it is running
}
if (Test-Up) { exit 0 }

# the Node.js that the installer put next to RoundHouse, else the one on PATH (as in launch.ps1)
$bundled = Join-Path $root 'node\node.exe'
$node = if (Test-Path $bundled) { $bundled } else { (Get-Command node -ErrorAction SilentlyContinue).Source }
if (-not $node) {
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show('RoundHouse needs Node.js, and it was not found. Install it from nodejs.org, then open RoundHouse again.', 'RoundHouse', 'OK', 'Warning')
  exit 1
}
$dataDir = if ($Data) { $Data } else { if ($env:ROUNDHOUSE_DATA) { $env:ROUNDHOUSE_DATA } elseif (Test-Path (Join-Path $root 'portable')) { Join-Path $root 'data' } else { Join-Path $env:LOCALAPPDATA 'RoundHouse' } }
New-Item -ItemType Directory -Force $dataDir | Out-Null
if ($Port -ne 7777) { $env:ROUNDHOUSE_PORT = "$Port" }
if ($Data) { $env:ROUNDHOUSE_DATA = $Data }
Start-Process $node -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $dataDir 'roundhouse.log') -RedirectStandardError (Join-Path $dataDir 'roundhouse.err.log')
