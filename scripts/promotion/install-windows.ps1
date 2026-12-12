# Run once, from the reviewed pinned installation, as the current user.
$ErrorActionPreference = 'Stop'
$name = 'Agent OS Update'
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw 'Task already exists' }
$node = (Get-Command node.exe).Source
$poll = Join-Path $PSScriptRoot 'poll.mjs'
& $node $poll check
if ($LASTEXITCODE -ne 0) { throw 'Verify enrollment first' }
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
$timer = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 30)
$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + $poll + '" poll') -WorkingDirectory $PSScriptRoot
$settings = New-ScheduledTaskSettingsSet -Hidden -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 20)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger @($logon,$timer) -Settings $settings -Principal $principal
Get-ScheduledTask -TaskName $name | Select-Object TaskName, State, Actions
