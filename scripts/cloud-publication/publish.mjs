import {freshShell,checkShell} from './shell.mjs';
import {requestEditor} from './bridge.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, unlink, writeFile, realpath } from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { proof } from '../promotion/trust.mjs';
import { clearanceFor } from './clearance.mjs';
import { checkPublication } from './provenance.mjs';


const sha = /^[a-f0-9]{40}$/;
const repo = 'Amitdvl/agent-os';
const normalize = value => value.replace(/\r\n?/g, '\n').replace(/\n$/, '');
const digest = value => createHash('sha256').update(value).digest('hex');

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

function command(file, args, timeout, input, cwd) {
  const result = spawnSync(file, args, { cwd, timeout, input, encoding: 'utf8', windowsHide: true });
  requireThat(result.status === 0, `${file} failed or timed out`);
  return result.stdout;
}

export async function readStart(page) {
  const dialog = page.getByRole('dialog', { name: 'Start skill', exact: true });
  requireThat(!await dialog.isVisible(), 'Preserve the existing editor');
  await page.getByRole('button', { name: 'Start skill', exact: true }).click();
  await dialog.waitFor({ state: 'visible' });
  try {
    const editor = dialog.getByRole('textbox', { name: 'Start skill', exact: true });
    await editor.waitFor({ state: 'visible' });
    const lines = await editor.evaluate(el => Array.from(el.children, child => child.textContent));
    requireThat(lines.length > 0 && lines.every(line => typeof line === 'string' && !/[\r\n]/.test(line)),
      'Unexpected Start editor structure');
    return normalize(lines.join('\n'));
  } finally {
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
  }
}

