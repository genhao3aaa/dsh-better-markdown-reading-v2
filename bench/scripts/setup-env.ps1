# One-time (idempotent) setup of the isolated v2 benchmark environment.
# Creates D:\dsh_reading_v2\bench\{home,fixtures,edge-profile,out,plugin} from the archived perf
# harness template. Never touches the live DSH profile or port 59723.
param([switch]$Reset)
$ErrorActionPreference = 'Stop'
$Bench = Split-Path -Parent $PSScriptRoot
$V2 = Split-Path -Parent $Bench
$OldHome = 'D:\dsh_bas_work\team\wheel-out\current\home'
$OldFixtures = 'D:\dsh_bas_work\.local\perf\fixtures'
$DshHome = Join-Path $Bench 'home'
$Fixtures = Join-Path $Bench 'fixtures'
$PluginLink = Join-Path $DshHome 'profiles\perf\node_modules\dsh-better-markdown-reading-v2'
$EdgeProfile = Join-Path $Bench 'edge-profile'

foreach ($d in @($Bench, (Join-Path $Bench 'out'), (Join-Path $Bench 'out\env'), (Join-Path $Bench 'scripts'))) { New-Item -ItemType Directory -Force -Path $d | Out-Null }

# 1) fixtures (writable copy, so streaming tests never touch the old perf fixtures)
if ($Reset -and (Test-Path -LiteralPath $Fixtures)) { Remove-Item -LiteralPath $Fixtures -Recurse -Force }
if (-not (Test-Path -LiteralPath $Fixtures)) {
  Copy-Item -LiteralPath $OldFixtures -Destination $Fixtures -Recurse
  Write-Output "fixtures copied -> $Fixtures"
}

# 2) isolated DSH home cloned from the archived perf template
if ($Reset -and (Test-Path -LiteralPath $DshHome)) { Remove-Item -LiteralPath $DshHome -Recurse -Force }
if (-not (Test-Path -LiteralPath (Join-Path $DshHome 'profiles\perf'))) {
  Copy-Item -LiteralPath $OldHome -Destination $DshHome -Recurse
  # drop template plugin copy; we link the v2 workspace instead
  $nm = Join-Path $DshHome 'profiles\perf\node_modules\dsh-better-markdown-reading'
  if (Test-Path -LiteralPath $nm) { Remove-Item -LiteralPath $nm -Recurse -Force }
  foreach ($d in @((Join-Path $DshHome 'sessions'), (Join-Path $DshHome 'storages\session_projcache'))) {
    if (Test-Path -LiteralPath $d) { Get-ChildItem -LiteralPath $d -Force | Remove-Item -Recurse -Force }
  }
  Write-Output "home cloned -> $DshHome"
}

# 3) workspace registry -> bench fixtures, fresh sessions (same shape as old reset-workspace.cjs)
$wsPath = Join-Path $DshHome 'storages\workspace.json'
$id = '77777777-0000-4000-8000-000000000001'
$now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
$ws = [ordered]@{
  unit = [ordered]@{ name = 'workspace'; version = 2 }
  global = [ordered]@{ initialized = $true; workspaceIds = @($id); archivedSessionIds = @(); pinnedSessionIds = @(); defaultWorkspaceId = $id }
  tables = [ordered]@{ workspaces = [ordered]@{ $id = [ordered]@{ path = $Fixtures; title = 'v2-bench-fixtures'; sessionIds = @(); createdAt = $now; updatedAt = $now } } }
}
[IO.File]::WriteAllText($wsPath, ($ws | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))

# 4) profile package.json: dependency points at the v2 workspace
$pkgPath = Join-Path $DshHome 'profiles\perf\package.json'
$pkg = Get-Content -Raw -LiteralPath $pkgPath | ConvertFrom-Json
$pkg.dependencies.PSObject.Properties.Remove('dsh-better-markdown-reading')
$pkg.dependencies | Add-Member -NotePropertyName 'dsh-better-markdown-reading-v2' -NotePropertyValue 'link:D:/dsh_reading_v2' -Force
$pkg.dsh.profile.bundles = @($pkg.dsh.profile.bundles | ForEach-Object { if ($_ -eq 'dsh-better-markdown-reading') { 'dsh-better-markdown-reading-v2' } else { $_ } })
[IO.File]::WriteAllText($pkgPath, ($pkg | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))

# 5) link the v2 plugin package into the isolated profile (junction; no file copied)
if (Test-Path -LiteralPath $PluginLink) { Remove-Item -LiteralPath $PluginLink -Recurse -Force }
New-Item -ItemType Junction -Path $PluginLink -Target $V2 | Out-Null
Write-Output ("plugin link: {0} -> {1}" -f $PluginLink, (Get-Item -LiteralPath $PluginLink).Target)

# 6) fresh Edge user-data dir on reset
if ($Reset -and (Test-Path -LiteralPath $EdgeProfile)) { Remove-Item -LiteralPath $EdgeProfile -Recurse -Force }
Write-Output 'setup done'

