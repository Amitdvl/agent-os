import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink, lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {enrolledStopPath,stopRequested} from './stop-policy.mjs';
import {inspectFailure,checkSuccessor} from './preflight.mjs';
import {verifyAssets} from './assets.mjs';

const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const REPOSITORY = 'Amitdvl/agent-os';
const SOURCE_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const normalizeStart = value => value.replace(/\r\n?/g, '\n').replace(/\n$/, '');
const hash = value => createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';

// Gate failures carry a stable classification without exposing transport internals in compact output.
function requireThat(condition, message, code = 'gate-rejected') {
  if (!condition) throw Object.assign(new Error(message), { code });
}

// Keep journal data serializable and detached from mutable adapter/config objects.
function copy(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

// Validate the fixed owner-approved scope; this does not manufacture release authority.
function validateConfig(config) {
  requireThat(config && isAbsolute(config.stateDirectory ?? ''), 'An absolute private stateDirectory is required');
  requireThat(config.repository === REPOSITORY && config.branch === 'main', 'Only the existing Agent OS main entry is supported');
  requireThat(/^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}(?:\?hostId=local)?$/.test(config.setupUrl ?? ''),
    'Pin the existing dedicated setup URL');
  requireThat(typeof config.sourceConfig === 'string' && config.sourceConfig.trim(), 'Pin the existing saved configuration');
  requireThat(typeof config.previousVersion === 'string' && config.previousVersion.trim(), 'Pin the previous saved version');
  requireThat(SHA.test(config.previousRevision ?? '') && HASH.test(config.previousStartHash ?? ''), 'Pin the previous revision and Start hash');
  requireThat(config.revision === undefined || SHA.test(config.revision), 'Invalid requested release revision');
  requireThat(config.settings && typeof config.settings === 'object' && !Array.isArray(config.settings), 'Pin complete nonsecret settings');
  requireThat(config.settings.private === true && config.settings.repository === REPOSITORY && config.settings.branch === 'main',
    'Settings must preserve the existing private main repository');
  requireThat(typeof config.operator === 'string' && config.operator.trim(), 'Identify the operating publisher for independent review');
  return copy(config);
}

// Directory fsync makes renames durable where supported; Windows does not expose directory fsync.
async function syncDirectory(path) {
  let handle;
  try {
    handle = await open(path, 'r');
    await handle.sync();
  } catch (error) {
    if (process.platform !== 'win32' || !['EPERM', 'EISDIR', 'EINVAL', 'EACCES', 'EBADF'].includes(error.code)) throw error;
  } finally {
    await handle?.close();
  }
}

// Refuse redirected state files; hard links to externally owned state are also unsafe to replace.
async function regularFile(path, missing = false) {
  try {
    const stat = await lstat(path);
    requireThat(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, `Unsafe private state file: ${path}`, 'unsafe-state');
    return true;
  } catch (error) {
    if (missing && error.code === 'ENOENT') return false;
    throw error;
  }
}

// Each immutable evidence leaf is flushed before its journal reference is published.
async function writeNew(path, bytes) {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await syncDirectory(dirname(path));
}

// Replace only this driver's journal, retaining a flushed immutable generation before every rename.
async function publishJournal(stateDirectory, journal) {
  const bytes = json(journal);
  const eventDirectory = resolve(stateDirectory, 'attempts', journal.nonce);
  await mkdir(eventDirectory, { recursive: true, mode: 0o700 });
  await writeNew(resolve(eventDirectory, `journal-${String(journal.generation).padStart(6, '0')}.json`), bytes);
  const target = resolve(stateDirectory, 'journal.json');
  await regularFile(target, true);
  const temporary = resolve(stateDirectory, `journal-${randomUUID()}.tmp`);
  await writeNew(temporary, bytes);
  await rename(temporary, target);
  await syncDirectory(stateDirectory);
}

