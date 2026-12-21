param([Parameter(Mandatory=$true)][string]$Backup,[Parameter(Mandatory=$true)][string]$PlanDigest,[switch]$Apply)

# Restore only exact known installer outputs. Keep all original receipts and unknown third values.
$ErrorActionPreference='Stop'
$backupRoot=[IO.Path]::GetFullPath($Backup)
$planBytes=[IO.File]::ReadAllBytes((Join-Path $backupRoot 'plan.json'))
$digest=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($planBytes)).ToLowerInvariant()
if($digest -ne $PlanDigest){throw 'Backup plan digest differs'}
$plan=[Text.Encoding]::UTF8.GetString($planBytes)|ConvertFrom-Json
$bridge=[IO.Path]::GetFullPath($plan.bridge)
if((Get-Item -LiteralPath $bridge).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Redirected bridge'}
if((Get-FileHash -LiteralPath $plan.config).Hash -ne $plan.configHash){throw 'Configuration changed after installation'}
$config=Get-Content -LiteralPath $plan.config -Raw|ConvertFrom-Json
$writer=Join-Path $config.stateDirectory 'writer.lock'
if(Test-Path -LiteralPath $writer){throw 'Active lifecycle or installer must retire'}
function Assert-RestoreInputs {
foreach($entry in $plan.entries){
  if($entry.path -notin @('native.mjs','stop-policy.mjs','retirement.mjs','binding.json','assets.json','extension/manifest.json','extension/target.js','extension/browser-worker.js','extension/browser-content.js','extension/setup.js','extension/primary.js','tunnel-proxy.mjs','tunnel.json','setup.ssh')){throw 'Unexpected restore target'}
  $target=Join-Path $bridge $entry.path
  if(-not (Test-Path -LiteralPath $target)){
    if($entry.oldHash){throw 'Missing prior file must be preserved for investigation'}
    continue
  }
  if((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Redirected target'}
  $current=(Get-FileHash -LiteralPath $target).Hash
  if($entry.sddl -and (Get-Acl -LiteralPath $target).Sddl -ne $entry.sddl){throw 'Unknown live permissions must be preserved'}
  if($current -ne $entry.newHash -and $current -ne $entry.oldHash){throw 'Unknown live value must be preserved'}
  if($entry.oldHash -and $current -ne $entry.oldHash -and (Get-FileHash -LiteralPath (Join-Path $backupRoot $entry.path)).Hash -ne $entry.oldHash){throw 'Backup bytes changed'}
}
}
Assert-RestoreInputs
$scheduled=Join-Path $backupRoot 'scheduled-task.xml'
if(Test-Path -LiteralPath $scheduled){
  $actual=Export-ScheduledTask -TaskName $plan.task
  $expected=Get-Content -LiteralPath $scheduled -Raw
  if($actual.Trim() -ne $expected.Trim()){throw 'Scheduler changed after installation'}
}
if(-not $Apply){@{ready=$true;digest=$digest;retainedNewFiles=$true}|ConvertTo-Json;return}
$lock=[IO.File]::Open($writer,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
$nonce=[guid]::NewGuid().ToString()
$lockBytes=[Text.Encoding]::UTF8.GetBytes((@{nonce=$nonce;role='restore';pid=$PID}|ConvertTo-Json -Compress))
$lock.Write($lockBytes,0,$lockBytes.Length);$lock.Flush($true)
try{
  # Repeat the complete file, permission and backup qualification while owning the writer.
  if((Get-FileHash -LiteralPath $plan.config).Hash -ne $plan.configHash){throw 'Configuration changed before restore'}
  Assert-RestoreInputs
  if(Test-Path -LiteralPath $scheduled){
    # Freshness belongs inside the shared lock; an outside preview cannot authorize a changed task.
    if((Export-ScheduledTask -TaskName $plan.task).Trim() -cne $expected.Trim()){throw 'Scheduler changed before restore'}
    Disable-ScheduledTask -TaskName $plan.task|Out-Null
    $disabledXml=(Export-ScheduledTask -TaskName $plan.task).Trim()
    $approvedDisabled=[xml]$expected
    $approvedDisabled.Task.Settings.Enabled='false'
    if(([xml]$disabledXml).OuterXml -cne $approvedDisabled.OuterXml){throw 'Disabled scheduler differs from approved XML'}
  }
  foreach($entry in $plan.entries){
    if(-not $entry.oldHash){continue}
    $target=Join-Path $bridge $entry.path
    $current=(Get-FileHash -LiteralPath $target).Hash
    if((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint -or (Get-Acl -LiteralPath $target).Sddl -ne $entry.sddl){throw 'Live target permissions changed during restore'}
    if($current -eq $entry.oldHash){
      if((Get-Acl -LiteralPath $target).Sddl -ne $entry.sddl){throw 'Original bytes have unknown permissions'}
      continue
    }
    if($current -ne $entry.newHash -and $current -ne $entry.oldHash){throw 'Live file changed during restore'}
    $original=Join-Path $backupRoot $entry.path
    if((Get-Item -LiteralPath $original).Attributes -band [IO.FileAttributes]::ReparsePoint -or (Get-FileHash -LiteralPath $original).Hash -ne $entry.oldHash){throw 'Backup bytes changed before restore'}
    Copy-Item -LiteralPath $original -Destination $target
    $acl=Get-Acl -LiteralPath $target
    if($acl.Sddl -ne $entry.sddl){$acl.SetSecurityDescriptorSddlForm($entry.sddl);Set-Acl -LiteralPath $target -AclObject $acl}
    if((Get-FileHash -LiteralPath $target).Hash -ne $entry.oldHash -or (Get-Acl -LiteralPath $target).Sddl -ne $entry.sddl){throw 'Restore readback failed'}
  }
  # The generated newer files remain as unreferenced recovery material. Nothing private is deleted.
  if(Test-Path -LiteralPath $scheduled){
    if(([xml](Export-ScheduledTask -TaskName $plan.task)).OuterXml -cne $approvedDisabled.OuterXml){throw 'Scheduler changed during restore; preserve it disabled or as found'}
    Unregister-ScheduledTask -TaskName $plan.task -Confirm:$false
  }
  @{ok=$true;digest=$digest;next='Reload the existing extension to resume its prior reviewed binding.'}|ConvertTo-Json
}finally{$lock.Dispose();if((Get-Content -LiteralPath $writer -Raw|ConvertFrom-Json).nonce -eq $nonce){Remove-Item -LiteralPath $writer}}
