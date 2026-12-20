# Switchboard's icon in the notification area (next to the clock). Started by the autostart feature when the icon is
# turned on; it talks to Switchboard's own address and closes by itself when Switchboard is no longer running.
param([int]$Port = 7777, [int]$ServerPid = 0, [string]$Icon = '', [string]$Data = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$base = "http://127.0.0.1:$Port"
$script:instances = @()
$script:misses = 0

# signed in with the key only this computer's user can read (Switchboard writes it to its data folder)
if (-not $Data) { $appRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path; $Data = if ($env:SWITCHBOARD_DATA) { $env:SWITCHBOARD_DATA } elseif (Test-Path (Join-Path $appRoot 'portable')) { Join-Path $appRoot 'data' } else { Join-Path $env:LOCALAPPDATA 'Switchboard' } }
# the key is sent only once the program on the port has proved it holds the same key (checked again every minute), so
# another program that took the port while Switchboard was down gets nothing
$script:provenAt = [datetime]::MinValue
function Get-Auth {
  try {
    $key = (Get-Content (Join-Path $Data 'launch.key') -Raw -ErrorAction Stop).Trim()
    if (((Get-Date) - $script:provenAt).TotalSeconds -gt 60) {
      $nonce = [Convert]::ToBase64String((& { $b = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ,$b })).Replace('+','-').Replace('/','_').TrimEnd('=')
      $got = (Invoke-RestMethod -Uri "$base/api/ping?nonce=$nonce" -TimeoutSec 3 -UseBasicParsing).proof
      $hmac = [Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($key))
      $want = -join ($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("switchboard-ping:$nonce")) | ForEach-Object { $_.ToString('x2') })
      if (-not (($got -is [string]) -and ($got -eq $want))) { return @{} }
      $script:provenAt = Get-Date
    }
    @{ 'X-Switchboard-Key' = $key }
  } catch { $script:provenAt = [datetime]::MinValue; @{} }
}
function Get-Api([string]$path) { Invoke-RestMethod -Uri "$base/api/$path" -Method Get -Headers (Get-Auth) -TimeoutSec 3 -UseBasicParsing }
function Post-Api([string]$path) { Invoke-RestMethod -Uri "$base/api/$path" -Method Post -Headers (Get-Auth) -ContentType 'application/json' -Body '{}' -TimeoutSec 30 -UseBasicParsing }
function Get-Live { @($script:instances | Where-Object { $_.status -eq 'ready' -or $_.status -eq 'starting' }) }

$notify = New-Object System.Windows.Forms.NotifyIcon
if ($Icon -and (Test-Path $Icon)) { $notify.Icon = New-Object System.Drawing.Icon $Icon } else { $notify.Icon = [System.Drawing.SystemIcons]::Application }
$notify.Text = 'Switchboard'

function Close-Tray {
  $timer.Stop()
  $notify.Visible = $false
  $notify.Dispose()
  [System.Windows.Forms.Application]::Exit()
}
function Show-Problem([string]$text) { $notify.ShowBalloonTip(5000, 'Switchboard', $text, [System.Windows.Forms.ToolTipIcon]::Warning) }

function Open-Window {
  $url = "$base/"
  try { $code = (Post-Api 'auth/code').code; if ($code) { $url = "$base/#code=$code" } } catch { }   # a one-time sign-in for this window
  $browser = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
               "$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") |
             Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  if ($browser) { Start-Process $browser -ArgumentList "--app=$url", '--window-size=1320,900' } else { Start-Process $url }
}

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('Open Switchboard')
$open.Font = New-Object System.Drawing.Font ($open.Font, [System.Drawing.FontStyle]::Bold)
$open.add_Click({ Open-Window })
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$running = New-Object System.Windows.Forms.ToolStripMenuItem 'Running models'
[void]$menu.Items.Add($running)
$stopAll = $menu.Items.Add('Stop all models')
$stopAll.add_Click({
  $live = Get-Live
  if (-not $live.Count) { return }
  $text = if ($live.Count -eq 1) { "Stop $($live[0].modelName)?" } else { "Stop all $($live.Count) running models?" }
  if ([System.Windows.Forms.MessageBox]::Show($text, 'Switchboard', 'OKCancel', 'Question') -ne 'OK') { return }
  foreach ($i in $live) { try { [void](Post-Api "instances/$($i.id)/stop") } catch { Show-Problem "$($i.modelName) could not be stopped: $($_.Exception.Message)" } }
  Update-Status
})
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$quit = $menu.Items.Add('Quit Switchboard')
$quit.add_Click({
  $live = Get-Live
  $text = if ($live.Count) { "Quit Switchboard? $($live.Count) running model$(if ($live.Count -gt 1) { 's' }) will be stopped." } else { 'Quit Switchboard?' }
  if ([System.Windows.Forms.MessageBox]::Show($text, 'Switchboard', 'OKCancel', 'Question') -ne 'OK') { return }
  try { [void](Post-Api 'quit') } catch { }
  Close-Tray
})

# the running models, rebuilt each time the menu opens
function Build-Running {
  $running.DropDownItems.Clear()
  $live = Get-Live
  if (-not $live.Count) {
    $none = $running.DropDownItems.Add('Nothing is running'); $none.Enabled = $false
  } else {
    foreach ($i in $live) {
      $state = if ($i.status -eq 'ready') { 'Ready' } else { 'Loading' }
      $item = New-Object System.Windows.Forms.ToolStripMenuItem "$($i.modelName)  ($($i.engineName), $state)"
      $stop = $item.DropDownItems.Add("Stop $($i.modelName)")
      $stop.Tag = $i.id
      $stop.add_Click({ param($s, $e)
        try { [void](Post-Api "instances/$($s.Tag)/stop") } catch { Show-Problem "It could not be stopped: $($_.Exception.Message)" }
        Update-Status })
      [void]$running.DropDownItems.Add($item)
    }
  }
  $stopAll.Enabled = [bool]$live.Count
}
$menu.add_Opening({ Update-Status; Build-Running })
$notify.ContextMenuStrip = $menu
$notify.add_MouseDoubleClick({ Open-Window })

function Update-Status {
  try {
    $st = Get-Api 'status'
    $script:instances = @($st.instances)
    $script:misses = 0
    $n = (Get-Live).Count
    $tip = if ($n -eq 0) { 'Switchboard: nothing running' } elseif ($n -eq 1) { 'Switchboard: 1 model running' } else { "Switchboard: $n models running" }
    $notify.Text = $tip
  } catch { $script:misses++ }
}

# closes when Switchboard is gone: its process has ended, or it stopped answering
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.add_Tick({
  if ($ServerPid -gt 0 -and -not (Get-Process -Id $ServerPid -ErrorAction SilentlyContinue)) { Close-Tray; return }
  Update-Status
  if ($script:misses -ge 3) { Close-Tray }
})

Update-Status
$notify.Visible = $true
$timer.Start()
[System.Windows.Forms.Application]::Run()
