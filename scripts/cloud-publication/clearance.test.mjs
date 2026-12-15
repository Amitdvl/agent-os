import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { clearanceFor } from './clearance.mjs';

test('bind the coordinator decision to the plan, review and exact SSH config', async t => {
  const root = await mkdtemp(join(tmpdir(), 'clearance-'));
  const evidence = join(root, 'evidence');
  const bridge = join(root, 'bridge');
  await mkdir(evidence);
  await mkdir(bridge);
  t.after(() => rm(root, { recursive: true }));
  const plan = { revision: 'a'.repeat(40), previous: 'b'.repeat(40),
    sourceConfig: 'saved', priorVersion: 'prior', editUrl: 'edit', bridge, setupSshAlias: 'test' };
  const ssh = join(evidence, 'profile');
  const review = join(evidence, plan.revision + '-review.json');
  const hash = s => createHash('sha256').update(s).digest('hex');
  const read = () => clearanceFor({ ...plan, evidence }, ssh);
  const base = {editUrl:plan.editUrl, observedAt:Date.now(), structuredContent:{
    environment_id:'env',spec_revision:1,observed_spec_revision:1,connectivity:'connected',failure:null,
    source_config_id:'saved',source_config_version_id:'prior',latest_published_config_version_id:'prior'}};
  const decide = delta => writeFile(join(evidence, 'current-release.json'), JSON.stringify({
    ...plan, base, decision: 'GO', sshSha256: hash('ssh'), reviewSha256: hash('{}'),
    safeToUpdate: true, private: true, branch: 'main', repository: 'Amitdvl/agent-os', expires: Date.now()+800000, ...delta }));
  await assert.rejects(read, { code: 'ENOENT' });
  await writeFile(ssh, 'ssh');
  await writeFile(review, '{}');
  await decide({});
  const initial = await read();
  const live = {...base, structuredContent:{...base.structuredContent,spec_revision:'2',observed_spec_revision:'2'}};
  await decide({base:live});
  await read();
  for (const value of ['',' ', '02','-1','2.0', '1e2',null]) {
    await decide({base:{...live,structuredContent:{...live.structuredContent,spec_revision:value,observed_spec_revision:value}}});
    await assert.rejects(read(),/observation/);
  }
  await decide({base:{...live,structuredContent:{...live.structuredContent,observed_spec_revision:2}}});
  await assert.rejects(read(),/observation/);
  for (const invalid of [null, {...base,observedAt:Date.now()-310000}, {...base,editUrl:'other'},
    {...base,structuredContent:{...base.structuredContent,source_config_version_id:'older'}},
    {...base,structuredContent:{...base.structuredContent,latest_published_config_version_id:'newer'}}]) {
    await decide({base:invalid});
    await assert.rejects(read(),/observation/);
  }
  await decide({expires:Date.now()+300000});
  await assert.rejects(read, /clearance/);
  await assert.rejects(clearanceFor({...plan,evidence},ssh,330000), /clearance/);
  await decide({});
  const other = join(root, 'other');
  await mkdir(other);
  await writeFile(join(other, 'current-release.json'), '{}');
  await assert.rejects(clearanceFor({...plan, evidence:other}, ssh), /Different clearance paths/);
  for (const key of [...Object.keys(plan), 'decision', 'private', 'safeToUpdate', 'repository', 'branch', 'expires']) {
    await decide({ [key]: 'HOLD' });
    await assert.rejects(read, /clearance/);
  }
  await decide({ generation: 2 });
  assert.notEqual(await read(), initial);
  await writeFile(ssh, 'changed');
  await assert.rejects(read, /clearance/);
  await writeFile(ssh, 'ssh');
  await writeFile(review, 'changed');
  await assert.rejects(read, /clearance/);
});
