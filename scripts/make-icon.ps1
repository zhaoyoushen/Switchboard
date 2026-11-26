# Draws the app icon and writes build/icon.ico (16-256 px, PNG-compressed entries)
# plus build/icon.png (256 px, for previews).
#
#   pwsh scripts/make-icon.ps1
#
# The motif mirrors the app itself: a dark tile holding four status dots
# in the brand / green / yellow / red colours used by src/backend/trayIcon.ts.
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'build'
New-Item -ItemType Directory -Force $out | Out-Null

$background = [System.Drawing.Color]::FromArgb(255, 0x14, 0x16, 0x1a)
$border     = [System.Drawing.Color]::FromArgb(255, 0x2d, 0x33, 0x3b)
$dots = @(
  [System.Drawing.Color]::FromArgb(255, 0xd9, 0x77, 0x57), # brand
  [System.Drawing.Color]::FromArgb(255, 0x3f, 0xb9, 0x50), # green
  [System.Drawing.Color]::FromArgb(255, 0xe6, 0xaa, 0x28), # yellow
  [System.Drawing.Color]::FromArgb(255, 0xf8, 0x51, 0x49)  # red
)

function New-RoundedRect([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Get-IconPng([int]$px) {
  $bmp = New-Object System.Drawing.Bitmap $px, $px, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  # Tile: full bleed at tiny sizes so the dots stay as large as possible.
  $inset = if ($px -le 24) { 0 } else { $px * 0.04 }
  $size = $px - 2 * $inset
  $tile = New-RoundedRect $inset $inset $size $size ($size * 0.22)
  $g.FillPath((New-Object System.Drawing.SolidBrush $background), $tile)
  if ($px -ge 48) {
    $pen = New-Object System.Drawing.Pen $border, ([single]($px / 128))
    $g.DrawPath($pen, $tile)
  }

  # 2x2 grid of dots.
  $cell = $size / 2
  $pad = $size * 0.13
  $diameter = $cell - $pad * 1.25
  for ($i = 0; $i -lt 4; $i++) {
    $col = $i % 2; $row = [math]::Floor($i / 2)
    $cx = $inset + $pad * 0.75 + $col * ($size - 1.5 * $pad) / 2 + (($size - 1.5 * $pad) / 2 - $diameter) / 2
    $cy = $inset + $pad * 0.75 + $row * ($size - 1.5 * $pad) / 2 + (($size - 1.5 * $pad) / 2 - $diameter) / 2
    $g.FillEllipse((New-Object System.Drawing.SolidBrush $dots[$i]), [single]$cx, [single]$cy, [single]$diameter, [single]$diameter)
  }
  $g.Dispose()

  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  return ,$ms.ToArray()
}

$sizes = 16, 24, 32, 48, 64, 128, 256
$images = foreach ($s in $sizes) { ,(Get-IconPng $s) }

# ICO container: header, one directory entry per image, then the PNG blobs.
$ico = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $ico
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $dim = if ($sizes[$i] -ge 256) { 0 } else { $sizes[$i] }
  $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32)
  $w.Write([uint32]$images[$i].Length); $w.Write([uint32]$offset)
  $offset += $images[$i].Length
}
foreach ($img in $images) { $w.Write($img) }
$w.Flush()

[System.IO.File]::WriteAllBytes((Join-Path $out 'icon.ico'), $ico.ToArray())
[System.IO.File]::WriteAllBytes((Join-Path $out 'icon.png'), $images[-1])
Write-Output "wrote build/icon.ico ($($sizes -join ', ') px) and build/icon.png"
