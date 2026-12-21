import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,copyFile,readdir, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {prepare} from './prepare.mjs';

const task='https://chatgpt.com/local/11111111-1111-1111-1111-111111111111';

// Every fixture path is exclusively created under the operating system's temporary directory.
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'cloud-install-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const bridge=join(root,'bridge'),stateDirectory=join(root,'state');
  await mkdir(join(bridge,'extension'),{recursive:true});await mkdir(stateDirectory);
  const existingManifest=join(bridge,'extension','manifest.json');
  await writeFile(existingManifest,JSON.stringify({manifest_version:3,name:'Agent OS Cloud Publisher',key:Buffer.from('existing-public-key').toString('base64'),version:'1.0.0'}));
  await writeFile(join(bridge,'native.mjs'),'original native bytes');
  await writeFile(join(bridge,'binding.json'),'original binding bytes');
  const config={bridge,stateDirectory,existingManifest,setupUrl:task,sourceConfig:'same-private-config',reviewer:'peer',stopPath:join(stateDirectory,'STOP'),toolReviewFile:join(root,'tool-review.json')};
  const configPath=join(root,'config.json');await writeFile(configPath,JSON.stringify(config));
  const out=join(root,'package');await prepare(config,out);
  return {root,bridge,stateDirectory,config,configPath,out};
}

test('prepared extension preserves its existing identity and isolates the same service origin',async t=>{
  const f=await fixture(t),manifest=JSON.parse(await readFile(join(f.out,'extension','manifest.json')));
  assert.equal(manifest.key,JSON.parse(await readFile(f.config.existingManifest)).key);
  assert.deepEqual(manifest.permissions,['nativeMessaging']);
  assert.deepEqual(manifest.host_permissions,['https://chatgpt.com/*']);
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),'original native bytes');
  await assert.rejects(prepare({...f.config,setupUrl:'https://other.example/local/task'},join(f.root,'wrong')));
});

