# Opens Switchboard: starts the server if it is not running, then shows the window.
$root = $PSScriptRoot
$port = if ($env:SWITCHBOARD_PORT) { $env:SWITCHBOARD_PORT } else { '7777' }
$url  = "http://127.0.0.1:$port/"
# the same rule as lib/platform.js: a chosen folder, else data\ beside the app for a portable copy, else %LOCALAPPDATA%\Switchboard
$data = if ($env:SWITCHBOARD_DATA) { $env:SWITCHBOARD_DATA } elseif (Test-Path (Join-Path $root 'portable')) { Join-Path $root 'data' } else { Join-Path $env:LOCALAPPDATA 'Switchboard' }

function Test-Up {
  try { [void](Invoke-WebRequest "$($url)api/ping" -UseBasicParsing -TimeoutSec 2); $true }
  catch { $null -ne $_.Exception.Response }   # any answer at all (an older Switchboard has no /api/ping) means it is running
}
function Show-Problem([string]$text) {
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show($text, 'Switchboard', 'OK', 'Warning')
}

if (-not (Test-Up)) {
  # the Node.js that the installer put next to Switchboard, else the one on PATH (a copy from git)
  $bundled = Join-Path $root 'node\node.exe'
  $node = if (Test-Path $bundled) { $bundled } else { (Get-Command node -ErrorAction SilentlyContinue).Source }
  if (-not $node) { Show-Problem 'Switchboard needs Node.js, and it was not found. Install it from nodejs.org, then open Switchboard again.'; exit 1 }
  New-Item -ItemType Directory -Force $data | Out-Null
  Start-Process $node -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput "$data\switchboard.log" -RedirectStandardError "$data\switchboard.err.log"
  $deadline = (Get-Date).AddSeconds(20)
  while (-not (Test-Up)) {
    if ((Get-Date) -gt $deadline) { Show-Problem "Switchboard did not start. The reason is in:`n$data\switchboard.err.log"; exit 1 }
    Start-Sleep -Milliseconds 300
  }
}

# signed in: a one-time code for this window, asked for with the key only this user can read
$open = $url
# The key is sent only after the program on the port proves it holds the same key: another program that took the port
# while Switchboard was down gets nothing.
function Test-Proof([string]$key) {
  $nonce = [Convert]::ToBase64String((& { $b = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ,$b })).Replace('+','-').Replace('/','_').TrimEnd('=')
  $got = (Invoke-RestMethod "$($url)api/ping?nonce=$nonce" -TimeoutSec 5 -UseBasicParsing).proof
  $hmac = [Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($key))
  $want = -join ($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("switchboard-ping:$nonce")) | ForEach-Object { $_.ToString('x2') })
  return ($got -is [string]) -and ($got -eq $want)
}
try {
  $key = (Get-Content (Join-Path $data 'launch.key') -Raw -ErrorAction Stop).Trim()
  if (-not (Test-Proof $key)) { throw 'not Switchboard' }
  $code = (Invoke-RestMethod "$($url)api/auth/code" -Method Post -ContentType 'application/json' -Body '{}' -Headers @{ 'X-Switchboard-Key' = $key } -TimeoutSec 5 -UseBasicParsing).code
  if ($code) { $open = "$($url)#code=$code" }
} catch { }   # an older Switchboard, or no key yet: the window opens and asks

# its own window when Edge or Chrome is here, else a tab in the default browser
$browser = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
             "$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") |
           Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if ($browser) { Start-Process $browser -ArgumentList "--app=$open", '--window-size=1320,900' } else { Start-Process $open }
