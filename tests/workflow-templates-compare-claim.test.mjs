import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, realpathSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareClaim } from '../scripts/workflow-templates/compare-claim.mjs';

const cli = fileURLToPath(new URL('../bootstrap/cli.mjs',import.meta.url));
const digest = p => createHash('sha256').update(readFileSync(p)).digest('hex');

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(),'pre-open-')));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const project = join(root,'project');
  mkdirSync(project);
  const git = (...args) => execFileSync('git',args,{cwd:project,encoding:'utf8'}).trim();
  git('init','-q');
  git('config','user.name','Fixture');
  git('config','user.email','fixture@example.invalid');
  git('config','commit.gpgsign','false');
  const commit = name => {
    writeFileSync(join(project,'source'),name);
    git('add','source');
    git('commit','-qm',name);
    return git('rev-parse','HEAD');
  };
  const prerequisite = commit('prerequisite'), base = commit('adoption');
  const common = {owner:'producer',base,paths:['src/new.js','docs/guide.md'],kinds:['code','render'],prerequisites:[prerequisite]};
  const grant = {...common,project,required:['focused','consumer','browser','reference','syntax'],
    gateRules:{code:['focused','consumer'],render:['browser','reference']}};
  const proposal = {...common,extra:['syntax']};
  const g = join(root,'grant.json'), p = join(root,'proposal.json');
  const args = (change={},grantChange={}) => {
    writeFileSync(g,JSON.stringify({...grant,...grantChange}));
    writeFileSync(p,JSON.stringify({...proposal,...change}));
    return ['--project',project,'--grant',g,'--grant-sha256',digest(g),'--proposal',p];
  };
  return {project,git,commit,base,prerequisite,grant,proposal,g,p,args};
}

test('installed command shape compares an exact extra gate without altering Git, draft inputs or ledger', t=>{
  const {project,args,base,g,p,grant} = fixture(t);
  const ledger = join(project,'.git','worker-flow');
  mkdirSync(ledger);
  const db = join(ledger,'work.sqlite');
  writeFileSync(db,'opaque sentinel');
  const options = args({paths:grant.paths.toReversed()});
  const pins = () => [db,g,p,join(project,'.git','index'),join(project,'source')].map(digest);
  const before = pins();
  const run = (...extra) => spawnSync(process.execPath,[cli,'templates','compare-claim',...options,...extra],
    {cwd:project,encoding:'utf8'});
  const result = run();
  assert.equal(result.status,0,result.stderr);
  const value = JSON.parse(result.stdout);
  assert.equal(value.matches,true);
  assert.equal(value.applied,false);
  assert.equal(value.head,base);
  assert.deepEqual(value.required,grant.required.toSorted());
  assert.equal(value.grantHash,digest(g));
  assert.equal(value.proposalHash,digest(p));
  assert.equal(run('--apply').status,1);
  assert.deepEqual(pins(),before);
});

test('refuses an early base, changed owner, expanded scope and omitted syntax in one result',t=>{
  const f = fixture(t);
  assert.throws(()=>compareClaim(f.args({owner:'peer',base:f.prerequisite,paths:['src/'],extra:[],prerequisites:[]})),
    /owner, base, paths, prerequisites, missing gate syntax/);
  assert.throws(()=>compareClaim(f.args({kinds:['code'],extra:['syntax','extra']})),/kinds.*missing gate browser.*unexpected gate extra/);
  const future = f.commit('future');
  f.git('switch','--quiet','--detach',f.base);
  const absent = {prerequisites:[future]};
  assert.throws(()=>compareClaim(f.args(absent,absent)),/missing prerequisite/);
});

test('refuses changes to the pinned grant, ambiguous input, wrong checkout and stale HEAD',t=>{
  const f = fixture(t);
  const opts = f.args();
  writeFileSync(f.g,JSON.stringify({...f.grant,owner:'other'}));
  assert.throws(()=>compareClaim(opts),/grant digest/);
  f.args();
  writeFileSync(f.p,'{"owner":"other",'+JSON.stringify(f.proposal).slice(1));
  assert.throws(()=>compareClaim(opts),/duplicate keys/);
  for (const path of ['../outside','src/.git/config','/other','src//f','x\\y']) {
    assert.throws(()=>compareClaim(f.args({paths:[path]})),/invalid claim/);
  }
  assert.throws(()=>compareClaim(f.args({},{project:join(f.project,'other')})),/wrong checkout/);
  f.commit('new checkout state');
  assert.throws(()=>compareClaim(f.args()),/HEAD/);
});

test('refuses untracked, staged or modified material without clearing it',t=>{
  const f = fixture(t);
  const path = join(f.project,'draft');
  writeFileSync(path,'draft');
  for (const stage of [false,true]) {
    if (stage) f.git('add','draft');
    assert.throws(()=>compareClaim(f.args()),/dirty checkout/);
    assert.equal(readFileSync(path,'utf8'),'draft');
  }
  f.git('commit','-qm','land draft');
  writeFileSync(path,'modified');
  assert.throws(()=>compareClaim(f.args()),/dirty checkout/);
  assert.equal(readFileSync(path,'utf8'),'modified');
});