export async function run(mode, configPath, page) {
  requireThat(['shell', 'connection', 'preview', 'publish', 'verify'].includes(mode) && isAbsolute(configPath ?? ''),
    'Usage: node publish.mjs shell|connection|preview|publish|verify ABSOLUTE_PRIVATE_CONFIG');
  requireThat(mode !== 'verify' || page, 'An existing owner browser tab is required');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  const { revision, previous, evidence, editUrl, setupSshAlias, enrollment, checkout } = config;
  requireThat(sha.test(revision) && sha.test(previous) && revision !== previous, 'Invalid release revisions');
  requireThat(/^[a-f0-9]{64}~cecfg_[a-f0-9]+$/.test(config.sourceConfig ?? '') &&
    /^[a-f0-9]{64}~cecfgver_[a-f0-9]+$/.test(config.priorVersion ?? ''), 'Pin the saved configuration and prior version');
  requireThat(/^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}(\?hostId=local)?$/.test(editUrl), 'Use the reviewed existing Edit task URL');
  requireThat(/^[a-zA-Z0-9][a-zA-Z0-9._-]+$/.test(setupSshAlias ?? '') &&
    isAbsolute(config.sshConfig ?? ''), 'Pin the reviewed SSH host alias and private SSH configuration');
  const sshConfig = await realpath(config.sshConfig);
  requireThat([evidence, enrollment, checkout].every(p => typeof p === 'string' && isAbsolute(p)), 'Use absolute paths');
  await mkdir(evidence, { recursive: true });
  const source = await realpath(checkout);
  const decision = reserve => clearanceFor(config, sshConfig, reserve);
  for (const basePath of [source, fileURLToPath(new URL('../../', import.meta.url))]) {
    for (const path of [await realpath(evidence), sshConfig]) {
      const lower = path.toLowerCase();
      const base = resolve(basePath).toLowerCase();
      requireThat(lower !== base && !lower.startsWith(base + sep), 'Keep private state outside Git');
    }
  }
  const enrolled = JSON.parse(await readFile(enrollment, 'utf8'));
  requireThat(enrolled.repo === repo, 'Wrong Agent OS enrollment');
  const git = (...args) => command('git', ['--no-replace-objects', ...args], 30000, undefined, source);
  requireThat(git('rev-parse', 'HEAD').trim() === revision &&
    git('rev-parse', '--abbrev-ref', 'HEAD').trim() === 'HEAD' &&
    !git('status', '--porcelain', '--untracked-files=all').trim(), 'Run from the clean pinned release');
  const startPath = 'templates/instructions/cloud-start.md';
  const start = normalize(git('show', `${revision}:${startPath}`));
  const priorStart = normalize(git('show', `${previous}:${startPath}`));
  const stage = await readFile(new URL('./stage.sh', import.meta.url), 'utf8');
  const ssh = (kind, expected = revision) => command('ssh', ['-F', sshConfig, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ConnectTimeout=10', setupSshAlias, 'bash', '-s', '--', expected, kind, previous],
    90000, stage.replace(/\r\n/g, '\n')).trim();
  if (mode === 'shell') {
    console.log(JSON.stringify(await freshShell(config)));
    return;
  }
  if (mode === 'connection') {
    requireThat(ssh('check', previous) === previous, 'Unexpected setup checkout');
    console.log(JSON.stringify({ status: 'connection-only', checkout: previous }));
    return;
  }
  const clearance = mode === 'publish' ? await decision() : null;
  const checked = await proof({ checkout: source, repo, revision, previous, policy: enrolled.policy });
  const record = (name, fields) => writeFile(resolve(evidence, `${revision}-${name}.json`),
    JSON.stringify({ revision, previous, ...fields }, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  const lockPath = resolve(evidence, 'publisher.lock');
  const lock = await open(lockPath, 'wx', 0o600).catch(() => {
    throw new Error('Publication lane is busy or requires lock reconciliation');
  });
  try {
    const receipts = await readdir(evidence);
    const ambiguous = receipts.some(name => /^[a-f0-9]{40}-publish-attempt\.json$/.test(name) &&
      !receipts.includes(name.replace('-publish-attempt', '-cloud-verified')));
    requireThat(mode !== 'publish' || (!ambiguous && !receipts.includes(revision + '-publish-attempt.json')),
      'A prior publication attempt exists. Reconcile before another write');
    if (mode === 'verify') {
      await verifyRestoration(page, config, start, record);
      return;
    }
    const before = await requestEditor(config);
    requireThat(before.ready === true, 'Update control unavailable or pending edits');
    requireThat(before.hash === digest(priorStart), 'Unexpected Cloud Start drift');
    if (mode === 'preview') {
      requireThat(ssh('check', previous) === previous, 'Setup checkout drift');
      console.log(JSON.stringify({ status: 'preview', revision, ci: checked.url, currentStart: before.hash,
        expectedStart: digest(start), hasStartChange: before.hash !== digest(start) }));
      return;
    }
    requireThat(await decision() === clearance, 'Release clearance changed');
    requireThat(ssh('apply') === revision, 'Setup checkout did not reach the release');
    requireThat(git('ls-remote', '--exit-code', 'origin', 'refs/heads/main').split('\t')[0] === revision &&
      ssh('check') === revision, 'Release changed before publication');
    requireThat(await decision(330000) === clearance, 'Release clearance changed');
    const decisionPath = resolve(evidence, 'current-release.json');
    const decisionBytes = await readFile(decisionPath);
    requireThat(digest(decisionBytes) === clearance, 'Release clearance changed');
    const {base, expires} = JSON.parse(decisionBytes);
    await record('publish-attempt', { clearance, base, expires, editUrl, ci: checked.url, sourceConfig: config.sourceConfig,
      priorVersion: config.priorVersion, startSha256: digest(start), startedAt: new Date().toISOString() });
    const result = await requestEditor(config, { clearance, decisionPath, expires: JSON.parse(decisionBytes).expires,
      previousHash: before.hash, hash: digest(start), text: start+'\n',
      branch: 'main', repository: repo, private: true });
    await record('editor-result', result);
    await record('ui-saved', { editorId: result.id, ci: checked.url, startSha256: digest(start), savedAt: new Date().toISOString(),
      status: 'pending-independent-version-and-fresh-task-readback' });
    const shell = await freshShell(config);
    console.log(JSON.stringify({ status: 'ui-saved-pending-version-and-restoration', revision, shell }));
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

export async function verifyCapture(receipt, {revision,sourceConfig,priorVersion}) {
  const status = JSON.parse(await receipt('environment_status.json')).structuredContent;
  const after = JSON.parse(await receipt('after.environment_status.json')).structuredContent;
  const version = status?.source_config_version_id;
  requireThat(typeof status?.environment_id === 'string' && status.environment_id.trim() &&
    ((Number.isSafeInteger(status.spec_revision) && status.spec_revision >= 0) ||
      (typeof status.spec_revision === 'string' && status.spec_revision.trim())) &&
    typeof version === 'string' && /^[a-f0-9]{64}~cecfgver_[a-f0-9]+$/.test(version) && version !== priorVersion &&
    [status, after].every(value => value?.source_config_id === sourceConfig &&
      value.source_config_version_id === version && value.latest_published_config_version_id === version &&
      value.environment_id === status.environment_id && value.spec_revision === status.spec_revision &&
      value.observed_spec_revision === value.spec_revision && value.connectivity === 'connected' &&
      value.failure === null), 'Fresh runtime did not confirm the new published version');
  for (const phase of ['before', 'after']) {
    requireThat((await receipt(`${phase}.head.stdout`)).trim() === revision &&
      (await receipt(`${phase}.origin.stdout`)).trim() === 'https://github.com/Amitdvl/agent-os.git' &&
      (await receipt(`${phase}.status.stdout`)) === '', 'Fresh task checkout is stale or dirty');
  }
  for (const step of ['before.head', 'before.origin', 'before.status', 'after.head', 'after.origin',
    'after.status', 'help', 'trials', 'resolve', 'node']) {
    requireThat((await receipt(`${step}.exit`)).trim() === '0', 'Fresh task command failed');
  }
  requireThat((await receipt('resolve.stdout')).trim() === '/workspace/agent-os/bin/agent-os',
    'Fresh shell did not resolve the checkout CLI');
  checkShell([revision, (await receipt('resolve.stdout')).trim(), (await receipt('node.stdout')).trim(),
    'help=0', await receipt('trials.stdout'), revision].join('\n'),revision);
  return version;
}

async function verifyRestoration(page, config, start, record) {
  const { revision, evidence, restoration, freshUrl, sourceConfig, priorVersion } = config;
  requireThat(/^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}$/.test(freshUrl) &&
    freshUrl !== config.editUrl.split('?')[0] && isAbsolute(restoration ?? ''), 'Use the separate fresh task and original capture directory');
  const receipt = suffix => readFile(resolve(restoration, suffix), 'utf8');
  const version = await verifyCapture(receipt, config);
  const saved = JSON.parse(await readFile(resolve(evidence, `${revision}-ui-saved.json`), 'utf8'));
  const attempt = JSON.parse(await readFile(resolve(evidence, `${revision}-publish-attempt.json`), 'utf8'));
  requireThat(saved.revision === revision && saved.startSha256 === digest(start) &&
    attempt.sourceConfig === sourceConfig && attempt.priorVersion === priorVersion &&
    attempt.revision === revision && attempt.startSha256 === saved.startSha256, 'No matching publication receipt');
  const editor = JSON.parse(await readFile(resolve(evidence, revision + '-editor-result.json'), 'utf8'));
  const publication = JSON.parse(await readFile(resolve(evidence, revision + '-publication.json'), 'utf8'));
  checkPublication(config, attempt, saved, editor, publication, version);
  requireThat(await page.url() === freshUrl, 'Fresh task requires browser sign-in');
  await page.getByRole('button', { name: 'Summary', exact: true }).click();
  await page.getByRole('button', { name: 'agent-os', exact: true }).click();
  requireThat(await page.getByText('Started from agent-os', { exact: true }).isVisible() &&
    await readStart(page) === start && await page.getByRole('button', { name: 'Apply to this chat', exact: true }).isDisabled(),
  'Fresh task primary Start readback failed');
  await record('cloud-verified', { status: 'verified', sourceConfig, version, freshUrl, restoration,
    clearance: attempt.clearance, editorId: editor.id, startSha256: digest(start) });
  console.log(JSON.stringify({ status: 'verified', revision }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) try {
  await run(...process.argv.slice(2, 4));
} catch (error) {
  // Never emit browser internals or an account-bearing page dump.
  const safe = error.constructor === Error && !error.stack.includes('playwright-core');
  console.error(JSON.stringify({ status: 'pending', reason: safe ? error.message : 'Browser or local dependency failed' }));
  process.exitCode = 1;
}