// Require fresh machine proof and an independent exact-tree review before using any discovered bytes.
function checkDiscovery(value, config, expected) {
  requireThat(value && SHA.test(value.revision ?? '') && SHA.test(value.tree ?? ''), 'Discovery omitted exact source identity');
  requireThat(!config.revision || value.revision === config.revision, 'Discovery differs from the requested revision');
  const checkout = value.checkout;
  requireThat(checkout?.revision === value.revision && checkout.tree === value.tree && checkout.clean === true && checkout.detached === true,
    'Discovery checkout is not the clean detached reviewed source');
  requireThat(value.main?.repository === REPOSITORY && value.main.branch === 'main' && value.main.revision === value.revision,
    'Current owner main does not match the release');
  const ci = value.ci;
  requireThat(ci?.revision === value.revision && ci.conclusion === 'success' && ci.ownerVerified === true && ci.workflowVerified === true &&
    typeof ci.receipt === 'string' && ci.receipt.trim(), 'Missing exact owner/workflow/CI proof');
  requireThat(Array.isArray(ci.jobs) && ['windows', 'macos'].every(platform =>
    ci.jobs.some(job => job.platform === platform && job.conclusion === 'success')) && ci.jobs.every(job => job.conclusion === 'success'),
  'Both exact hosted platform jobs must pass');
  const review = value.review;
  requireThat(review?.revision === value.revision && review.tree === value.tree && review.decision === 'ACCEPT' && review.independent === true &&
    typeof review.reviewer === 'string' && review.reviewer.trim() && review.reviewer !== config.operator &&
    typeof review.receipt === 'string' && review.receipt.trim() && HASH.test(value.reviewSha256 ?? ''),
  'Missing independent exact-revision/tree acceptance');
  requireThat(typeof value.start === 'string' && HASH.test(value.startHash ?? '') && hash(normalizeStart(value.start)) === value.startHash,
    'Start text differs from its normalized logical digest');
  requireThat(value.previousStartHash === config.previousStartHash, 'Previous committed Start changed');
  if (expected) requireThat(['revision', 'tree', 'startHash', 'reviewSha256'].every(key => value[key] === expected[key]),
    'Pinned release inputs changed before mutation', 'source-drift');
  return copy(value);
}

// Bind a supported primary setup observation to the exact existing task/config/version and source state.
function checkInspection(value, config, plan, revision, startHash) {
  const task = value?.task;
  requireThat(value?.ready === true && value.hash === startHash && isDeepStrictEqual(value.settings, config.settings),
    'Setup is unavailable, has pending inputs, or settings/Start drifted');
  requireThat(task && typeof task.id === 'string' && task.id.trim() && task.url === config.setupUrl &&
    config.setupUrl.split('?')[0].endsWith('/' + task.id) && typeof task.runtimeId === 'string' && task.runtimeId.trim(),
  'Primary observation does not identify the dedicated task/runtime');
  requireThat(task.sourceConfig === config.sourceConfig && task.sourceVersion === config.previousVersion &&
    task.latestVersion === config.previousVersion && task.baseVersion === config.previousVersion,
  'Dedicated setup is not based on the current saved version');
  requireThat(task.revision === revision && task.clean === true, 'Dedicated checkout is stale, unknown or dirty');
  requireThat(!plan || (task.id === plan.task.id && task.runtimeId === plan.task.runtimeId),
    'Dedicated setup/runtime identity changed; reconcile its authenticated host binding');
  return copy(value);
}

// Require the publication witness to identify this exact operation, rather than a later corrective save.
function checkPublication(value, plan) {
  const witness = value?.witness;
  requireThat(value?.published === true && value.hash === plan.startHash && value.task?.id === plan.task.id,
    'Snapshot did not return an attributable publication', 'publication-uncertain');
  requireThat(witness && witness.attemptNonce === plan.nonce && witness.taskId === plan.task.id &&
    witness.sourceConfig === plan.sourceConfig && witness.previousVersion === plan.previousVersion &&
    typeof witness.version === 'string' && witness.version.trim() && witness.version !== plan.previousVersion &&
    typeof witness.receipt === 'string' && witness.receipt.trim(), 'Publication witness does not bind this attempt', 'publication-uncertain');
  return copy(witness);
}

