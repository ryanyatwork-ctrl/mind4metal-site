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

# Find the icecast.xml that the running Icecast actually uses: try every copy on this PC and keep the
# one whose admin login Icecast accepts. Passwords are only read and tested here, never printed.
$cands = New-Object System.Collections.Generic.List[string]
$procs = Get-CimInstance Win32_Process -Filter "Name LIKE 'icecast%'" -ErrorAction SilentlyContinue
foreach ($p in $procs) {
  if ($p.CommandLine -match '-c\s+"?([^"]+?\.xml)"?(\s|$)') {
    $cfgPath = $Matches[1]
    if (-not [IO.Path]::IsPathRooted($cfgPath) -and $p.ExecutablePath) { $cfgPath = Join-Path (Split-Path $p.ExecutablePath) $cfgPath }
    $cands.Add($cfgPath)
  }
  if ($p.ExecutablePath) { $cands.Add((Join-Path (Split-Path $p.ExecutablePath) 'icecast.xml')) }
}
foreach ($c in @("$env:ProgramFiles\Icecast\icecast.xml", "${env:ProgramFiles(x86)}\Icecast\icecast.xml",
                 "${env:ProgramFiles(x86)}\Icecast2 Win32\icecast.xml", "$env:ProgramFiles\Icecast2 Win32\icecast.xml")) { $cands.Add($c) }
foreach ($root in 'D:\Projects\Mind4Metal Radio', "$env:ProgramFiles\Icecast", "${env:ProgramFiles(x86)}\Icecast") {
  if (Test-Path $root) { Get-ChildItem $root -Recurse -Depth 4 -Filter *.xml -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'icecast' } | ForEach-Object { $cands.Add($_.FullName) } }
}
$xml = $null; $tried = @()
foreach ($c in ($cands | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique)) {
  $tried += $c
  try {
    [xml]$x = Get-Content -Raw $c
    $user = "$($x.icecast.authentication.'admin-user')".Trim(); if (-not $user) { $user = 'admin' }
    $pass = "$($x.icecast.authentication.'admin-password')".Trim()
    $port = @($x.icecast.'listen-socket')[0].port; if (-not $port) { $port = 8000 }
    $auth = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("${user}:${pass}"))
    $r = Invoke-WebRequest "http://127.0.0.1:$port/admin/stats" -Headers @{ Authorization = "Basic $auth" } -UseBasicParsing -TimeoutSec 10
    if ($r.StatusCode -eq 200) { $xml = $c; break }
  } catch { }
}
if (-not $xml) {
  Write-Host 'Icecast settings files found:'; $tried | ForEach-Object { Write-Host "  $_" }
  Stop-Setup "Icecast didn't accept the admin login from any of these files."
}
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

# Register the task with the ScheduledTasks cmdlets (passing quoted paths to schtasks.exe breaks in Windows PowerShell).
$action    = New-ScheduledTaskAction -Execute $node -Argument "`"$dir\listener-log.mjs`"" -WorkingDirectory $dir
$trigger   = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2)
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Mind4Metal Listener Log' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

# Run it once now as SYSTEM and show the result, so a problem shows up here instead of hours later.
$started = Get-Date
Start-ScheduledTask -TaskName 'Mind4Metal Listener Log'
for ($i = 0; $i -lt 18; $i++) {
  Start-Sleep -Seconds 5
  $info = Get-ScheduledTaskInfo -TaskName 'Mind4Metal Listener Log'
  $state = (Get-ScheduledTask -TaskName 'Mind4Metal Listener Log').State
  if ($state -ne 'Running' -and $info.LastRunTime -ge $started.AddSeconds(-2)) { break }
}
Write-Host "Scheduled task: last run $($info.LastRunTime), result $($info.LastTaskResult) (0 means OK), next run $($info.NextRunTime)"
$logFile = Join-Path $dir 'data\run.log'
if (Test-Path $logFile) { Write-Host 'Last log line:'; Get-Content $logFile -Tail 1 }
if ($info.LastTaskResult -ne 0) { Stop-Setup 'The scheduled run did not finish cleanly (see above).' }

$fwd = Select-String -Path $xml -Pattern '<x-forwarded-for>' -Quiet
Write-Host ''
Write-Host 'DONE: listener log runs every 2 minutes and uploads once an hour.' -ForegroundColor Green
if ($fwd) { Write-Host 'Locations: on.' } else { Write-Host 'Locations: off for now (icecast.xml has no x-forwarded-for line).' -ForegroundColor Yellow }
