import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { improvements } from "../scripts/workflow-templates/improvements.mjs";

const hash = text => createHash("sha256").update(text).digest("hex");
async function put(path, data) { await mkdir(join(path, ".."), { recursive: true }); await writeFile(path, data); }
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "workflow-improvement-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "source"), project = join(dir, "project");
  await mkdir(root); await mkdir(project);
  execFileSync("git", ["init", "-q", project]);
  const original = "export const ready = false;\n", target = ".agents/workflow/runner.mjs";
  const rootPath = "templates/workflows/example/1.0.0";
  const catalog = { version: 1, templates: [{ id: "example", name: "Example", latest: "1.0.0",
    versions: [{ version: "1.0.0", root: rootPath, defaults: {}, parameters: {}, components: ["core"],
      files: [{ source: "runner.mjs", target, component: "core" }] }] }] };
  await put(join(root, "manifest/workflow-templates.json"), JSON.stringify(catalog, null, 2) + "\n");
  await put(join(root, rootPath, "runner.mjs"), original);
  await put(join(project, target), original);
  await put(join(project, ".agent-os/templates.json"), JSON.stringify({ version: 1, adoptions: { example: {
    templateVersion: "1.0.0", files: { [target]: { source: "runner.mjs", component: "core", hash: hash(original) } }
  } } }));
  const run = (action, ...args) => improvements(root, [action, "--project", project, "--template", "example", ...args]);
  return { dir, root, project, target, catalog, original, run };
}
async function proposal(f, content = "export const ready = true;\n") {
  await put(join(f.project, f.target), content);
  const a = await f.run("assess", "--by", "author", "--classification", "general", "--reason", "Repair shared readiness");
  const payload = { schemaVersion: 1, version: "1.0.1", author: "author", classification: "general",
    reason: "Repair shared readiness", sanitized: true, releaseNotes: "Correct readiness", migration: "No configuration change",
    files: [{ source: "runner.mjs", content }] };
  const input = join(f.dir, "proposal.json");
  await put(input, JSON.stringify(payload));
  const p = await f.run("propose", "--assessment", a.id, "--input", input);
  return { a, p, payload, input };
}
async function reviewed(f) {
  const candidate = await proposal(f);
  for (const kind of ["regression", "compatibility"]) {
    await put(join(f.dir, kind + ".json"), JSON.stringify({ schemaVersion: 1, kind, candidate: candidate.p.id,
      payloadHash: candidate.p.payloadHash, exitCode: 0, command: ["node", "check.mjs"], scope: "Fixture behavior",
      checks: ["Before false, after true", "Existing consumers retained"] }));
  }
  await f.run("review", "--id", candidate.p.id, "--by", "peer", "--decision", "approve", "--note", "Checked the actual scope",
    "--regression", join(f.dir, "regression.json"), "--compatibility", join(f.dir, "compatibility.json"));
  return candidate;
}

test("change detection and assessment preserve only hashes and paths", async t => {
  const f = await fixture(t);
  assert.deepEqual((await f.run("check")).changed, []);
  await put(join(f.project, f.target), "private fixture content\n");
  const changed = await f.run("check");
  assert.equal(changed.assessmentRequired, true);
  assert.ok(!JSON.stringify(changed).includes("private fixture content"));
  const a = await f.run("assess", "--by", "author", "--classification", "project", "--reason", "Project configuration");
  assert.equal(a.status, "project-only");
  assert.equal((await f.run("check")).assessmentRequired, false);
  await assert.rejects(f.run("propose", "--assessment", a.id, "--input", join(f.dir, "missing")), /not a reusable/);
});

test("a changed adoption after assessment cannot be proposed", async t => {
  const f = await fixture(t), { a, input } = await proposal(f);
  await put(join(f.project, f.target), "export const ready = 2;\n");
  await assert.rejects(f.run("propose", "--assessment", a.id, "--input", input), /changed after assessment/);
  assert.equal((await f.run("check")).assessmentRequired, true);
});

