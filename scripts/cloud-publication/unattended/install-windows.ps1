param(
  [Parameter(Mandatory=$true)][string]$Config,
  [Parameter(Mandatory=$true)][string]$Package,
  [string]$PlanDigest,
  [switch]$Apply,
  [switch]$Schedule
)

# Apply only the digest-bound package to the already registered, owner-scoped bridge.
$ErrorActionPreference = 'Stop'
# Compare task XML under the same writer lock used by lifecycle and installation.
function Get-TaskXml {
  $existing=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if($existing){return (Export-ScheduledTask -TaskName $name).Trim()}
  return $null
}
# Compare the full task document while allowing only the intended enabled-state transition.
function Task-EnabledXml([string]$Xml,[bool]$Enabled){
  $document=[xml]$Xml
  $document.Task.Settings.Enabled=$Enabled.ToString().ToLowerInvariant()
  return $document.OuterXml
}
# Validate the planned action before activating an initially disabled task.
function Assert-SchedulerTask($Task,[bool]$Enabled){
  if($Task.Actions.Count -ne 1 -or $Task.Actions.Execute -ne $scheduler.executable -or
    $Task.Actions.Arguments -cne $scheduler.arguments -or $Task.Actions.WorkingDirectory -ne $scheduler.workingDirectory -or
    $Task.Principal.RunLevel -ne 'Limited' -or $Task.Settings.Enabled -ne $Enabled){throw 'Scheduler readback failed'}
}
# Refuse redirected private inputs, including redirected parent directories.
function Assert-Regular([string]$Path){
  $item=Get-Item -Force -LiteralPath $Path
  if($item.PSIsContainer){throw 'Regular scheduler input required'}
  while($item){
    if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Redirected scheduler input'}
    $parent=Split-Path -Parent $item.FullName
    if(-not $parent -or $parent -eq $item.FullName){break}
    $item=Get-Item -Force -LiteralPath $parent
  }
}
# Resolve registered executable shims to their actual file before binding its bytes and runtime PATH.
function Resolve-Executable([string]$Path){
  $item=Get-Item -Force -LiteralPath $Path
  if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){
    $target=$item.ResolveLinkTarget($true)
    if(-not $target){throw 'Executable link cannot be resolved'}
    $Path=$target.FullName
  }
  Assert-Regular $Path
  return [IO.Path]::GetFullPath($Path)
}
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
$canonicalStop=Join-Path $stateRoot 'STOP'
if (($settings.stopPath -and [IO.Path]::GetFullPath($settings.stopPath) -cne $canonicalStop) -or
    -not $binding.stateDirectory -or [IO.Path]::GetFullPath($binding.stateDirectory) -cne $stateRoot -or
    -not $binding.stopPath -or [IO.Path]::GetFullPath($binding.stopPath) -cne $canonicalStop) { throw 'Prepared STOP scope differs from enrollment' }