// A new version alone is insufficient: demand pristine independent restoration and all actual startup arms.
function checkFresh(value, plan, publication) {
  const taskId = typeof value?.task === 'string' ? value.task : value?.task?.id;
  requireThat(typeof taskId === 'string' && taskId.trim() && taskId !== plan.task.id && value.attemptNonce === plan.nonce &&
    value.sourceConfig === plan.sourceConfig && value.sourceVersion === publication.version && value.latestVersion === publication.version,
  'Fresh task does not restore this exact attributed publication');
  requireThat(value.revision === plan.revision && value.clean === true && value.startHash === plan.startHash &&
    value.arms === 8 && value.executionHelp === true && typeof value.receipt === 'string' && value.receipt.trim(),
  'Fresh checkout/Start/CLI or eight-arm qualification failed');
  requireThat(Array.isArray(value.trials) && value.trials.length === 8 && new Set(value.trials.map(arm => arm.id)).size === 8 &&
    value.trials.every(arm => typeof arm.id === 'string' && arm.id.trim() && arm.accepted === true && arm.exitCode === 0),
  'All eight distinct actual trial arms must be accepted');
  requireThat(value.pristine === true && value.primary === true && value.executionStatus === true && value.contextHelp === true &&
    value.checkoutCli === true && value.connected === true && value.current === true && value.beforeRevision === plan.revision &&
    value.afterRevision === plan.revision && value.beforeClean === true && value.afterClean === true,
  'Fresh proof omitted pristine primary source/status or initialized CLI checks');
  return copy(value);
}

// Retain transport failure streams and exit data privately; adapters must never return credentials.
function failureRecord(error) {
  const failure = { name: error.name ?? 'Error', message: error.message ?? String(error), code: error.code ?? 'adapter-failed' };
  for (const key of ['exitCode', 'status', 'signal', 'stdout', 'stderr', 'receipt', 'result']) {
    if (error[key] !== undefined) failure[key] = copy(error[key]);
  }
  return failure;
}

