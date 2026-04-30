# Tiny static file server for local Project Mizuchi testing
# Usage:  powershell -ExecutionPolicy Bypass -File _serve.ps1 [port]
#
# If the requested port is busy/reserved, the script will try the next
# several ports automatically.
param([int]$Port = 8765)

$root = $PSScriptRoot

$mime = @{
  ".html" = "text/html; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".js"   = "application/javascript; charset=utf-8"
  ".svg"  = "image/svg+xml"
  ".png"  = "image/png"
  ".jpg"  = "image/jpeg"
  ".json" = "application/json; charset=utf-8"
  ".md"   = "text/markdown; charset=utf-8"
}

# ---- try to bind, sliding up to the next free port if needed ----------
$listener = $null
$chosenPort = 0
for ($p = $Port; $p -lt ($Port + 10); $p++) {
  $candidate = [System.Net.HttpListener]::new()
  $candidate.Prefixes.Add("http://localhost:$p/")
  try {
    $candidate.Start()
    $listener = $candidate
    $chosenPort = $p
    break
  } catch [System.Net.HttpListenerException] {
    Write-Host "Port $p busy: $($_.Exception.Message)" -ForegroundColor DarkYellow
    try { $candidate.Close() } catch { }
  }
}

if (-not $listener) {
  Write-Host "Could not bind any port in the range $Port..$($Port+9)." -ForegroundColor Red
  Write-Host "Tip: close any other python/node/powershell server you may have running, or pick a different port:" -ForegroundColor Red
  Write-Host "    powershell -ExecutionPolicy Bypass -File _serve.ps1 9000" -ForegroundColor Red
  exit 1
}

$prefix = "http://localhost:$chosenPort/"
Write-Host ""
Write-Host "Project Mizuchi is live"       -ForegroundColor Cyan
Write-Host "  Serving $root"               -ForegroundColor Gray
Write-Host "  Open    $prefix"             -ForegroundColor Green
Write-Host "  Stop    Ctrl-C"              -ForegroundColor Gray
Write-Host ""

try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $req = $ctx.Request
    $res = $ctx.Response

    $rel = $req.Url.AbsolutePath.TrimStart('/')
    if ([string]::IsNullOrWhiteSpace($rel)) { $rel = 'index.html' }
    $path = Join-Path $root $rel

    if (Test-Path -LiteralPath $path -PathType Leaf) {
      $ext = [System.IO.Path]::GetExtension($path).ToLower()
      $res.ContentType = if ($mime.ContainsKey($ext)) { $mime[$ext] } else { 'application/octet-stream' }
      $bytes = [System.IO.File]::ReadAllBytes($path)
      $res.ContentLength64 = $bytes.Length
      $res.OutputStream.Write($bytes, 0, $bytes.Length)
    } else {
      $res.StatusCode = 404
      $msg = [Text.Encoding]::UTF8.GetBytes("404 Not Found: $rel")
      $res.OutputStream.Write($msg, 0, $msg.Length)
    }
    $res.OutputStream.Close()
  }
} finally {
  if ($listener) {
    try { $listener.Stop()  } catch { }
    try { $listener.Close() } catch { }
  }
}