test('scheduled preview binds a quiet bootstrap and refuses a mutable or changed source',{
  skip:process.platform!=='win32'?'Windows scheduler and ACL APIs are platform-specific':false
},async t=>{
  const f=await fixture(t),source=join(f.root,'source'),entry=join(source,'scripts','cloud-publication','unattended');
  await mkdir(entry,{recursive:true});
  for(const file of ['install-windows.ps1','scheduler-guard.mjs'])await copyFile(new URL(file,import.meta.url),join(entry,file));
  await writeFile(join(entry,'cli.mjs'),'export async function main(){return {status:"idle"}}\n');
  const git=(...args)=>execFileSync('git',['-c','core.autocrlf=false','-c','commit.gpgsign=false',...args],{cwd:source,encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']});
  git('init');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture');git('checkout','--detach');
  // All scheduler commands are in-memory mocks; apply exercises real private files and ACLs only.
  const script=join(entry,'install-windows.ps1'),quote=x=>"'"+x.replaceAll("'","''")+"'";
  const mocks=`
    $script:fixtureTask=$null;
    function Save-FixtureTask { $script:fixtureTask|ConvertTo-Json -Depth 8|Set-Content -LiteralPath ${quote(join(f.root,'mock-task.json'))} }
    function Get-ScheduledTask {
      if($script:fixtureTask -and $script:fixtureTask.Settings.Enabled -and $global:failEnabledReadback){
        $wrong=$script:fixtureTask|ConvertTo-Json -Depth 8|ConvertFrom-Json;$wrong.Principal.RunLevel='Highest';return $wrong
      }
      return $script:fixtureTask
    }
    function Export-ScheduledTask { return ('<Task id="owned-fixture"><Settings><Enabled>'+([bool]$script:fixtureTask.Settings.Enabled).ToString().ToLowerInvariant()+'</Enabled></Settings></Task>') }
    function New-ScheduledTaskTrigger { return [pscustomobject]@{fixture=$true} }
    function New-ScheduledTaskSettingsSet { param([switch]$Disable); return [pscustomobject]@{Enabled=(-not $Disable)} }
    function New-ScheduledTaskAction { param($Execute,$Argument,$WorkingDirectory); return [pscustomobject]@{Execute=$Execute;Arguments=$Argument;WorkingDirectory=$WorkingDirectory} }
    function New-ScheduledTaskPrincipal { param($UserId,$LogonType,$RunLevel); return [pscustomobject]@{UserId=$UserId;LogonType=$LogonType;RunLevel=$RunLevel} }
    function Register-ScheduledTask { param($TaskName,$Action,$Trigger,$Settings,$Principal); $script:fixtureTask=[pscustomobject]@{Actions=@($Action);Principal=$Principal;Settings=$Settings};Save-FixtureTask }
    function Enable-ScheduledTask { $script:fixtureTask.Settings.Enabled=$true;Save-FixtureTask }
    function Disable-ScheduledTask { $script:fixtureTask.Settings.Enabled=$false;Save-FixtureTask }
  `;
  const run=(extra='',input=f,injection='')=>execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',mocks+';'+injection+'; & '+quote(script)+' -Config '+quote(input.configPath)+' -Package '+quote(input.out)+' -Schedule'+extra],{encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:4<<20,stdio:['pipe','pipe','pipe']});
  const preview=JSON.parse(run()),scheduled=preview.plan.scheduler;
  assert.equal(scheduled.binding.revision,git('rev-parse','HEAD').trim());
  assert.equal(scheduled.binding.leaves.length,3);
  assert.match(scheduled.arguments,/-WindowStyle Hidden -EncodedCommand /);
  assert.match(scheduled.executable,/powershell\.exe$/i);
  assert.equal(scheduled.binding.tools.node.hash.length,64);
  assert.equal(scheduled.inputHash.length,64);assert.match(scheduled.inputSddl,/D:P/);
  const inputBytes=JSON.stringify(scheduled.binding);
  assert.equal(createHash('sha256').update(inputBytes).digest('hex'),scheduled.inputHash);
  await writeFile(scheduled.input,inputBytes);
  const encoded=scheduled.arguments.split(' -EncodedCommand ')[1];
  const launch=()=>execFileSync(scheduled.executable,['-NoProfile','-NonInteractive','-EncodedCommand',encoded],
    {encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:2<<20,stdio:['pipe','pipe','pipe']});
  assert.equal(JSON.parse(launch()).status,'idle');
  const originalGuard=await readFile(join(entry,'scheduler-guard.mjs'));
  await writeFile(join(entry,'scheduler-guard.mjs'),'throw Error("unreviewed guard executed")');
  assert.throws(launch,/Scheduler bootstrap drift/);
  await writeFile(join(entry,'scheduler-guard.mjs'),originalGuard);
  await writeFile(join(entry,'cli.mjs'),'throw Error("changed source")');
  assert.throws(()=>run(),/clean detached scheduler source required/);
  git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','changed');
  const changed=JSON.parse(run());assert.notEqual(changed.digest,preview.digest);
  git('checkout','-b','mutable');assert.throws(()=>run(),/clean detached scheduler source required/);
  git('checkout','--detach');
  // A post-enable assertion failure must retain exact recovery XML and retire the owned task disabled.
  const failed=await fixture(t),failedPreview=JSON.parse(run('',failed));
  await writeFile(failed.config.toolReviewFile,JSON.stringify({decision:'ACCEPT',independent:true,reviewer:'peer',planDigest:failedPreview.digest}));
  assert.throws(()=>run(' -Apply -PlanDigest '+quote(failedPreview.digest),failed,'$global:failEnabledReadback=$true'),/Scheduler readback failed/);
  assert.equal(JSON.parse(await readFile(join(f.root,'mock-task.json'))).Settings.Enabled,false);
  const failureBackup=join(failed.stateDirectory,(await readdir(failed.stateDirectory)).find(x=>x.startsWith('installation-')));
  assert.match(await readFile(join(failureBackup,'scheduled-task.registered.xml'),'utf8'),/<Enabled>false/);
  assert.match(await readFile(join(failureBackup,'scheduled-task.enabled.xml'),'utf8'),/<Enabled>true/);
  assert.match(await readFile(join(failureBackup,'scheduled-task.xml'),'utf8'),/<Enabled>false/);
  assert.equal(JSON.parse(await readFile(join(failureBackup,'scheduler-recovery.json'))).status,'owned-task-disabled');
  // This reaches the second guard capture under writer.lock after package-entry enumeration.
  await writeFile(f.config.toolReviewFile,JSON.stringify({decision:'ACCEPT',independent:true,reviewer:'peer',planDigest:changed.digest}));
  const applied=JSON.parse(run(' -Apply -PlanDigest '+quote(changed.digest)));
  assert.equal(applied.ok,true);assert.equal(applied.scheduled,true);
  const savedPlan=JSON.parse(await readFile(join(applied.backup,'plan.json')));
  assert.equal(savedPlan.scheduler.workingDirectory,source);
  assert.equal(savedPlan.scheduler.binding.source,source);
  assert.match(await readFile(join(applied.backup,'scheduled-task.xml'),'utf8'),/<Enabled>true/);
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),await readFile(join(f.out,'native.mjs'),'utf8'));
  await assert.rejects(readFile(join(f.stateDirectory,'writer.lock')),{code:'ENOENT'});
});

