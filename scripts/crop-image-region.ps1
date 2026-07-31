param(
  [Parameter(Mandatory = $true)]
  [string]$InputPath,

  [Parameter(Mandatory = $true)]
  [string]$OutputPath,

  [Parameter(Mandatory = $true)]
  [int]$X,

  [Parameter(Mandatory = $true)]
  [int]$Y,

  [Parameter(Mandatory = $true)]
  [int]$Width,

  [Parameter(Mandatory = $true)]
  [int]$Height
)

Add-Type -AssemblyName System.Drawing

if (-not (Test-Path -LiteralPath $InputPath)) {
  throw "Input image not found: $InputPath"
}

$outputDirectory = Split-Path -Parent $OutputPath
if ($outputDirectory -and -not (Test-Path -LiteralPath $outputDirectory)) {
  New-Item -ItemType Directory -Path $outputDirectory | Out-Null
}

$sourceImage = [System.Drawing.Image]::FromFile($InputPath)
try {
  if ($X -lt 0 -or $Y -lt 0 -or $Width -le 0 -or $Height -le 0) {
    throw "Invalid crop rectangle: x=$X y=$Y width=$Width height=$Height"
  }
  if (($X + $Width) -gt $sourceImage.Width -or ($Y + $Height) -gt $sourceImage.Height) {
    throw "Crop rectangle exceeds image bounds: image=$($sourceImage.Width)x$($sourceImage.Height), crop=$X,$Y,$Width,$Height"
  }

  $cropRectangle = [System.Drawing.Rectangle]::new($X, $Y, $Width, $Height)
  $outputImage = [System.Drawing.Bitmap]::new($Width, $Height)
  try {
    $graphics = [System.Drawing.Graphics]::FromImage($outputImage)
    try {
      $graphics.DrawImage($sourceImage, [System.Drawing.Rectangle]::new(0, 0, $Width, $Height), $cropRectangle, [System.Drawing.GraphicsUnit]::Pixel)
    } finally {
      $graphics.Dispose()
    }
    $outputImage.Save($OutputPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $outputImage.Dispose()
  }
} finally {
  $sourceImage.Dispose()
}

Write-Output $OutputPath
