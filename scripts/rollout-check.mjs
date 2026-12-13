import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const revisionPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const kinds = ['windows', 'macos', 'cloud'];
const sources = ['enrolled-machines', 'connected-hosts', 'cloud-catalog'];
const trialKinds = { code: 'code-test', research: 'research', action: 'simulated-action', handoff: 'long-handoff' };
const reference = value => typeof value === 'string' && value.trim().length > 0;
const empty = value => Array.isArray(value) && value.length === 0;
const noBlocks = value => ['holds', 'failures'].every(key => value?.[key] === undefined || empty(value[key]));

// Saved skills can normalize line endings and omit the template's final newline.
export function skillDigest(text) {
  return createHash('sha256').update(text.replace(/\r\n?/g, '\n').replace(/\n$/, ''), 'utf8').digest('hex');
}

// Read the template from the requested Git object, never from mutable worktree bytes.
function templateDigest(revision) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_NAMESPACE']) delete env[key];
  const git = args => spawnSync('git', ['-C', root, '-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', ...args], {
    env, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024,
  });
  const object = git(['cat-file', '-t', revision]);
  if (object.status !== 0 || object.stdout.trim() !== 'commit') throw new Error('revision-not-commit');
  const result = git(['show', `${revision}:templates/instructions/cloud-start.md`]);
  if (result.status !== 0 || !reference(result.stdout)) throw new Error('template-unavailable');
  return skillDigest(result.stdout);
}

// Require the verified live report and twin audit for the same exact release.
function machineVerified(target, revision) {
  const report = target.readback?.report;
  return reference(target.readback?.evidence) && report?.schemaVersion === 1 && report.ok === true &&
    empty(report.issues) && report.upstream?.revision === revision &&
    report.upstream.ref === 'refs/heads/main' && report.candidate?.revision === revision &&
    report.candidate.clean === true && report.candidate.detached === true &&
    report.launcher?.status === 'recognized' && report.launcher.revision === revision &&
    report.launcher.clean === true && report.launcher.detached === true &&
    report.ledger?.status === 'read' && report.ledger.provenance?.revision === revision &&
    /^[a-f0-9]{64}$/.test(report.ledger.provenance.planDigest ?? '') &&
    Number.isFinite(Date.parse(report.ledger.provenance.promotedAt)) &&
    report.ledger.receipt?.status === 'verified' && reference(report.ledger.receipt.file) &&
    report.ledger.provenance.receipt === report.ledger.receipt.file &&
    report.ledger.ownsLauncher === true && Number.isInteger(report.ledger.checked) && report.ledger.checked > 0 &&
    report.ledger.driftCount === 0 && empty(report.ledger.drift) &&
    target.twinAudit?.revision === revision && target.twinAudit.exitCode === 0 && reference(target.twinAudit.evidence);
}

// Check every known synthetic case and both arms, including empty failure lists.
function trialsVerified(trials, revision) {
  const report = trials?.result?.report;
  if (trials?.revision !== revision || trials.exitCode !== 0 || !reference(trials.evidence) ||
      report?.version !== 1 || report.mode !== 'measured' || !Array.isArray(report.cases) ||
      report.cases.length !== Object.keys(trialKinds).length) return false;
  const seen = new Set();
  return report.cases.every(row => {
    if (!row || !Object.hasOwn(trialKinds, row.id) || row.kind !== trialKinds[row.id] || seen.has(row.id)) return false;
    seen.add(row.id);
    return ['baseline', 'candidate'].every(arm => row.runs?.[arm]?.accepted === true && empty(row.runs[arm].failures));
  });
}

// Cloud configuration publication and fresh-shell behavior are separate evidence.
function cloudVerified(target, revision, digest) {
  const config = target.configuration;
  const shell = target.shell;
  const chat = target.freshChat;
  return config?.revision === revision && config.private === true && config.repositoryMatches === true &&
    config.branch === 'main' && config.published === true && config.runnable === true &&
    config.startSkillSha256 === digest && reference(config.evidence) &&
    shell?.revision === revision && shell.fresh === true && reference(shell.evidence) &&
    shell.checkout?.revision === revision && shell.checkout.clean === true &&
    shell.cli?.fromCheckout === true && reference(shell.cli.evidence) &&
    shell.help?.revision === revision && shell.help.exitCode === 0 && reference(shell.help.evidence) &&
    trialsVerified(shell.trials, revision) && ((chat?.status === 'unavailable' && reference(chat.reason)) ||
      (chat?.status === 'verified' && chat.revision === revision && reference(chat.evidence)));
}