test('Windows installer previews and applies only reviewed hashes in an owned temporary bridge',{
  skip:process.platform!=='win32'?'Windows scheduler and ACL APIs are platform-specific':false
},async t=>{
  const f=await fixture(t),script=fileURLToPath(new URL('install-windows.ps1',import.meta.url));
  const args=['-NoProfile','-NonInteractive','-File',script,'-Config',f.configPath,'-Package',f.out];
  const run=more=>execFileSync('pwsh',args.concat(more),{encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:2<<20,stdio:['pipe','pipe','pipe']});
  const preview=JSON.parse(run([]));
  assert.equal(preview.plan.schedule,false);
  assert.equal(preview.plan.scheduler,null);
  await writeFile(f.config.toolReviewFile,JSON.stringify({decision:'ACCEPT',independent:true,reviewer:'peer',planDigest:preview.digest}));
  assert.throws(()=>run(['-Apply','-PlanDigest','wrong']));
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),'original native bytes');
  const applied=JSON.parse(run(['-Apply','-PlanDigest',preview.digest]));
  assert.equal(applied.ok,true);
  assert.equal(applied.scheduled,false);
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),await readFile(join(f.out,'native.mjs'),'utf8'));
  assert.equal(await readFile(join(applied.backup,'native.mjs'),'utf8'),'original native bytes');
  await assert.rejects(readFile(join(f.stateDirectory,'writer.lock')),e=>e.code==='ENOENT');
  const restore=fileURLToPath(new URL('restore-windows.ps1',import.meta.url));
  const restored=JSON.parse(execFileSync('pwsh',['-NoProfile','-NonInteractive','-File',restore,'-Backup',applied.backup,'-PlanDigest',preview.digest,'-Apply'],{encoding:'utf8',windowsHide:true,timeout:60000,stdio:['pipe','pipe','pipe']}));
  assert.equal(restored.ok,true);
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),'original native bytes');
  assert.equal(await readFile(join(f.bridge,'binding.json'),'utf8'),'original binding bytes');
  // Original content does not authorize accepting a third permission state.
  const native=join(f.bridge,'native.mjs'),quote=x=>"'"+x.replaceAll("'","''")+"'";
  const changeAcl="$p="+quote(native)+";$a=Get-Acl -LiteralPath $p;$r=New-Object Security.AccessControl.FileSystemAccessRule([Security.Principal.WindowsIdentity]::GetCurrent().Name,'Read','Allow');$a.AddAccessRule($r);Set-Acl -LiteralPath $p -AclObject $a";
  execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',changeAcl],{windowsHide:true,stdio:'pipe'});
  try{
    assert.throws(()=>execFileSync('pwsh',['-NoProfile','-NonInteractive','-File',restore,'-Backup',applied.backup,'-PlanDigest',preview.digest,'-Apply'],{windowsHide:true,stdio:'pipe'}),/Unknown live permissions/);
  }finally{
    const sddl=preview.plan.entries.find(x=>x.path==='native.mjs').sddl;
    execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',"$p="+quote(native)+";$a=Get-Acl -LiteralPath $p;$a.SetSecurityDescriptorSddlForm("+quote(sddl)+");Set-Acl -LiteralPath $p -AclObject $a"],{windowsHide:true,stdio:'pipe'});
  }
});