// Run one durable release operation; interrupted attempts require explicit reconciliation, never an automatic repeat save.
export async function runLifecycle(input, adapters, approvalHash = undefined) {
  const config = validateConfig(input);
  for (const name of ['discover', 'inspect', 'sshStage', 'applyStart', 'snapshot', 'verifyFresh','retireFresh']) {
    requireThat(typeof adapters?.[name] === 'function', `Missing ${name} adapter`);
  }
  await mkdir(config.stateDirectory, { recursive: true, mode: 0o700 });
  const stateDirectory = await realpath(config.stateDirectory);
  const stopPath = enrolledStopPath(config);
  const inside = relative(await realpath(SOURCE_ROOT), stateDirectory);
  requireThat(inside && (inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)), 'Keep private lifecycle state outside the source checkout');
  const journalPath = resolve(stateDirectory, 'journal.json');
  const lockPath = resolve(stateDirectory, 'writer.lock');
  let lock;
  try {
    lock = await open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') return { status: 'busy', evidencePath: journalPath, nextAction: 'Reconcile the existing exclusive writer; never remove its lock blindly.' };
    throw error;
  }
  const lockNonce = randomUUID();
  const authority = new AbortController();
  let journal;
  const recovering = approvalHash !== undefined;
  let protectOriginal = recovering;
  let proof;
  let original;
  let inAdapter = false;
  let initialDiscovery;
  const result = (status = journal.status, extra = {}) => ({ status, phase: journal.phase, revision: journal.plan?.revision,
    nonce: journal.nonce, evidencePath: journalPath,...(journal.retirement?{retirement:copy(journal.retirement)}:{}), ...extra });
  const assertActive = async () => {
    if (stopRequested(stopPath)) throw Object.assign(new Error('Lifecycle paused by STOP'), { code: 'paused' });
    requireThat(JSON.parse(await readFile(lockPath, 'utf8')).nonce === lockNonce, 'Exclusive writer identity changed', 'ownership-lost');
  };
  const save = async () => {
    journal.generation += 1;
    journal.updatedAt = new Date().toISOString();
    await publishJournal(stateDirectory, journal);
  };
  const event = async (name, data) => {
    const bytes = json(data);
    const path = resolve(stateDirectory, 'attempts', journal.nonce, `${String(journal.events.length).padStart(4, '0')}-${name}.json`);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeNew(path, bytes);
    journal.events.push({ name, path, sha256: hash(bytes) });
    await save();
    if (adapters.recordEvidence) await adapters.recordEvidence(name, copy(data));
  };
  const phase = async name => {
    await assertActive();
    journal.phase = name;
    await save();
  };
  const call = async (name, argument) => {
    await assertActive();
    inAdapter = true;
    const value = await adapters[name](copy(argument), { assertActive, signal: authority.signal, attemptNonce: journal.nonce });
    inAdapter = false;
    await event(name, value);
    await assertActive();
    return value;
  };
  try {
    await lock.writeFile(json({ nonce: lockNonce, pid: process.pid, startedAt: new Date().toISOString() }));
    await lock.sync();
    await syncDirectory(stateDirectory);
    if (await regularFile(journalPath, true)) {
      try {
        journal = JSON.parse(await readFile(journalPath, 'utf8'));
      } catch (error) {
        if (error instanceof SyntaxError) error.code = 'invalid-journal';
        throw error;
      }
      requireThat(journal.schemaVersion === 1 && /^[a-f0-9-]{36}$/.test(journal.nonce ?? '') &&
        Number.isSafeInteger(journal.generation) && journal.generation > 0 && Array.isArray(journal.events) &&
        journal.scope && ['running', 'verified', 'paused', 'pending'].includes(journal.status),
      'Invalid journal; reconciliation required', 'invalid-journal');
      if (!recovering && journal.status !== 'verified') return result(journal.status === 'paused' ? 'paused' : 'pending', {
        nextAction: 'Reconcile this retained attempt explicitly; no adapter or publication will be repeated.' });
      requireThat(journal.scope.sourceConfig === config.sourceConfig && journal.scope.setupUrl === config.setupUrl &&
        isDeepStrictEqual(journal.scope.settings, config.settings), 'Saved scope differs from the accepted journal');
      if (!recovering && config.revision === journal.plan.revision) {
        await assertActive();
        return result('verified', { idempotent: true });
      }
    }
    await assertActive();
    if (recovering) {
      original=journal;
      proof = inspectFailure(config,journal,approvalHash,lockNonce);
    }
    initialDiscovery = await adapters.discover();
    const discovery = checkDiscovery(initialDiscovery, config);
    if (recovering) {
      await verifyAssets(config);
      await assertActive();
      proof = inspectFailure(config,journal,approvalHash,lockNonce);
      checkSuccessor(proof,discovery);
    }
    // An independently qualified current baseline needs no publication attempt or journal.
    if (!journal && discovery.revision === config.previousRevision) {
      requireThat(discovery.startHash === config.previousStartHash, 'Current baseline Start differs from the declared saved baseline');
      await assertActive();
      return { status: 'current', phase: 'idle', revision: discovery.revision, idempotent: true,
        evidencePath: discovery.ci.receipt };
    }
    if (journal?.status === 'verified' && discovery.revision === journal.plan.revision) {
      requireThat(discovery.tree === journal.plan.tree && discovery.startHash === journal.plan.startHash &&
        discovery.reviewSha256 === journal.plan.reviewSha256, 'Accepted release inputs changed');
      return result('verified', { idempotent: true });
    }
    if (journal?.status === 'verified') {
      requireThat(config.previousRevision === journal.plan.revision && config.previousVersion === journal.publication.version &&
        config.previousStartHash === journal.plan.startHash, 'Successor must continue the accepted publication chain');
    }
    const predecessor = proof?.predecessor ?? (journal && { nonce: journal.nonce, generation: journal.generation,
      path: resolve(stateDirectory, 'attempts', journal.nonce, `journal-${String(journal.generation).padStart(6, '0')}.json`),
      sha256: hash(json(journal)) });
    const nonce=randomUUID();
    let recoveryLink;
    if (recovering) {
      requireThat(nonce!==predecessor.nonce, 'Distinct recovery nonce required');
      const bytes=json({schemaVersion:1,nonce,writer:lockNonce,...proof});
      // Exclusive and flushed before any successor pointer. A torn leaf spends this attempt too.
      await writeNew(proof.record,bytes);
      await assertActive();
      requireThat((await readFile(proof.record,'utf8'))===bytes, 'Recovery record drift');
      checkSuccessor(proof,discovery);
      recoveryLink={path:proof.record,sha256:hash(bytes)};
    }
    journal = { schemaVersion: 1, nonce, status: 'running', phase: 'discovered', generation: 0,
      ...(recoveryLink ? {recovery: recoveryLink} : {}),
      predecessor,
      createdAt: new Date().toISOString(), scope: copy(config), events: [], plan: null };
    await save();
    protectOriginal=false;
    await event('discover', discovery);
    if (recovering) {
      await verifyAssets(config);
      await assertActive();
      checkSuccessor(inspectFailure(config,original,approvalHash,lockNonce,journal),discovery);
    }
    requireThat(discovery.revision !== config.previousRevision, 'Unchanged source is not a new release');
    const before = checkInspection(await call('inspect'), config, null, config.previousRevision, config.previousStartHash);
    journal.plan = { nonce: journal.nonce, repository: REPOSITORY, branch: 'main', setupUrl: config.setupUrl,
      sourceConfig: config.sourceConfig, previousVersion: config.previousVersion, previousRevision: config.previousRevision,
      previousStartHash: config.previousStartHash, settings: copy(config.settings), task: before.task,
      revision: discovery.revision, tree: discovery.tree, start: normalizeStart(discovery.start), startHash: discovery.startHash,
      review: discovery.review, reviewSha256: discovery.reviewSha256, ci: discovery.ci };
    journal.planSha256 = hash(json(journal.plan));
    await phase('planned');
    checkDiscovery(await call('discover'), config, journal.plan);
    checkInspection(await call('inspect'), config, journal.plan, config.previousRevision, config.previousStartHash);
    await phase('staging');
    const staged = await call('sshStage', journal.plan);
    requireThat(staged?.revision === journal.plan.revision && staged.clean === true && staged.exitCode === 0 &&
      typeof staged.receipt === 'string' && staged.receipt.trim(), 'SSH staging did not prove the exact clean source');
    await phase('staged');
    checkInspection(await call('inspect'), config, journal.plan, journal.plan.revision, config.previousStartHash);
    if (journal.plan.startHash !== config.previousStartHash) {
      checkDiscovery(await call('discover'), config, journal.plan);
      await phase('applying-start');
      const applied = await call('applyStart', journal.plan);
      requireThat(applied?.applied === true && applied.hash === journal.plan.startHash, 'Start Apply is incomplete or uncertain');
      checkInspection(await call('inspect'), config, journal.plan, journal.plan.revision, journal.plan.startHash);
    }
    await phase('ready-to-snapshot');
    checkDiscovery(await call('discover'), config, journal.plan);
    checkInspection(await call('inspect'), config, journal.plan, journal.plan.revision, journal.plan.startHash);
    // This flushed marker precedes the only save call, so a crash can never silently retry it.
    await phase('snapshot-pending');
    journal.snapshotAttempted = true;
    await save();
    const publication = checkPublication(await call('snapshot', journal.plan), journal.plan);
    journal.publication = publication;
    await phase('published');
    checkDiscovery(await call('discover'), config, journal.plan);
    await phase('verifying-fresh');
    const fresh = checkFresh(await call('verifyFresh', { ...journal.plan, publication }), journal.plan, publication);
    journal.fresh = fresh;
    checkDiscovery(await call('discover'), config, journal.plan);
    await assertActive();
    journal.phase = 'complete';
    journal.status = 'verified';
    const recovery={acceptancePath:resolve(stateDirectory,'attempts',journal.nonce,`journal-${String(journal.generation+1).padStart(6,'0')}.json`),
      attemptDirectory:resolve(stateDirectory,'attempts',journal.nonce),ownership:copy(fresh.retirement?.ownership)};
    journal.retirement={status:'pending',reason:'Accepted publication; owned cleanup not yet acknowledged',modelTurns:0,recovery,
      nextAction:'Reconcile this exact accepted generation and owned target without replaying publication or removal.'};
    await save();
    // Cleanup has its own outcome. Its failure cannot rewrite accepted publication proof.
    const acceptance={path:resolve(stateDirectory,'attempts',journal.nonce,`journal-${String(journal.generation).padStart(6,'0')}.json`),
      sha256:hash(json(journal))};
    try{
      await assertActive();
      const outcome=await adapters.retireFresh({...copy(journal.plan),publication:copy(publication),fresh:copy(fresh),acceptance},
        {assertActive,signal:authority.signal,attemptNonce:journal.nonce});
      requireThat(['closed','preserved','pending'].includes(outcome?.status),'Invalid retirement outcome');
      journal.retirement={...outcome,recovery};
    }catch(error){journal.retirement={status:'pending',reason:failureRecord(error),modelTurns:0,recovery,
      nextAction:'Reconcile this exact owned cleanup ticket without replaying publication or uncertain removal.'};}
    try{await event('retireFresh',journal.retirement);}catch(error){
      return result('verified',{publicationVersion:publication.version,retirement:{...journal.retirement,durable:false,
        evidenceError:failureRecord(error)},acceptance});
    }
    return result('verified', { publicationVersion: publication.version, planSha256: journal.planSha256 });
  } catch (error) {
    authority.abort(error);
    const failure = failureRecord(error);
    if (protectOriginal) return {status:'pending',reason:failure.message,evidencePath:journalPath,
      nextAction:'Inspect the original and any one-use record. Never replay or rewrite this operation.'};
    // An idle STOP is reversible control state, not a publication attempt.
    // Preserve the accepted chain (or absence of a journal) so resume can poll.
    if (error.code === 'paused' && (!journal || journal.status === 'verified')) {
      return { status: 'paused', phase: 'idle', pending: false, evidencePath: journalPath,
        revision: journal?.plan?.revision, nextAction: 'Remove STOP to resume native polling.' };
    }
    if (error.code === 'invalid-journal') {
      return { status: 'pending', reason: 'invalid-journal', evidencePath: journalPath, durable: false,
        nextAction: 'Preserve and reconcile the existing malformed journal; no adapter or write was attempted.' };
    }
    if (!journal || journal.status === 'verified') {
      const predecessor = journal && { nonce: journal.nonce, generation: journal.generation,
        path: resolve(stateDirectory, 'attempts', journal.nonce, `journal-${String(journal.generation).padStart(6, '0')}.json`),
        sha256: hash(json(journal)) };
      journal = { schemaVersion: 1, nonce: randomUUID(), status: 'running', phase: 'discovery', generation: 0,
        predecessor,
        createdAt: new Date().toISOString(), scope: copy(config), events: [], plan: null };
    }
    journal.status = error.code === 'paused' ? 'paused' : 'pending';
    journal.failure = { ...failure, phase: journal.phase, adapterUncertain: inAdapter };
    let durable = true;
    try {
      if (initialDiscovery && !journal.events.some(item => item.name === 'discover')) await event('discovery-rejected', initialDiscovery);
      await event('failure', journal.failure);
    } catch { durable = false; }
    return result(journal.status, { reason: failure.code, durable,
      nextAction: 'Inspect retained primary evidence and reconcile this attempt; do not repeat an uncertain write.' });
  } finally {
    await lock.close();
    // Ownership mismatch must leave the replacement lock intact, even when other work failed.
    try {
      if (JSON.parse(await readFile(lockPath, 'utf8')).nonce === lockNonce) {
        await unlink(lockPath);
        await syncDirectory(stateDirectory);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}
