# Sets up the Mind4Metal listener log on the Streaming PC. Run in PowerShell opened as Administrator.
# Safe to run again: it updates the files and replaces the scheduled task.
param([string]$Ref = 'main')
$ErrorActionPreference = 'Stop'
function Stop-Setup($msg) { Write-Host "STOPPED: $msg" -ForegroundColor Red; exit 1 }

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Stop-Setup 'Open PowerShell with "Run as administrator" and paste again.'
}
if (-not (Test-Path 'D:\Projects')) { Stop-Setup 'D:\Projects was not found on this PC.' }
$dir = 'D:\Projects\m4m-listener-log'
New-Item -ItemType Directory -Force $dir | Out-Null
Set-Location $dir

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Stop-Setup 'Node.js is not installed on this PC.' }
$ver = [int]((& $node -v).TrimStart('v').Split('.')[0])
if ($ver -lt 18) { Stop-Setup "Node.js $ver is too old; version 18 or newer is needed." }

# Find icecast.xml: next to the running Icecast first, then the usual install folders.
$xml = $null
$proc = Get-Process -Name icecast* -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1
if ($proc) { $c = Join-Path (Split-Path $proc.Path) 'icecast.xml'; if (Test-Path $c) { $xml = $c } }
if (-not $xml) {
  $cands = @("$env:ProgramFiles\Icecast\icecast.xml", "${env:ProgramFiles(x86)}\Icecast\icecast.xml",
             "${env:ProgramFiles(x86)}\Icecast2 Win32\icecast.xml", "$env:ProgramFiles\Icecast2 Win32\icecast.xml")
  $xml = $cands | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $xml -and (Test-Path 'D:\Projects\Mind4Metal Radio')) {
  $xml = (Get-ChildItem 'D:\Projects\Mind4Metal Radio' -Recurse -Depth 4 -Filter icecast.xml -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
}
if (-not $xml) { Stop-Setup 'Could not find icecast.xml. Is Icecast running on this PC?' }
Write-Host "Icecast settings: $xml"

$raw = "https://raw.githubusercontent.com/ryanyatwork-ctrl/mind4metal-site/$Ref/tools/streaming-pc"
Invoke-WebRequest "$raw/listener-log.mjs" -OutFile (Join-Path $dir 'listener-log.mjs') -UseBasicParsing
@{ icecastXml = $xml; upload = 'https://mind4metal.com/api/listeners/pc' } | ConvertTo-Json | Set-Content (Join-Path $dir 'config.json') -Encoding ASCII

Write-Host 'Installing the location reader...'
& npm install maxmind@5 --no-audit --no-fund --loglevel=error
if ($LASTEXITCODE -ne 0) { Stop-Setup 'npm install failed (see above).' }

Write-Host 'First run (downloads the free location database once, about a minute)...'
& $node (Join-Path $dir 'listener-log.mjs') --upload
if ($LASTEXITCODE -ne 0) { Stop-Setup 'The first run failed (see the line above).' }

$tr = "`"$node`" `"$dir\listener-log.mjs`""
& schtasks.exe /Create /TN 'Mind4Metal Listener Log' /SC MINUTE /MO 2 /RU SYSTEM /RL HIGHEST /TR $tr /F | Out-Null
if ($LASTEXITCODE -ne 0) { Stop-Setup 'Could not create the scheduled task.' }

$fwd = Select-String -Path $xml -Pattern '<x-forwarded-for>' -Quiet
Write-Host ''
Write-Host 'DONE: listener log runs every 2 minutes and uploads once an hour.' -ForegroundColor Green
if ($fwd) { Write-Host 'Locations: on.' } else { Write-Host 'Locations: off for now (icecast.xml has no x-forwarded-for line).' -ForegroundColor Yellow }