test('partial file-copy failure restores changed prior leaves while tolerating only absent new leaves',{
  skip:process.platform!=='win32'?'Windows ACL APIs are platform-specific':false
},async t=>{
  const f=await fixture(t),quote=x=>"'"+x.replaceAll("'","''")+"'";
  const installer=fileURLToPath(new URL('install-windows.ps1',import.meta.url));
  const command='& '+quote(installer)+' -Config '+quote(f.configPath)+' -Package '+quote(f.out);
  const run=code=>execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',code],{encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:4<<20,stdio:['pipe','pipe','pipe']});
  const preview=JSON.parse(run(command));
  await writeFile(f.config.toolReviewFile,JSON.stringify({decision:'ACCEPT',independent:true,reviewer:'peer',planDigest:preview.digest}));
  const injection="function Copy-Item { param($LiteralPath,$Destination); if($Destination -match '[\\\\/]extension[\\\\/]target\\.js$'){throw 'Injected target copy failure'}; Microsoft.PowerShell.Management\\Copy-Item -LiteralPath $LiteralPath -Destination $Destination }; ";
  assert.throws(()=>run(injection+command+' -Apply -PlanDigest '+quote(preview.digest)),/Injected target copy failure/);
  const backup=join(f.stateDirectory,(await readdir(f.stateDirectory)).find(x=>x.startsWith('installation-')));
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),await readFile(join(f.out,'native.mjs'),'utf8'));
  assert.equal(await readFile(join(f.bridge,'binding.json'),'utf8'),await readFile(join(f.out,'binding.json'),'utf8'));
  const missing=join(f.bridge,'extension','target.js');await assert.rejects(readFile(missing),{code:'ENOENT'});
  const restore=fileURLToPath(new URL('restore-windows.ps1',import.meta.url));
  const restoreCommand='& '+quote(restore)+' -Backup '+quote(backup)+' -PlanDigest '+quote(preview.digest)+' -Apply';
  await writeFile(missing,'unknown third value');
  assert.throws(()=>run(restoreCommand),/Unknown live value must be preserved/);
  assert.equal(await readFile(missing,'utf8'),'unknown third value');
  await rm(missing);
  assert.equal(JSON.parse(run(restoreCommand)).ok,true);
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),'original native bytes');
  assert.equal(await readFile(join(f.bridge,'binding.json'),'utf8'),'original binding bytes');
  await assert.rejects(readFile(missing),{code:'ENOENT'});
  await assert.rejects(readFile(join(f.stateDirectory,'writer.lock')),{code:'ENOENT'});
});

