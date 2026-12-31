# yanzubox offline OCR worker (Windows built-in WinRT OCR, zero external dependencies)
# Protocol: stdin receives one image absolute path per line (or QUIT).
# Stdout emits one compact JSON object per line: {"ready":true,...} or {"ok":true,"text":"..."}
# Non-ASCII chars are \uXXXX escaped so stdout stays pure ASCII (safe on PS 5.1).

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType=WindowsRuntime]

$m = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1
} | Select-Object -First 1

function Await-WinRT($asyncOp, $resultType) {
  $gm = $script:m.MakeGenericMethod($resultType)
  $task = $gm.Invoke($null, @($asyncOp))
  $task.Wait(20000) | Out-Null
  return $task.Result
}

function ConvertTo-JsonStringLiteral([string]$text) {
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  foreach ($ch in $text.ToCharArray()) {
    $code = [int][char]$ch
    if ($code -eq 34) { [void]$sb.Append('\"') }
    elseif ($code -eq 92) { [void]$sb.Append('\\') }
    elseif ($code -ge 32 -and $code -le 126) { [void]$sb.Append($ch) }
    else { [void]$sb.Append('\u' + $code.ToString('x4')) }
  }
  [void]$sb.Append('"')
  return $sb.ToString()
}

$engine = $null
$langUsed = 'profile'
try {
  $zh = New-Object Windows.Globalization.Language('zh-Hans-CN')
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($zh)
  if ($null -ne $engine) { $langUsed = 'zh-Hans-CN' }
} catch {}
if ($null -eq $engine) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
if ($null -eq $engine) {
  [Console]::Out.WriteLine('{"ready":false,"error":"no-ocr-engine"}')
  [Console]::Out.Flush()
  exit 2
}

[Console]::Out.WriteLine('{"ready":true,"lang":"' + $langUsed + '"}')
[Console]::Out.Flush()

while ($true) {
  $path = [Console]::In.ReadLine()
  if ($null -eq $path) { break }
  $path = $path.Trim()
  if ($path -eq 'QUIT' -or $path -eq '') { break }

  $stream = $null
  try {
    $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
    $stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($line in $result.Lines) { $parts.Add($line.Text) }
    $joined = ($parts -join ' ')
    [Console]::Out.WriteLine('{"ok":true,"text":' + (ConvertTo-JsonStringLiteral $joined) + '}')
    [Console]::Out.Flush()
  } catch {
    $msg = $_.Exception.ToString()
    [Console]::Out.WriteLine('{"ok":false,"text":"","error":' + (ConvertTo-JsonStringLiteral $msg) + '}')
    [Console]::Out.Flush()
  } finally {
    if ($null -ne $stream) { $stream.Dispose() }
  }
}