test("an older adopter cannot replace a newer upstream release", async t => {
  const f = await fixture(t), { a, input } = await proposal(f);
  f.catalog.templates[0].latest = "1.0.2";
  f.catalog.templates[0].versions.push({ ...f.catalog.templates[0].versions[0], version: "1.0.2" });
  await put(join(f.root, "manifest/workflow-templates.json"), JSON.stringify(f.catalog));
  await assert.rejects(f.run("propose", "--assessment", a.id, "--input", input), /latest template/);
});

test("portable proposal rejects paths, secrets and colliding targets", async t => {
  const f = await fixture(t), { a, payload, input } = await proposal(f);
  const credential = 'const ' + ['api', 'key'].join('_') + ' = "' + ['real', 'secret', 'value'].join('-') + '";';
  for (const content of ['const path = "C:\\\\Users\\\\private\\\\data";', credential]) {
    payload.files[0].content = content;
    await put(input, JSON.stringify(payload));
    await assert.rejects(f.run("propose", "--assessment", a.id, "--input", input), /Private absolute|credential/);
  }
  payload.files = [{ source: "../escape", content: "safe" }];
  await put(input, JSON.stringify(payload));
  await assert.rejects(f.run("propose", "--assessment", a.id, "--input", input), /safe relative/);
  payload.files = [{ source: "other.mjs", target: f.target, component: "core", content: "safe" }];
  await put(input, JSON.stringify(payload));
  await assert.rejects(f.run("propose", "--assessment", a.id, "--input", input), /Duplicate or overlapping project target/);
  for (const target of ['.agent-os', '.agent-os/templates.json', '.agent-os/templates.json/child',
    '.agent-os/templates-state/records', f.target + '/child']) {
    payload.files = [{ source: 'addition.mjs', target, component: 'core', content: 'safe' }];
    await put(input, JSON.stringify(payload));
    await assert.rejects(f.run("propose", "--assessment", a.id, "--input", input), /own state|overlapping/);
  }
});

test("monitored legacy files produce hash-only assessments without adoption ownership", async t => {
  const f = await fixture(t), target = 'tools/existing-runtime.py';
  await put(join(f.project, target), 'original legacy bytes');
  const bindingPath = join(f.project, '.agent-os/templates.json');
  const binding = JSON.parse(await readFile(bindingPath));
  binding.adoptions.example.watches = [{ path: target, source: 'runner.mjs', hash: hash('original legacy bytes') }];
  await put(bindingPath, JSON.stringify(binding));
  assert.deepEqual((await f.run('check')).changed, []);
  await put(join(f.project, target), 'private changed legacy behavior');
  const change = await f.run('check');
  assert.equal(change.assessmentRequired, true);
  assert.equal(change.changed[0].kind, 'watched');
  assert.equal(change.changed[0].source, 'runner.mjs');
  assert.equal(change.changed[0].target, target);
  assert.equal(JSON.stringify(change).includes('private changed legacy behavior'), false);
  assert.equal(Object.hasOwn(binding.adoptions.example.files, target), false);
  await f.run('assess', '--by', 'author', '--classification', 'adapter', '--reason', 'Review portable behavior');
  assert.equal((await f.run('check')).assessmentRequired, false);
  assert.equal(await readFile(join(f.project, target), 'utf8'), 'private changed legacy behavior');
});

test("review is independent and binds actual scoped evidence", async t => {
  const f = await fixture(t), { p } = await proposal(f);
  await assert.rejects(f.run("review", "--id", p.id, "--by", "author", "--decision", "approve", "--note", "self"), /Independent/);
  await put(join(f.dir, "false.json"), JSON.stringify({ schemaVersion: 1, exitCode: 0 }));
  await assert.rejects(f.run("review", "--id", p.id, "--by", "peer", "--decision", "approve", "--note", "No scope",
    "--regression", join(f.dir, "false.json"), "--compatibility", join(f.dir, "false.json")), /Evidence must bind/);
  await f.run("review", "--id", p.id, "--by", "peer", "--decision", "return", "--note", "Need a stronger regression");
  assert.equal((await f.run("check")).proposals[0].status, "returned");
  await assert.rejects(f.run("promote", "--id", p.id), /approved review/);
});

