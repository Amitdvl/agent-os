import {spawnSync} from 'node:child_process';
import {readFile, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';

export function checkShell(stdout, revision) {
  const lines = stdout.trimEnd().split(/\r?\n/);
  if (lines[0] !== revision || lines.at(-1) !== revision ||
      lines[1] !== '/workspace/agent-os/bin/agent-os' || !/^v\d+\.\d+\.\d+$/.test(lines[2]) ||
      Number(lines[2].split('.')[0].slice(1)) < 20 || lines[3] !== 'help=0')
    throw Error('Cloud shell identity or help failed');
  const result = JSON.parse(lines.slice(4,-1).join('\n'));
  const {cases,mode,version} = result.report;
  if (mode !== 'measured' || version !== 1 || !Array.isArray(cases) || cases.length !== 4 ||
    !['code','research','action','handoff'].every(id => {
      const row = cases.find(c => c.id === id);
      return ['baseline','candidate'].every(k => row?.runs?.[k]?.accepted === true &&
        Array.isArray(row.runs[k].failures) && row.runs[k].failures.length === 0);
    })) throw Error('Cloud trial failure');
  return {node:lines[2],arms:8,result};
}

export async function freshShell({revision,evidence,sshConfig,setupSshAlias}) {
  if (!/^[a-f0-9]{40}$/.test(revision) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]+$/.test(setupSshAlias))
    throw Error('Invalid Cloud target');
  const stage = (await readFile(new URL('./stage.sh',import.meta.url),'utf8')).replace(/\r/g,'');
  const input = stage + '\n' + [
    'export PATH="$PWD/bin:/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin:$PATH"',
    'command -v agent-os','node -v','agent-os context help >/dev/null','echo help=0',
    'agent-os context trials','echo',stage
  ].join('\n');
  const run = spawnSync('ssh',['-F',sshConfig,'-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
    '-o','ConnectTimeout=10',setupSshAlias,'bash','--noprofile','--norc','-s','--',revision,'check',revision],
    {input,encoding:'utf8',timeout:90000,windowsHide:true});
  const file = resolve(evidence,revision+'-shell-'+randomUUID()+'.json');
  await writeFile(file,JSON.stringify({revision,at:new Date().toISOString(),exit:run.status,
    stdout:run.stdout,stderr:run.stderr,error:run.error?.code}),{flag:'wx',mode:0o600,flush:true});
  if(run.status!==0) throw Error('Cloud shell failed. See private receipt '+file);
  const {node,arms} = checkShell(run.stdout, revision);
  return {file,node,arms};
}
