# Launches the isolated v2 benchmark env: DSH Web on 59650 (isolated DSH_HOME under bench\home)
# and headless Edge with CDP on 9350. Idempotent per component. NEVER touches port 59723/live profile.
param([int]$DshPort = 59650, [int]$CdpPort = 9350, [switch]$KeepDsh, [switch]$KeepEdge)
$ErrorActionPreference = 'Stop'
$Bench = Split-Path -Parent $PSScriptRoot
$V2 = Split-Path -Parent $Bench
$DshHome = Join-Path $Bench 'home'
$EnvDir = Join-Path $Bench 'out\env'
New-Item -ItemType Directory -Force -Path $EnvDir | Out-Null
$Electron = 'D:\All_Setup\DeepSeek Harness\DeepSeek Harness.exe'
$DshBin = 'D:\All_Setup\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js'
$Edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
function Test-Port([int]$Port) { try { return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) } catch { return $false } }

if (-not $KeepDsh -and (Test-Path (Join-Path $EnvDir 'dsh.pid'))) {
  # make sure stale pid is not a live unrelated process before ignoring it
  $oldPid = (Get-Content (Join-Path $EnvDir 'dsh.pid') -Raw).Trim()
  if (-not $oldPid -or -not (Get-Process -Id ([int]$oldPid) -ErrorAction SilentlyContinue)) { Remove-Item (Join-Path $EnvDir 'dsh.pid') -ErrorAction SilentlyContinue }
}
if (-not (Test-Port $DshPort)) {
  $env:ELECTRON_RUN_AS_NODE = '1'
  $env:DSH_HOME = $DshHome
  $stdout = Join-Path $EnvDir 'dsh-web.stdout.log'; $stderr = Join-Path $EnvDir 'dsh-web.stderr.log'
  Remove-Item -LiteralPath $stdout,$stderr -Force -ErrorAction SilentlyContinue
  $dp = Start-Process -FilePath $Electron -ArgumentList ('"' + $DshBin + '" --profile perf --no-open --port ' + $DshPort) -WorkingDirectory $V2 -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru -WindowStyle Hidden
  $dp.Id | Set-Content (Join-Path $EnvDir 'dsh.pid')
  Remove-Item Env:DSH_HOME -ErrorAction SilentlyContinue; Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  $deadline = (Get-Date).AddSeconds(45); $url = $null
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    if (Test-Path $stdout) {
      $log = Get-Content -Raw -LiteralPath $stdout -ErrorAction SilentlyContinue
      if ($log) { $m = [regex]::Match($log, 'http://\S+'); if ($m.Success) { $url = $m.Value; break } }
    }
    if (-not (Get-Process -Id $dp.Id -ErrorAction SilentlyContinue)) { break }
  }
  if (-not $url) { Write-Output 'DSH did not print URL'; if (Test-Path $stderr) { Get-Content -LiteralPath $stderr -Tail 30 }; throw 'DSH startup failed' }
  $url | Set-Content (Join-Path $EnvDir 'dsh-url.txt')
  Write-Output ("DSH web: {0} (pid {1})" -f $url, $dp.Id)
  $DshUrl = $url
} else {
  $log = Get-Content -Raw -LiteralPath (Join-Path $EnvDir 'dsh-web.stdout.log') -ErrorAction SilentlyContinue
  $m = [regex]::Match($log, 'http://\S+'); $DshUrl = if ($m.Success) { $m.Value } else { "http://127.0.0.1:$DshPort/" }
  Write-Output ("DSH already listening on {0} ({1})" -f $DshPort, $DshUrl)
}

if (-not (Test-Port $CdpPort)) {
  $prof = Join-Path $Bench 'edge-profile'
  if (Test-Path (Join-Path $EnvDir 'edge.pid')) {
    $oldPid = (Get-Content (Join-Path $EnvDir 'edge.pid') -Raw).Trim()
    if ($oldPid -and (Get-Process -Id ([int]$oldPid) -ErrorAction SilentlyContinue)) { Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue }
  }
  $eargs = @('--headless=new', ("--remote-debugging-port=$CdpPort"), ("--user-data-dir=$prof"), '--window-size=1440,900', '--force-device-scale-factor=1', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-ipc-flooding-protection', 'about:blank')
  $ep = Start-Process -FilePath $Edge -ArgumentList $eargs -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $EnvDir 'edge.stdout.log') -RedirectStandardError (Join-Path $EnvDir 'edge.stderr.log')
  $ep.Id | Set-Content (Join-Path $EnvDir 'edge.pid')
  $ok = $false; $deadline = (Get-Date).AddSeconds(25)
  while ((Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 400; try { $r = Invoke-WebRequest -Uri ("http://127.0.0.1:$CdpPort/json/version") -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { $ok = $true; break } } catch {} }
  if (-not $ok) { throw "Edge CDP did not come up on $CdpPort" }
  Write-Output ("Edge headless CDP: http://127.0.0.1:$CdpPort (pid {0})" -f $ep.Id)
} else { Write-Output ("Edge CDP already listening on {0}" -f $CdpPort) }