test("reviewed promotion is digest-bound, immutable and versioned", async t => {
  const f = await fixture(t), { p } = await reviewed(f);
  const plan = await f.run("promote", "--id", p.id);
  await assert.rejects(f.run("promote", "--id", p.id, "--apply", "--plan-digest", "bad"), /plan changed/);
  const result = await f.run("promote", "--id", p.id, "--apply", "--plan-digest", plan.planDigest);
  assert.equal(result.status, "promoted");
  const manifest = JSON.parse(await readFile(join(f.root, "manifest/workflow-templates.json")));
  assert.equal(manifest.templates[0].latest, "1.0.1");
  assert.equal(manifest.templates[0].versions.length, 2);
  assert.equal(await readFile(join(f.root, "templates/workflows/example/1.0.0/runner.mjs"), "utf8"), f.original);
  assert.equal(await readFile(join(f.root, "templates/workflows/example/1.0.1/runner.mjs"), "utf8"), "export const ready = true;\n");
  await assert.rejects(f.run("promote", "--id", p.id, "--apply", "--plan-digest", plan.planDigest), /approved review/);
});

test("changed evidence or source refuses a reviewed promotion", async t => {
  const f = await fixture(t), { p } = await reviewed(f);
  await put(join(f.dir, "regression.json"), "changed");
  await assert.rejects(f.run("promote", "--id", p.id), /Review evidence changed/);
  const another = await fixture(t), q = await reviewed(another);
  await put(join(another.root, "templates/workflows/example/1.0.0/runner.mjs"), "changed");
  await assert.rejects(another.run("promote", "--id", q.p.id), /Template source changed/);
});

test("catalog edits invalidate proposal and parallel source lock fails closed", async t => {
  const f = await fixture(t), { p } = await reviewed(f);
  const lockPath = join(f.root, "manifest/.workflow-template-promotion-lock");
  await mkdir(lockPath);
  await assert.rejects(f.run("promote", "--id", p.id), /EEXIST/);
  await rm(lockPath, { recursive: true });
  f.catalog.templates[0].description = "changed after review";
  await put(join(f.root, "manifest/workflow-templates.json"), JSON.stringify(f.catalog));
  await assert.rejects(f.run("promote", "--id", p.id), /Catalog changed/);
});

test("rejected and superseded candidates remain explicitly visible", async t => {
  const f = await fixture(t), first = await proposal(f), second = await proposal(f);
  await f.run("supersede", "--id", first.p.id, "--other", second.p.id, "--by", "author", "--note", "Corrected proposal");
  await f.run("review", "--id", second.p.id, "--by", "peer", "--decision", "reject", "--note", "Project-specific condition");
  const states = (await f.run("check")).proposals.map(p => p.status).sort();
  assert.deepEqual(states, ["rejected", "superseded"]);
});