test('rollback rechecks backup and live permissions under its writer lock before copying',{
  skip:process.platform!=='win32'?'Windows ACL APIs are platform-specific':false
},async t=>{
  const quote=x=>"'"+x.replaceAll("'","''")+"'";
  for(const mode of ['backup','permissions']){
    const f=await fixture(t),installer=fileURLToPath(new URL('install-windows.ps1',import.meta.url));
    const run=code=>execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',code],{encoding:'utf8',windowsHide:true,timeout:60000,stdio:['pipe','pipe','pipe']});
    const command='& '+quote(installer)+' -Config '+quote(f.configPath)+' -Package '+quote(f.out);
    const preview=JSON.parse(run(command));
    await writeFile(f.config.toolReviewFile,JSON.stringify({decision:'ACCEPT',independent:true,reviewer:'peer',planDigest:preview.digest}));
    const applied=JSON.parse(run(command+' -Apply -PlanDigest '+quote(preview.digest)));
    const target=join(f.bridge,'native.mjs'),backup=join(applied.backup,'native.mjs');
    const mutate=mode==='backup'?"[IO.File]::WriteAllText("+quote(backup)+",'changed original backup')":
      "$a=Get-Acl -LiteralPath "+quote(target)+";$r=New-Object Security.AccessControl.FileSystemAccessRule([Security.Principal.WindowsIdentity]::GetCurrent().Name,'Read','Allow');$a.AddAccessRule($r);Set-Acl -LiteralPath "+quote(target)+" -AclObject $a";
    const injection="function Get-FileHash { param($LiteralPath); if(-not $script:injected -and $LiteralPath -eq "+quote(f.configPath)+" -and (Test-Path -LiteralPath "+quote(join(f.stateDirectory,'writer.lock'))+")){ $script:injected=$true; "+mutate+" }; Microsoft.PowerShell.Utility\\Get-FileHash -LiteralPath $LiteralPath }; ";
    const restore=fileURLToPath(new URL('restore-windows.ps1',import.meta.url));
    assert.throws(()=>run(injection+'& '+quote(restore)+' -Backup '+quote(applied.backup)+' -PlanDigest '+quote(preview.digest)+' -Apply'),mode==='backup'?/Backup bytes changed/:/Unknown live permissions/);
    assert.equal(await readFile(target,'utf8'),await readFile(join(f.out,'native.mjs'),'utf8'));
    await assert.rejects(readFile(join(f.stateDirectory,'writer.lock')),{code:'ENOENT'});
  }
});

test('rollback refuses an unapproved task change during disable before touching files',{
  skip:process.platform!=='win32'?'Windows scheduler XML API is platform-specific':false
},async t=>{
  const f=await fixture(t),quote=x=>"'"+x.replaceAll("'","''")+"'";
  const run=code=>execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',code],{encoding:'utf8',windowsHide:true,timeout:60000,stdio:['pipe','pipe','pipe']});
  const command='& '+quote(fileURLToPath(new URL('install-windows.ps1',import.meta.url)))+' -Config '+quote(f.configPath)+' -Package '+quote(f.out);
  const preview=JSON.parse(run(command));await writeFile(f.config.toolReviewFile,JSON.stringify({decision:'ACCEPT',independent:true,reviewer:'peer',planDigest:preview.digest}));
  const applied=JSON.parse(run(command+' -Apply -PlanDigest '+quote(preview.digest)));
  const xml='<Task id="owned"><Settings><Enabled>true</Enabled></Settings></Task>';
  await writeFile(join(applied.backup,'scheduled-task.xml'),xml);
  const mocks='$global:fixtureRestoreXml='+quote(xml)+';function Export-ScheduledTask {$global:fixtureRestoreXml};function Disable-ScheduledTask {$global:fixtureRestoreXml=\'<Task id="foreign"><Settings><Enabled>false</Enabled></Settings></Task>\'};function Unregister-ScheduledTask {throw "Must not unregister"};';
  const restore=fileURLToPath(new URL('restore-windows.ps1',import.meta.url));
  assert.throws(()=>run(mocks+'& '+quote(restore)+' -Backup '+quote(applied.backup)+' -PlanDigest '+quote(preview.digest)+' -Apply'),/Disabled scheduler differs from approved XML/);
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),await readFile(join(f.out,'native.mjs'),'utf8'));
});
