# Turns on listener locations for the Mind4Metal listener log. Run in PowerShell opened as Administrator
# on the Streaming PC, after install.ps1.
#
# Listeners reach Icecast through the Cloudflare Tunnel, so Icecast sees every one of them as this PC.
# cloudflared passes the real address in the X-Forwarded-For header; Icecast uses it only for
# connections from the addresses listed in <paths><x-forwarded-for>. This adds 127.0.0.1 and ::1 there,
# keeps a copy of the old settings, restarts Icecast (the stream drops for a few seconds) and puts the
# old settings back if Icecast doesn't come up.
$ErrorActionPreference = 'Stop'
function Stop-Setup($msg) { Write-Host "STOPPED: $msg" -ForegroundColor Red; exit 1 }

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Stop-Setup 'Open PowerShell with "Run as administrator" and paste again.'
}
$dir = 'D:\Projects\m4m-listener-log'
if (-not (Test-Path "$dir\config.json")) { Stop-Setup 'The listener log is not installed in D:\Projects\m4m-listener-log.' }
Set-Location $dir
$cfgPath = (Get-Content "$dir\config.json" -Raw | ConvertFrom-Json).icecastXml
if (-not (Test-Path $cfgPath)) { Stop-Setup "Icecast settings not found at $cfgPath." }
Write-Host "Icecast settings: $cfgPath"

$doc = New-Object System.Xml.XmlDocument
$doc.PreserveWhitespace = $true
$doc.Load($cfgPath)
$paths = $doc.SelectSingleNode('/icecast/paths')
if (-not $paths) { Stop-Setup 'icecast.xml has no <paths> section.' }
$port = $doc.SelectSingleNode('/icecast/listen-socket/port').InnerText
if (-not $port) { $port = 8000 }
$have = @($paths.SelectNodes('x-forwarded-for') | ForEach-Object { $_.InnerText.Trim() })
$added = 0
foreach ($ip in '127.0.0.1', '::1') {
  if ($have -notcontains $ip) {
    [void]$paths.AppendChild($doc.CreateWhitespace("    "))
    $n = $doc.CreateElement('x-forwarded-for'); $n.InnerText = $ip
    [void]$paths.AppendChild($n)
    [void]$paths.AppendChild($doc.CreateWhitespace("`r`n    "))
    $added++
  }
}
if ($added -eq 0) { Write-Host 'Icecast already trusts the tunnel; no restart needed.' -ForegroundColor Green; exit 0 }

$backup = Join-Path $dir 'data\icecast.xml.before-locations'
Copy-Item $cfgPath $backup -Force
$doc.Save($cfgPath)
Write-Host "Saved the change (old settings kept at $backup)."

function Test-Icecast {
  for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Seconds 2
    try { $null = Invoke-WebRequest "http://127.0.0.1:$port/status-json.xsl" -UseBasicParsing -TimeoutSec 3; return $true } catch { }
  }
  return $false
}
function Restart-Icecast {
  $svc = Get-CimInstance Win32_Service | Where-Object { $_.PathName -match 'icecast' } | Select-Object -First 1
  if ($svc) { Restart-Service -Name $svc.Name -Force; return }
  $p = Get-CimInstance Win32_Process -Filter "Name LIKE 'icecast%'" | Select-Object -First 1
  if (-not $p -or -not $p.ExecutablePath) { throw 'Icecast is not running, so it could not be restarted.' }
  $exe = $p.ExecutablePath
  Stop-Process -Id $p.ProcessId -Force
  Start-Sleep -Seconds 2
  Start-Process -FilePath $exe -ArgumentList "-c `"$cfgPath`"" -WorkingDirectory (Split-Path $cfgPath) -WindowStyle Minimized
}

Write-Host 'Restarting Icecast (the stream drops for a few seconds)...'
Restart-Icecast
if (-not (Test-Icecast)) {
  Write-Host 'Icecast did not come back with the change; putting the old settings back.' -ForegroundColor Yellow
  Copy-Item $backup $cfgPath -Force
  Restart-Icecast
  if (Test-Icecast) { Stop-Setup 'Old settings restored and Icecast is back up. Locations are still off.' }
  Stop-Setup 'Icecast is not responding. Open Icecast on this PC and start it.'
}

Write-Host 'Icecast is back. Waiting up to a minute for the music source to reconnect...'
$src = $false
for ($i = 0; $i -lt 12 -and -not $src; $i++) {
  Start-Sleep -Seconds 5
  try {
    $s = (Invoke-WebRequest "http://127.0.0.1:$port/status-json.xsl" -UseBasicParsing -TimeoutSec 3).Content | ConvertFrom-Json
    $src = [bool]$s.icestats.source
  } catch { }
}
if ($src) { Write-Host 'Stream source: connected.' -ForegroundColor Green }
else { Write-Host 'Stream source: NOT connected yet. Check the program that sends music to Icecast.' -ForegroundColor Yellow }

$node = (Get-Command node).Source
& $node "$dir\listener-log.mjs" --upload
Write-Host ''
Write-Host 'DONE: locations are on for everyone who connects from now on.' -ForegroundColor Green
