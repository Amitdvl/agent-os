param(
  [Parameter(Mandatory=$true)][string]$Config,
  [Parameter(Mandatory=$true)][string]$Package,
  [string]$PlanDigest,
  [switch]$Apply,
  [switch]$Schedule
)

# Apply only the digest-bound package to the already registered, owner-scoped bridge.
$ErrorActionPreference = 'Stop'
$settings = Get-Content -LiteralPath $Config -Raw | ConvertFrom-Json
$bridge = [IO.Path]::GetFullPath($settings.bridge)
$packageRoot = [IO.Path]::GetFullPath($Package)
$stateRoot = [IO.Path]::GetFullPath($settings.stateDirectory)
foreach ($directory in @($bridge,$packageRoot,$stateRoot)) {
  if (-not [IO.Path]::IsPathRooted($directory) -or -not (Test-Path -LiteralPath $directory -PathType Container)) { throw 'Existing absolute directories required' }
  if ((Get-Item -LiteralPath $directory).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Redirected installation directory' }
}
$writer = Join-Path $stateRoot 'writer.lock'
if (Test-Path -LiteralPath $writer) { throw 'An existing lifecycle writer must retire before installation' }
$current = Get-Content -LiteralPath (Join-Path $bridge 'extension/manifest.json') -Raw | ConvertFrom-Json
$candidate = Get-Content -LiteralPath (Join-Path $packageRoot 'extension/manifest.json') -Raw | ConvertFrom-Json
if ($current.key -ne $candidate.key -or $candidate.version -ne '2.0.0') { throw 'Existing extension identity required' }
$binding = Get-Content -LiteralPath (Join-Path $packageRoot 'binding.json') -Raw | ConvertFrom-Json
if ($binding.task -ne $settings.setupUrl -or $binding.sourceConfig -ne $settings.sourceConfig -or $binding.reviewer -ne $settings.reviewer) { throw 'Prepared target differs from enrollment' }
$name = 'Agent OS Cloud Publication'
$task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($Schedule -and $task) { throw 'An existing scheduler needs a separately reviewed update plan' }
$node = (Get-Command node.exe).Source
$cli = Join-Path $PSScriptRoot 'cli.mjs'
foreach ($path in @($node,$cli,$Config)) { if ($path -match '["\r\n]') { throw 'Unsupported scheduler path' } }
$files = @('native.mjs','binding.json','extension/manifest.json','extension/target.js','extension/browser-worker.js','extension/browser-content.js','extension/setup.js')
if(Test-Path -LiteralPath (Join-Path $packageRoot 'tunnel.json')) { $files += @('tunnel-proxy.mjs','tunnel.json','setup.ssh') }
$entries = foreach ($relative in $files) {
  $source = Join-Path $packageRoot $relative
  $target = Join-Path $bridge $relative
  foreach ($path in @($source,$target)) {
    if (Test-Path -LiteralPath $path) {
      $item=Get-Item -LiteralPath $path
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Installation leaf is redirected' }
    }
  }
  $present = Test-Path -LiteralPath $target
  [ordered]@{path=$relative;oldHash=$(if($present){(Get-FileHash -LiteralPath $target).Hash}else{$null});
    newHash=(Get-FileHash -LiteralPath $source).Hash;sddl=$(if($present){(Get-Acl -LiteralPath $target).Sddl}else{$null})}
}
$plan = [ordered]@{version=1;bridge=$bridge;package=$packageRoot;config=[IO.Path]::GetFullPath($Config);
  configHash=(Get-FileHash -LiteralPath $Config).Hash;entries=@($entries);schedule=[bool]$Schedule;
  task=$name;node=$node;cli=$cli;intervalMinutes=30;runLevel='Limited';user=[Security.Principal.WindowsIdentity]::GetCurrent().Name}
$bytes = [Text.Encoding]::UTF8.GetBytes(($plan | ConvertTo-Json -Depth 12 -Compress))
$digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
if (-not $Apply) { [ordered]@{plan=$plan;digest=$digest}|ConvertTo-Json -Depth 14; return }
if ($digest -ne $PlanDigest) { throw 'Installation plan changed' }
$reviewBytes = [IO.File]::ReadAllBytes($settings.toolReviewFile)
$review = [Text.Encoding]::UTF8.GetString($reviewBytes)|ConvertFrom-Json
if ($review.decision -ne 'ACCEPT' -or $review.independent -ne $true -or $review.reviewer -ne $settings.reviewer -or $review.planDigest -ne $digest) { throw 'Independent exact installation review required' }
$backup = Join-Path $stateRoot ('installation-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $backup | Out-Null
[IO.File]::WriteAllBytes((Join-Path $backup 'plan.json'),$bytes)
$lockIdentity = [guid]::NewGuid().ToString()
$mutex = [IO.File]::Open($writer,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
$lockBytes = [Text.Encoding]::UTF8.GetBytes((@{nonce=$lockIdentity;role='installation';pid=$PID}|ConvertTo-Json -Compress))
$mutex.Write($lockBytes,0,$lockBytes.Length)
$mutex.Flush($true)
try {
  foreach ($entry in $entries) {
    $source=Join-Path $packageRoot $entry.path
    $target=Join-Path $bridge $entry.path
    if ((Get-FileHash -LiteralPath $source).Hash -ne $entry.newHash) { throw 'Prepared file changed' }
    if ($entry.oldHash) {
      if ((Get-FileHash -LiteralPath $target).Hash -ne $entry.oldHash -or (Get-Acl -LiteralPath $target).Sddl -ne $entry.sddl) { throw 'Live file or permissions changed' }
      $saved=Join-Path $backup $entry.path
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $saved) | Out-Null
      Copy-Item -LiteralPath $target -Destination $saved
      $originalAcl=Get-Acl -LiteralPath $target
    } else { $originalAcl=$null; if(Test-Path -LiteralPath $target){throw 'Unexpected new file'} }
    Copy-Item -LiteralPath $source -Destination $target
    if ($originalAcl -and (Get-Acl -LiteralPath $target).Sddl -ne $entry.sddl) { Set-Acl -LiteralPath $target -AclObject $originalAcl }
    if ((Get-FileHash -LiteralPath $target).Hash -ne $entry.newHash -or ($entry.sddl -and (Get-Acl -LiteralPath $target).Sddl -ne $entry.sddl)) { throw 'Installation readback failed' }
  }
  if ($Schedule) {
    $user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
    $logon=New-ScheduledTaskTrigger -AtLogOn -User $user
    $timer=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 30)
    $action=New-ScheduledTaskAction -Execute $node -Argument ('"'+$cli+'" run "'+[IO.Path]::GetFullPath($Config)+'"') -WorkingDirectory $PSScriptRoot
    $options=New-ScheduledTaskSettingsSet -Hidden -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 20)
    $principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $name -Action $action -Trigger @($logon,$timer) -Settings $options -Principal $principal | Out-Null
    $readback=Get-ScheduledTask -TaskName $name
    if ($readback.Actions.Execute -ne $node -or $readback.Principal.RunLevel -ne 'Limited') { throw 'Scheduler readback failed' }
    Export-ScheduledTask -TaskName $name|Out-File (Join-Path $backup 'scheduled-task.xml') -Encoding utf8NoBOM
  }
  [ordered]@{ok=$true;digest=$digest;backup=$backup;scheduled=[bool]$Schedule;next='Reload the existing extension once, then qualify the installed pipeline.'}|ConvertTo-Json
} catch {
  # Do not overwrite a concurrent or partial third value. The exact originals remain recoverable.
  $_ |Out-String|Out-File (Join-Path $backup 'failure.txt') -Encoding utf8NoBOM
  throw
} finally {
  $mutex.Dispose()
  if ((Get-Content -LiteralPath $writer -Raw|ConvertFrom-Json).nonce -eq $lockIdentity) { Remove-Item -LiteralPath $writer }
}