$name = 'Agent OS Cloud Publication'
$task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($Schedule -and $task) { throw 'An existing scheduler needs a separately reviewed update plan' }
$priorTaskXml=Get-TaskXml
$node = Resolve-Executable (Get-Command node.exe).Source
$cli = Join-Path $PSScriptRoot 'cli.mjs'
foreach ($path in @($node,$cli,$Config)) { if ($path -match '["\r\n]') { throw 'Unsupported scheduler path' } }
$scheduler=$null
if($Schedule){
  $schedulerSource=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
  $guard=Join-Path $PSScriptRoot 'scheduler-guard.mjs'
  $git=Resolve-Executable (Get-Command git.exe).Source
  $powershell=Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
  $gh=Resolve-Executable (Get-Command gh.exe).Source
  $ssh=Resolve-Executable (Get-Command ssh.exe).Source
  $keygen=Resolve-Executable (Get-Command ssh-keygen.exe).Source
  foreach($path in @($node,$guard,$Config,$git,$powershell,$gh,$ssh,$keygen)){Assert-Regular $path}
  $captured=& $node $guard capture $schedulerSource ([IO.Path]::GetFullPath($Config)) $node $git $powershell $gh $ssh $keygen
  if($LASTEXITCODE -ne 0){throw 'Exact clean detached scheduler source required'}
  $binding=$captured|ConvertFrom-Json
  $inputBytes=[Text.Encoding]::UTF8.GetBytes(($binding|ConvertTo-Json -Depth 12 -Compress))
  $inputHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($inputBytes)).ToLowerInvariant()
  $inputPath=Join-Path $stateRoot ('scheduler-'+$inputHash+'.json')
  $guardHash=(Get-FileHash -LiteralPath $guard).Hash
  # The scheduled command itself authenticates the mutable guard and input before executing Node.
  $quoted=@($inputPath,$inputHash,$node,$binding.tools.node.hash,$guard,$guardHash)|ForEach-Object{"'"+$_.Replace("'","''")+"'"}
  $bootstrap='$ErrorActionPreference=''Stop'';$p=@('+($quoted -join ',')+');foreach($pair in @(@($p[0],$p[1]),@($p[2],$p[3]),@($p[4],$p[5]))){$i=Get-Item -Force -LiteralPath $pair[0];if($i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($pair[0])))).Replace(''-'','''') -ne $pair[1]){throw ''Scheduler bootstrap drift''}};Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue;Remove-Item Env:NODE_PATH -ErrorAction SilentlyContinue;& $p[2] $p[4] $p[0] $p[1];exit $LASTEXITCODE'
  $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($bootstrap))
  $privateAcl=New-Object Security.AccessControl.FileSecurity
  $privateAcl.SetAccessRuleProtection($true,$false)
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  $privateAcl.SetOwner($identity.User)
  $privateAcl.SetGroup((Get-Acl -LiteralPath $stateRoot).GetGroup([Security.Principal.SecurityIdentifier]))
  foreach($sid in @($identity.User,(New-Object Security.Principal.SecurityIdentifier 'S-1-5-18'))){
    $privateAcl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','Allow')))
  }
  # NTFS retains the auto-inherited marker when replacing a newly created file's inherited ACL.
  $privateSddl=$privateAcl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::All).Replace('D:P','D:PAI')
  $privateAcl.SetSecurityDescriptorSddlForm($privateSddl)
  $scheduler=[ordered]@{binding=$binding;input=$inputPath;inputHash=$inputHash;inputSddl=$privateSddl;
    executable=$powershell;arguments=('-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand '+$encoded);
    workingDirectory=$schedulerSource;guardHash=$guardHash}
}
$files = @('native.mjs','stop-policy.mjs','retirement.mjs','binding.json','assets.json','extension/manifest.json','extension/target.js','extension/browser-worker.js','extension/browser-content.js','extension/setup.js','extension/primary.js')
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
  task=$name;node=$node;cli=$cli;scheduler=$scheduler;priorTaskXml=$priorTaskXml;intervalMinutes=30;runLevel='Limited';user=[Security.Principal.WindowsIdentity]::GetCurrent().Name}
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
  if((Get-TaskXml) -cne $priorTaskXml){throw 'Scheduler changed before installation'}
  if((Get-FileHash -LiteralPath $Config).Hash -ne $plan.configHash){throw 'Configuration changed before installation'}
  if($Schedule){
    # Rebuild the entire binding under the writer lock, including source and executable byte identities.
    $fresh=& $node $guard capture $schedulerSource ([IO.Path]::GetFullPath($Config)) $node $git $powershell $gh $ssh $keygen
    if($LASTEXITCODE -ne 0 -or (($fresh|ConvertFrom-Json|ConvertTo-Json -Depth 12 -Compress) -cne ($binding|ConvertTo-Json -Depth 12 -Compress))){throw 'Scheduler binding changed before installation'}
    if(Test-Path -LiteralPath $inputPath){throw 'Private scheduler input already exists'}
    [IO.File]::WriteAllBytes($inputPath,$inputBytes)
    Set-Acl -LiteralPath $inputPath -AclObject $privateAcl
    if((Get-FileHash -LiteralPath $inputPath).Hash.ToLowerInvariant() -ne $inputHash -or (Get-Acl -LiteralPath $inputPath).Sddl -ne $privateSddl){throw 'Private scheduler input readback failed'}
  }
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
    if((Get-TaskXml) -cne $priorTaskXml){throw 'Scheduler changed during installation'}
    $user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
    $logon=New-ScheduledTaskTrigger -AtLogOn -User $user
    $timer=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 30)
    $action=New-ScheduledTaskAction -Execute $scheduler.executable -Argument $scheduler.arguments -WorkingDirectory $scheduler.workingDirectory
    $options=New-ScheduledTaskSettingsSet -Disable -Hidden -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 20)
    $principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $name -Action $action -Trigger @($logon,$timer) -Settings $options -Principal $principal | Out-Null
    $ownedTaskXml=(Export-ScheduledTask -TaskName $name).Trim()
    $ownedTaskXml|Out-File (Join-Path $backup 'scheduled-task.registered.xml') -Encoding utf8NoBOM
    $ownedTaskXml|Out-File (Join-Path $backup 'scheduled-task.xml') -Encoding utf8NoBOM
    $readback=Get-ScheduledTask -TaskName $name
    Assert-SchedulerTask $readback $false
    if((Get-TaskXml) -cne $ownedTaskXml){throw 'Scheduler changed before activation'}
    $expectedEnabledXml=Task-EnabledXml $ownedTaskXml $true
    Enable-ScheduledTask -TaskName $name|Out-Null
    $enabledTaskXml=(Export-ScheduledTask -TaskName $name).Trim()
    if(([xml]$enabledTaskXml).OuterXml -cne $expectedEnabledXml){throw 'Scheduler changed during activation'}
    $enabledTaskXml|Out-File (Join-Path $backup 'scheduled-task.enabled.xml') -Encoding utf8NoBOM
    Assert-SchedulerTask (Get-ScheduledTask -TaskName $name) $true
    $enabledTaskXml|Out-File (Join-Path $backup 'scheduled-task.xml') -Encoding utf8NoBOM
  }
  [ordered]@{ok=$true;digest=$digest;backup=$backup;scheduled=[bool]$Schedule;next='Reload the existing extension once, then qualify the installed pipeline.'}|ConvertTo-Json
} catch {
  # Do not overwrite a concurrent or partial third value. The exact originals remain recoverable.
  $failure=$_
  $failure|Out-String|Out-File (Join-Path $backup 'failure.txt') -Encoding utf8NoBOM
  if($ownedTaskXml){
    try{
      $observedTaskXml=Get-TaskXml
      $knownEnabled=$expectedEnabledXml -and $observedTaskXml -and ([xml]$observedTaskXml).OuterXml -ceq $expectedEnabledXml
      if($observedTaskXml -ceq $ownedTaskXml -or $knownEnabled){
        if(([xml]$observedTaskXml).Task.Settings.Enabled -eq 'true'){Disable-ScheduledTask -TaskName $name|Out-Null}
        $disabledTaskXml=Get-TaskXml
        if(([xml]$disabledTaskXml).OuterXml -cne (Task-EnabledXml $ownedTaskXml $false)){throw 'Scheduler drift during failure recovery'}
        $disabledTaskXml|Out-File (Join-Path $backup 'scheduled-task.xml') -Encoding utf8NoBOM
        @{status='owned-task-disabled';xml=$disabledTaskXml}|ConvertTo-Json|Out-File (Join-Path $backup 'scheduler-recovery.json') -Encoding utf8NoBOM
      }else{
        @{status='unknown-task-preserved';xml=$observedTaskXml}|ConvertTo-Json|Out-File (Join-Path $backup 'scheduler-recovery.json') -Encoding utf8NoBOM
      }
    }catch{$_|Out-String|Out-File (Join-Path $backup 'scheduler-recovery-failure.txt') -Encoding utf8NoBOM}
  }
  throw $failure
} finally {
  $mutex.Dispose()
  if ((Get-Content -LiteralPath $writer -Raw|ConvertFrom-Json).nonce -eq $lockIdentity) { Remove-Item -LiteralPath $writer }
}
