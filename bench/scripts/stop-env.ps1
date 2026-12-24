# Stops only the isolated v2 benchmark DSH/Edge processes recorded in out\env\*.pid
$ErrorActionPreference = 'Continue'
$Bench = Split-Path -Parent $PSScriptRoot
$EnvDir = Join-Path $Bench 'out\env'
foreach ($name in @('edge','dsh')) {
  $f = Join-Path $EnvDir ("$name.pid")
  if (Test-Path -LiteralPath $f) {
    $procId = [int](Get-Content -LiteralPath $f -Raw).Trim()
    try {
      $p = Get-Process -Id $procId -ErrorAction Stop
      Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
      Write-Output ("stopped {0} pid {1}" -f $name, $procId)
    } catch { Write-Output ("{0} pid {1} not running" -f $name, $procId) }
    Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue
  }
}
# Edge spawns children; kill only processes whose command line references this bench edge-profile
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^msedge' -and $_.CommandLine -match 'dsh_reading_v2[\\/]bench[\\/]edge-profile' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }
# stop whichever node process owns the DSH port if its command line is the isolated profile
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'dsh_reading_v2[\\/]bench[\\/]home' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }

