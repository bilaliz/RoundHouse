# Puts a "Switchboard" shortcut on the desktop (and draws its icon). Run again any time to recreate it.
Add-Type -AssemblyName System.Drawing
$root = $PSScriptRoot
$ico  = Join-Path $root 'public\icon.ico'

# --- draw the icon: the same mark as public\icon.svg ---
$size = 256
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$s = $size / 64.0
$r = 15 * $s; $d = 2 * $r
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$path.AddArc(0, 0, $d, $d, 180, 90); $path.AddArc($size - $d, 0, $d, $d, 270, 90)
$path.AddArc($size - $d, $size - $d, $d, $d, 0, 90); $path.AddArc(0, $size - $d, $d, $d, 90, 90); $path.CloseFigure()
$grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush (
  (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point $size, $size),
  [System.Drawing.Color]::FromArgb(58, 141, 255), [System.Drawing.Color]::FromArgb(94, 92, 230))
$g.FillPath($grad, $path)
function New-Pen([int]$alpha) {
  $p = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb($alpha, 255, 255, 255)), (4 * $s)
  $p.StartCap = 'Round'; $p.EndCap = 'Round'; $p.LineJoin = 'Round'; $p
}
function Pt([double]$x, [double]$y) { New-Object System.Drawing.PointF ($x * $s), ($y * $s) }
$solid = New-Pen 255; $soft = New-Pen 140
$g.DrawLine($solid, (Pt 17 22), (Pt 27 22)); $g.DrawBezier($solid, (Pt 27 22), (Pt 35 22), (Pt 37 42), (Pt 47 42))
$g.DrawLine($soft, (Pt 17 42), (Pt 27 42));  $g.DrawBezier($soft, (Pt 27 42), (Pt 30 42), (Pt 32 39), (Pt 34 35))
$g.DrawLine($soft, (Pt 40 22), (Pt 47 22))
foreach ($dot in @(@(17, 22, 255), @(47, 42, 255), @(17, 42, 180), @(47, 22, 180))) {
  $b = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb($dot[2], 255, 255, 255))
  $g.FillEllipse($b, ($dot[0] - 4) * $s, ($dot[1] - 4) * $s, 8 * $s, 8 * $s)
}
$g.Dispose()
$png = New-Object System.IO.MemoryStream
$bmp.Save($png, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
$bytes = $png.ToArray()
# an .ico file that holds the one 256-pixel PNG
$out = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
$w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0)
$w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$bytes.Length); $w.Write([uint32]22)
$w.Write($bytes); $w.Flush()
[System.IO.File]::WriteAllBytes($ico, $out.ToArray())

# --- the shortcut ---
$desktop = [Environment]::GetFolderPath('Desktop')
$lnk = Join-Path $desktop 'Switchboard.lnk'
$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($lnk)
$sc.TargetPath = (Get-Command powershell).Source
$sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$root\launch.ps1`""
$sc.WorkingDirectory = $root
$sc.IconLocation = "$ico,0"
$sc.Description = 'Start any local model on any engine'
$sc.WindowStyle = 7
$sc.Save()
Write-Output "Shortcut created: $lnk"

# --- the community benchmarks: asked once here (Switchboard asks on first start when this is skipped) ---
$choice = Join-Path $root 'data\community-choice'
if ([Environment]::UserInteractive -and -not (Test-Path $choice) -and $Host.Name -eq 'ConsoleHost' -and -not [Console]::IsInputRedirected) {
  Write-Output ''
  Write-Output 'Community benchmarks: when a run ends, Switchboard can send its figures (engine, model, settings,'
  Write-Output 'graphics card, how busy the computer was, speed, memory, failures) to the community benchmarks.'
  Write-Output 'Prompts, answers, file names and anything that points at you are never sent. People who share'
  Write-Output 'can see every community figure. You can change this in Settings at any time.'
  $answer = Read-Host 'Share your benchmarks? [y/N]'
  New-Item -ItemType Directory -Force (Join-Path $root 'data') | Out-Null
  if ($answer -match '^[yY]') { Set-Content -Path $choice -Value 'yes' -Encoding ascii; Write-Output 'Thank you. Sharing is on.' }
  else { Set-Content -Path $choice -Value 'no' -Encoding ascii; Write-Output 'Sharing is off.' }
}
