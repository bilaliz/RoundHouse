# Opens RoundHouse: starts the server if it is not running, then shows the window.
# It ends with 0 when RoundHouse is open, and with 3 when it could not be and the reason was shown in a window.
# RoundHouse.exe (installer\launcher.cs) says so itself when this ends in any other way.
param([int]$Port = 0, [string]$Data = '')
$root = $PSScriptRoot
if ($Port) { $env:ROUNDHOUSE_PORT = "$Port" }
if ($Data) { $env:ROUNDHOUSE_DATA = $Data }
$port = if ($env:ROUNDHOUSE_PORT) { $env:ROUNDHOUSE_PORT } else { '7777' }
$url  = "http://127.0.0.1:$port/"
# the same rule as lib/platform.js: a chosen folder, else data\ beside the app for a portable copy, else %LOCALAPPDATA%\RoundHouse
$data = if ($env:ROUNDHOUSE_DATA) { $env:ROUNDHOUSE_DATA } elseif (Test-Path (Join-Path $root 'portable')) { Join-Path $root 'data' } else { Join-Path $env:LOCALAPPDATA 'RoundHouse' }

function Test-Up {
  try { [void](Invoke-WebRequest "$($url)api/ping" -UseBasicParsing -TimeoutSec 2); $true }
  catch { $null -ne $_.Exception.Response }   # any answer at all (an older RoundHouse has no /api/ping) means it is running
}
# another program can sit on the same port: only RoundHouse gives its name there (an old one in its page's title)
function Test-Ours {
  try { if ((Invoke-RestMethod "${url}api/ping" -TimeoutSec 5).app -in 'roundhouse', 'switchboard') { return $true } } catch { }
  try { (Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 5).Content -match '<title>(RoundHouse|Switchboard)' } catch { $false }
}
function Show-Problem([string]$text) {
  if ($env:ROUNDHOUSE_NO_DIALOG) { [Console]::Error.WriteLine($text); return }
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show($text, 'RoundHouse', 'OK', 'Warning')
}

if (Test-Up) {
  if (-not (Test-Ours)) { Show-Problem "Another program is using port $port, which RoundHouse needs. Close that program, then open RoundHouse again."; exit 3 }
} else {
  # the Node.js that the installer put next to RoundHouse, else the one on PATH (a copy from git)
  $bundled = Join-Path $root 'node\node.exe'
  $node = if (Test-Path $bundled) { $bundled } else { (Get-Command node -ErrorAction SilentlyContinue).Source }
  if (-not $node) { Show-Problem 'RoundHouse needs Node.js, and it was not found. Install it from nodejs.org, then open RoundHouse again.'; exit 3 }
  if ($node -ne $bundled) {
    $has = "$(& $node -p process.versions.node)"
    if ([int]($has.Split('.')[0] -replace '\D', '0') -lt 24) { Show-Problem "RoundHouse needs Node.js 24 or later, and this computer has $has. Install a newer one from nodejs.org, then open RoundHouse again."; exit 3 }
  }
  New-Item -ItemType Directory -Force $data | Out-Null
  $server = Start-Process $node -PassThru -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput "$data\roundhouse.log" -RedirectStandardError "$data\roundhouse.err.log"
  $deadline = (Get-Date).AddSeconds(60)
  while (-not (Test-Up)) {
    if ($server.HasExited -or (Get-Date) -gt $deadline) {
      if ($server.HasExited -and (Test-Up)) { break }   # it was being started twice at the same moment, and the other one won
      $log = @(Get-Content "$data\roundhouse.err.log" -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_.Trim() })
      $why = @($log -match 'Error: ')[0]; if (-not $why) { $why = $log | Select-Object -Last 1 }
      Show-Problem ("RoundHouse did not start." + $(if ($why) { "`n`n$why" }) + "`n`nMore is in $data\roundhouse.err.log"); exit 3
    }
    Start-Sleep -Milliseconds 300
  }
}

# signed in: a one-time code for this window, asked for with the key only this user can read
$open = $url
# The key is sent only after the program on the port proves it holds the same key: another program that took the port
# while RoundHouse was down gets nothing.
function Test-Proof([string]$key) {
  $nonce = [Convert]::ToBase64String((& { $b = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ,$b })).Replace('+','-').Replace('/','_').TrimEnd('=')
  $got = (Invoke-RestMethod "$($url)api/ping?nonce=$nonce" -TimeoutSec 5 -UseBasicParsing).proof
  $hmac = [Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($key))
  $want = -join ($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("roundhouse-ping:$nonce")) | ForEach-Object { $_.ToString('x2') })
  return ($got -is [string]) -and ($got -eq $want)
}
try {
  $key = (Get-Content (Join-Path $data 'launch.key') -Raw -ErrorAction Stop).Trim()
  if (-not (Test-Proof $key)) { throw 'not RoundHouse' }
  $code = (Invoke-RestMethod "$($url)api/auth/code" -Method Post -ContentType 'application/json' -Body '{}' -Headers @{ 'X-RoundHouse-Key' = $key } -TimeoutSec 5 -UseBasicParsing).code
  if ($code) { $open = "$($url)#code=$code" }
} catch { }   # an older RoundHouse, or no key yet: the window opens and asks

# its own window when Edge or Chrome is here, else a tab in the default browser
$browser = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
             "$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") |
           Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if ($env:ROUNDHOUSE_NO_WINDOW) { exit 0 }                  # for tests: everything but the window
if ($browser) { Start-Process $browser -ArgumentList "--app=$open", '--window-size=1320,900' } else { Start-Process $open }