test("different adopters cannot lose a concurrent catalog promotion", async t => {
  const f = await fixture(t), first = await reviewed(f);
  const secondProject = join(f.dir, "second-project");
  await mkdir(secondProject);
  execFileSync("git", ["init", "-q", secondProject]);
  await put(join(secondProject, f.target), f.original);
  await put(join(secondProject, ".agent-os/templates.json"), await readFile(join(f.project, ".agent-os/templates.json")));
  const g = { ...f, dir: join(f.dir, "second-evidence"), project: secondProject,
    run: (action, ...args) => improvements(f.root, [action, "--project", secondProject, "--template", "example", ...args]) };
  const second = await reviewed(g);
  const a = await f.run("promote", "--id", first.p.id), b = await g.run("promote", "--id", second.p.id);
  const results = await Promise.allSettled([
    f.run("promote", "--id", first.p.id, "--apply", "--plan-digest", a.planDigest),
    g.run("promote", "--id", second.p.id, "--apply", "--plan-digest", b.planDigest),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  const final = JSON.parse(await readFile(join(f.root, "manifest/workflow-templates.json")));
  assert.equal(final.templates[0].versions.length, 2);
});

test("interrupted promotion resumes only its exact complete package and journal", async t => {
  const f = await fixture(t), { p } = await reviewed(f);
  const plan = await f.run("promote", "--id", p.id);
  const originalCatalog = await readFile(join(f.root, "manifest/workflow-templates.json"));
  await f.run("promote", "--id", p.id, "--apply", "--plan-digest", plan.planDigest);
  const store = join(f.project, ".git/agent-os-template-improvements");
  const path = join(store, p.id + ".candidate.json");
  const candidate = JSON.parse(await readFile(path));
  candidate.status = "promoting";
  await put(path, JSON.stringify(candidate));
  await put(join(f.root, "manifest/workflow-templates.json"), originalCatalog);
  assert.equal((await f.run("promote", "--id", p.id, "--apply", "--plan-digest", plan.planDigest)).status, "promoted");
  candidate.status = "promoting";
  await put(path, JSON.stringify(candidate));
  await put(join(f.root, "templates/workflows/example/1.0.1/runner.mjs"), "partial or changed");
  await assert.rejects(f.run("promote", "--id", p.id, "--apply", "--plan-digest", plan.planDigest), /incomplete or changed/);
});

async function incident(f, extra = {}) {
  const input = join(f.dir, 'incident.json');
  const data = { schemaVersion: 1, id: 'readiness-behavior', reason: 'A deferred request was acknowledged but never fulfilled',
    applicability: 'Workflows with explicit request owners', sourceRefs: [{ path: f.target, hash: hash(f.original) }],
    owner: 'author', next: 'Prepare a portable request fulfillment correction', ...extra };
  await put(input, JSON.stringify(data));
  return { input, data };
}

test('behavior-only incident follows existing assessment and reviewed immutable promotion without file drift', async t => {
  const f = await fixture(t), intake = await incident(f);
  const args = ['--by','author','--classification','general','--incident',intake.input];
  const a = await f.run('assess', ...args);
  assert.deepEqual(a.changed, []); assert.equal(a.owner, 'author'); assert.equal(a.incident.id, intake.data.id);
  assert.equal((await f.run('assess', ...args)).id, a.id);
  const payload = { schemaVersion: 1, version: '1.0.1', author: 'author', classification: 'general',
    reason: 'Correct request fulfillment', sanitized: true, releaseNotes: 'Require evidence of fulfillment', migration: 'Existing choices remain local',
    files: [{ source: 'runner.mjs', content: 'export const ready = true;\n' }] };
  const input = join(f.dir, 'proposal.json'); await put(input, JSON.stringify(payload));
  const p = await f.run('propose', '--assessment', a.id, '--input', input);
  for (const kind of ['regression','compatibility']) await put(join(f.dir, kind + '.json'), JSON.stringify({ schemaVersion: 1,
    kind, candidate: p.id, payloadHash: p.payloadHash, exitCode: 0, command: ['node','fixture-check'], scope: 'Request protocol fixture', checks: ['Preserved request ownership'] }));
  await f.run('review','--id',p.id,'--by','peer','--decision','approve','--note','Reviewed corrected protocol',
    '--regression',join(f.dir,'regression.json'),'--compatibility',join(f.dir,'compatibility.json'));
  const plan = await f.run('promote','--id',p.id);
  await f.run('promote','--id',p.id,'--apply','--plan-digest',plan.planDigest);
  assert.equal(await readFile(join(f.project, f.target), 'utf8'), f.original);
  const published = await readFile(join(f.root,'manifest/workflow-templates.json'),'utf8');
  assert.equal(JSON.parse(published).templates[0].latest, '1.0.1');
  assert.equal(published.includes(intake.data.reason), false); assert.equal(published.includes('sourceRefs'), false);
  assert.equal((await f.run('check')).assessments.find(item=>item.id===a.id).status, 'promoted');
});

test('incident intake refuses raw fields, private metadata, stale references and reused identity', async t => {
  const f = await fixture(t);
  for (const extra of [{ conversation: 'raw text' }, { reason: 'C:/Users/private/session' },
    { sourceRefs: [{ path: '../outside', hash: hash('x') }] }, { sourceRefs: [{ path: f.target, hash: hash('stale') }] }]) {
    const intake = await incident(f,extra);
    await assert.rejects(f.run('assess','--by','author','--classification','general','--incident',intake.input), /Invalid sanitized|Private absolute|safe relative|source changed/);
  }
  const intake = await incident(f);
  await assert.rejects(f.run('assess','--by','other','--classification','general','--incident',intake.input), /owner must match/);
  await f.run('assess','--by','author','--classification','uncertain','--incident',intake.input);
  await incident(f, { next: 'Different disposition' });
  await assert.rejects(f.run('assess','--by','author','--classification','uncertain','--incident',intake.input), /identity already assessed/);
});

test('behavioral assessment and proposal keep source and incident freshness bound through review', async t => {
  const f = await fixture(t), intake = await incident(f);
  const a = await f.run('assess','--by','author','--classification','general','--incident',intake.input);
  const payload = { schemaVersion:1,version:'1.0.1',author:'author',classification:'general',reason:'Correct request handling',
    sanitized:true,releaseNotes:'Request handling correction',migration:'No expanded authority',files:[{source:'runner.mjs',content:'export const ready = true;\n'}] };
  const input=join(f.dir,'payload.json'); await put(input,JSON.stringify(payload));
  const p=await f.run('propose','--assessment',a.id,'--input',input);
  await put(intake.input,JSON.stringify({...intake.data,next:'Changed after proposal'}));
  await assert.rejects(f.run('review','--id',p.id,'--by','peer','--decision','return','--note','Stale intake'), /changed after assessment/);
  await put(intake.input,JSON.stringify(intake.data)); await put(join(f.project,f.target),'changed source');
  await assert.rejects(f.run('review','--id',p.id,'--by','peer','--decision','return','--note','Stale source'), /source changed/);
});

test('semantic proposals require declared impact and major version for changed operating contract', async t => {
  const f=await fixture(t), contract={version:1,facets:['authority','acceptance'],sources:['runner.mjs']};
  f.catalog.templates[0].versions[0].semanticContract=contract;
  await put(join(f.root,'manifest/workflow-templates.json'),JSON.stringify(f.catalog));
  await put(join(f.project,f.target),'export const ready = true;\n');
  const a=await f.run('assess','--by','author','--classification','general','--reason','Portable correction');
  const payload={schemaVersion:1,version:'1.0.1',author:'author',classification:'general',reason:'Portable correction',
    sanitized:true,releaseNotes:'Correct readiness',migration:'Keep local choices',files:[{source:'runner.mjs',content:'export const ready = true;\n'}]};
  const input=join(f.dir,'proposal.json'); await put(input,JSON.stringify(payload));
  await assert.rejects(f.run('propose','--assessment',a.id,'--input',input),/Declare semanticImpact/);
  payload.semanticImpact='major'; await put(input,JSON.stringify(payload));
  await assert.rejects(f.run('propose','--assessment',a.id,'--input',input),/Major semantic impact/);
  payload.semanticImpact='compatible'; payload.semanticContract={...contract,facets:['authority','acceptance','staffing']}; await put(input,JSON.stringify(payload));
  await assert.rejects(f.run('propose','--assessment',a.id,'--input',input),/new major/);
  payload.version='2.0.0'; payload.semanticImpact='major'; await put(input,JSON.stringify(payload));
  assert.equal((await f.run('propose','--assessment',a.id,'--input',input)).version,'2.0.0');
});