// Validate private attestations without printing IDs, paths, raw reports or notes.
export function checkRollout(revision, evidence, digest) {
  const issues = [];
  const add = (code, action) => issues.push({ code, action });
  if (!revisionPattern.test(revision) || !/^[a-f0-9]{64}$/.test(digest ?? '') || evidence?.schemaVersion !== 1 || evidence.revision !== revision ||
      !Array.isArray(evidence.targets) || !Array.isArray(evidence.discovery)) {
    add('evidence-envelope', 'Use schemaVersion 1 with the exact release revision, discovery and targets.');
    return { ok: false, issues, targets: [], freshChat: { verified: 0, unavailable: 0 } };
  }
  if (!noBlocks(evidence)) add('rollout-held', 'Resolve recorded rollout holds or failures and collect new evidence.');
  const discovered = new Set();
  for (const source of sources) {
    const matches = evidence.discovery.filter(entry => entry?.source === source);
    const entry = matches[0];
    if (matches.length !== 1 || entry.complete !== true || !reference(entry.evidence) ||
        !Array.isArray(entry.targetIds) || entry.targetIds.some(id => !reference(id))) {
      add(`discovery-${source}`, `Reconcile all pages of ${source} and record complete discovery evidence.`);
      continue;
    }
    for (const id of entry.targetIds) discovered.add(id);
  }
  if (evidence.discovery.some(entry => !sources.includes(entry?.source))) {
    add('discovery-source', 'Use the three declared discovery sources and reconcile their complete target sets.');
  }
  // A connected chat cannot substitute for enrollment or a saved Cloud configuration.
  const inventory = source => new Set(evidence.discovery.find(row => row?.source === source && Array.isArray(row.targetIds))?.targetIds);
  const machines = inventory('enrolled-machines');
  const cloud = inventory('cloud-catalog');
  const ids = new Set();
  const targets = [];
  const freshChat = { verified: 0, unavailable: 0 };
  for (const [index, target] of evidence.targets.entries()) {
    const label = `target-${index + 1}`;
    const kind = kinds.includes(target?.kind) ? target.kind : 'unknown';
    const validId = reference(target?.id) && !ids.has(target.id);
    if (validId) ids.add(target.id);
    const inventoried = kind === 'cloud' ? cloud.has(target?.id) : machines.has(target?.id);
    const verified = validId && inventoried && discovered.has(target.id) && target.status === 'verified' && noBlocks(target) &&
      (kind === 'cloud' ? cloudVerified(target, revision, digest) : kinds.includes(kind) && machineVerified(target, revision));
    targets.push({ target: label, kind, verified });
    if (!verified) add(`${label}-incomplete`, `Reconcile ${label} (${kind}) and collect exact-revision evidence; preserve holds and failures.`);
    if (kind === 'cloud' && target.freshChat?.status === 'unavailable') freshChat.unavailable++;
    if (kind === 'cloud' && target.freshChat?.status === 'verified' && target.freshChat.revision === revision && reference(target.freshChat.evidence)) freshChat.verified++;
  }
  if ([...discovered].some(id => !ids.has(id))) add('discovered-target-missing', 'Add evidence for every discovered configuration ID, including additional environments.');
  for (const kind of kinds) {
    if (!evidence.targets.some(target => target?.kind === kind)) add(`required-${kind}`, `Discover and verify the required ${kind} environment.`);
  }
  return { ok: issues.length === 0, issues, targets, freshChat };
}

// This command reads local evidence only; success does not grant deployment authority.
async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node scripts/rollout-check.mjs FULL_SHA PRIVATE_JSON\nRead-only evidence check. Exit 0: complete; 1: incomplete; 2: invalid input. Fresh-chat testing is reported separately.');
    return;
  }
  if (args.length !== 2 || !revisionPattern.test(args[0])) throw new Error('usage');
  const data = await readFile(args[1], 'utf8');
  if (Buffer.byteLength(data) > 8 * 1024 * 1024) throw new Error('input-size');
  const evidence = JSON.parse(data);
  const report = checkRollout(args[0], evidence, templateDigest(args[0]));
  console.log(JSON.stringify({ schemaVersion: 1, ...report }));
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Rollout check could not read valid evidence and the SHA-bound template. Use FULL_SHA PRIVATE_JSON; keep raw evidence private.');
    process.exitCode = 2;
  });
}
