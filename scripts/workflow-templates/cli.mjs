import { readFile, lstat, realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { lifecycle, loadCatalog } from './lifecycle.mjs';
import { improvements } from './improvements.mjs';
import { enroll, syncEnrolled, enrollmentDisposition } from './enrolled.mjs';
import { operations } from './operations.mjs';

const HELP = {
  name: 'Agent OS Templates',
  commands: {
    list: 'List named workflow templates',
    inspect: '--template ID',
    recommend: '--project ABSOLUTE [--need WORDS]',
    plan: '--project ABSOLUTE [--config JSON] [--components core,examples] [--channel pinned|compatible]',
    adopt: '--project ABSOLUTE --apply --plan-digest HASH',
    status: '--project ABSOLUTE',
    update: '--project ABSOLUTE [--version X.Y.Z] [--apply --plan-digest HASH]',
    sync: '--project ABSOLUTE [--apply]',
    'sync-enrolled': '[--apply] [--state-home PRIVATE-DIR]',
    enrollment: 'hold|release|status --project ABSOLUTE --by ROLE --reason TEXT --next TEXT [--state-home PRIVATE-DIR]',
    operations: 'setup|validate|status|health|bootstrap|record|transition --project ABSOLUTE (see docs/autonomous-delivery-operations.md)',
    rollback: '--project ABSOLUTE [--apply --plan-digest HASH]',
    remove: '--project ABSOLUTE [--apply --plan-digest HASH]',
    diagnose: '--project ABSOLUTE',
    watch: '--project ABSOLUTE --source REPOSITORY-FILE --template-source PACKAGE-FILE [--apply --plan-digest HASH]',
    check: '--project ABSOLUTE',
    assess: '--project ABSOLUTE --by ROLE --reason TEXT [--classification general|adapter|project|uncertain] [--incident SANITIZED-JSON]',
    propose: '--project ABSOLUTE --assessment ID --input JSON',
    review: '--project ABSOLUTE --id ID --by PEER --decision approve|return|reject --note TEXT [--regression JSON --compatibility JSON]',
    promote: '--project ABSOLUTE --id ID [--apply --plan-digest HASH]',
    supersede: '--project ABSOLUTE --id ID --other ID --by ROLE --note TEXT',
    measure: '--input JSON (finite matched before/after workflow samples)',
    validate: 'Validate portable catalog and package contents'
  },
  scope: 'Existing project authorization controls adoption and updates. Default previews do not write adopted files. Compatible enrollment allows updates within its recorded scope.',
  guidance: 'Read docs/workflow-templates.md for complete evidence schemas, enrollment and promotion rules.'
};

async function validate(root) {
  const catalog = await loadCatalog(root);
  let files = 0;
  for (const item of catalog.templates) {
    for (const version of item.versions) {
      for (const file of version.files) {
        const candidate = resolve(root, version.root, file.source);
        const segments = relative(root, candidate).split(sep);
        let parent = resolve(root);
        for (const segment of segments) {
          if (segment === '..') throw new Error('Template source escapes repository');
          parent = resolve(parent, segment);
          if ((await lstat(parent)).isSymbolicLink()) throw new Error('Template source contains a symbolic link');
        }
        const actual = await realpath(candidate);
        const local = relative(await realpath(root), actual);
        if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local)
            || !(await lstat(candidate)).isFile()) throw new Error('Unsafe template source');
        const text = await readFile(candidate, 'utf8');
        for (const token of text.matchAll(/\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g)) {
          if (!Object.hasOwn(version.parameters ?? {}, token[1])) throw new Error('Unknown template parameter ' + token[1]);
        }
        files++;
      }
    }
  }
  return { ok: true, templates: catalog.templates.length, files };
}

export async function templates(root, args) {
  const verb = args[0] ?? 'help';
  if (['help', '--help', '-h'].includes(verb)) return HELP;
  if (verb === 'operations') return operations(root, args.slice(1));
  if (verb === 'enrollment') return enrollmentDisposition(root, args.slice(1));
  if (verb === 'sync-enrolled') return syncEnrolled(root,args.slice(1));
  let stateHome;
  const at=args.indexOf('--state-home');
  if(at>=0){if(!args[at+1])throw new Error('--state-home needs a path');stateHome=args[at+1];args=[...args.slice(0,at),...args.slice(at+2)];}
  if (verb === 'validate') return validate(root);
  if (verb === 'measure') {
    if (args.length !== 3 || args[1] !== '--input') throw new Error('Use measure --input JSON');
    const data = JSON.parse(await readFile(args[2], 'utf8'));
    if (data.schemaVersion !== 1 || !Array.isArray(data.samples) || data.samples.length < 2 || data.samples.length > 1000)
      throw new Error('Use a finite set of paired measurements');
    const totals = { before: 0, after: 0, accepted: 0, failures: 0 };
    for (const sample of data.samples) {
      if (!sample.source || !sample.inputs || !sample.acceptance || typeof sample.accepted !== 'boolean'
          || !['beforeSeconds','afterSeconds','failures'].every(k=>Number.isFinite(sample[k]) && sample[k] >= 0))
        throw new Error('Each pair needs matched source, inputs, acceptance, all elapsed time and failures');
      totals.before += sample.beforeSeconds; totals.after += sample.afterSeconds;
      totals.accepted += Number(sample.accepted); totals.failures += sample.failures;
    }
    return { pairs: data.samples.length, ...totals, elapsedReduction: totals.before ? 1 - totals.after / totals.before : null,
      limit: 'Attributed bounded measurements. Not account-side token, credit or quota evidence. Count all workers, retries and rework.' };
  }
  if (verb === 'recommend') {
    const projectAt = args.indexOf('--project');
    const project = args[projectAt + 1];
    if (projectAt < 0 || !project || !isAbsolute(project)) throw new Error('Use --project ABSOLUTE');
    const packagePath = resolve(project, 'package.json');
    let stack = 'unknown';
    try { if ((await lstat(packagePath)).isFile()) stack = 'node'; } catch {}
    return {
      recommendation: 'autonomous-delivery',
      reasons: ['The initial catalog contains one engineering workflow; this is an applicability suggestion, not a ranking.',
                'Owner-led iteration and direct review are useful for single-agent and multi-agent engineering.',
                'The template preserves project-owned commands and acceptance.'],
      observed: { stack, platform: process.platform },
      selection: ['core'],
      next: 'Inspect the template and preview adoption. Qualify runtime profiles against the actual project before enabling execution.'
    };
  }
  if (['changes', 'check', 'assess', 'propose', 'review', 'promote', 'supersede'].includes(verb)) return improvements(root, args);
  if (verb === 'sync') {
    // Direct automatic sync observes the same private frozen-project hold as enrolled sync.
    const project = args[args.indexOf('--project') + 1];
    let eligibility;
    try { eligibility = await enrollmentDisposition(root, ['status', '--project', project,
      ...(stateHome ? ['--state-home', stateHome] : [])]); }
    catch (error) {
      if (error.message !== 'Exact project is not enrolled; disposition never expands enrollment') throw error;
    }
    if (eligibility && !eligibility.eligible) return { project: eligibility.project, command: 'sync',
      held: 'Explicit project enrollment hold', disposition: eligibility.disposition,
      operations: [], conflicts: [], applied: false };
  }
  const result = await lifecycle(root, args);
  if (args.includes('--apply') && result.applied && ['adopt','update','remove','rollback'].includes(verb)) {
    const project=args[args.indexOf('--project')+1];
    const at=args.indexOf('--template');
    await enroll(root,project,at<0?'autonomous-delivery':args[at+1],stateHome);
  }
  return result;
}
