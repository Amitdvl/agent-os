import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, lstat, readFile, writeFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { proof as promotionProof } from '../../promotion/trust.mjs';
import { requestBrowser } from './bridge.mjs';
import { defaultSettingsSelectors } from './setup.js';
import {correlateProbeNative,createAttemptHostPin,probeSourceChain} from './probe-command.mjs';
import {validateRetirement,readRetirementArtifact} from './retirement.mjs';
import { buildProbe, validateProbe, buildFreshVerification, validateFresh, parseFreshCommandOutput } from './probes.mjs';

const REPO = 'Amitdvl/agent-os';
const ORIGIN = 'https://github.com/Amitdvl/agent-os.git';
const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const logical = text => text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const serialize = value => JSON.stringify(value, null, 2) + '\n';

// Production commands settle only after their process exits, including timeout/kill retirement.
function execute(file, args, options = {}) {
  return new Promise(resolveResult => {
    const child = execFile(file, args, { cwd: options.cwd, timeout: options.timeout ?? 30000,
      encoding: 'utf8', maxBuffer: 16 << 20, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' } }, (error, stdout, stderr) => {
      resolveResult({ exitCode: error ? (Number.isInteger(error.code) ? error.code : null) : 0,
        signal: error?.signal ?? null, stdout: stdout ?? '', stderr: stderr ?? '',
        error: error && { code: error.code, killed: error.killed === true, message: error.message } });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(options.input);
  });
}

// Reject redirected source/evidence inputs without reading private configuration contents into logs.
async function readRegular(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Required input is not a regular non-reparse file: ' + path);
  return readFile(path);
}

// Failures retain complete nonsecret command streams privately and expose only their receipt locator.
function check(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { code: 'adapter-gate' });
}

// Build adapters only for the same explicitly configured private saved Agent OS environment.
export function createAdapters(input, dependencies = {}) {
  const config = { ...input };
  const commandRunner = dependencies.command ?? execute;
  const prove = dependencies.proof ?? promotionProof;
  const browserRunner = dependencies.browser ?? requestBrowser;
  const probeBuilder = dependencies.buildProbe ?? buildProbe;
  const probeValidator = dependencies.validateProbe ?? validateProbe;
  const freshBuilder = dependencies.buildFreshVerification ?? buildFreshVerification;
  const freshValidator = dependencies.validateFresh ?? validateFresh;
  const correlateProbe = dependencies.correlateProbeNative ?? correlateProbeNative;
  const now = dependencies.now ?? Date.now;
  check(/^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}$/.test(config.setupUrl??''), 'Pin the canonical setup URL');
  for (const field of ['stateDirectory', 'reviewDirectory', 'sourceRepository', 'checkoutRoot',
    'promotionEnrollment', 'sshConfig', 'knownHostsFile']) check(isAbsolute(config[field] ?? ''), 'Missing absolute ' + field);
  check(config.repository === REPO && config.branch === 'main' && config.settings?.private === true &&
    config.settings.repository === REPO && config.settings.branch === 'main', 'Wrong saved repository/branch/privacy');
  check(typeof config.reviewer === 'string' && config.reviewer && config.reviewer !== config.operator, 'Pin the independent reviewer');
  check(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(config.sshAlias ?? '') &&
    typeof config.sshHostKeyAlias === 'string' && config.sshHostKeyAlias && !/[\r\n]/.test(config.sshHostKeyAlias), 'Pin the existing SSH aliases');
  check(typeof config.expectedRuntimeId === 'string' && config.expectedRuntimeId &&
    /^SHA256:[A-Za-z0-9+/]{43}$/.test(config.expectedSshFingerprint ?? ''), 'Pin the independently trusted runtime/key');
  check(HASH.test(config.settingsHash ?? '') && SHA.test(config.previousRevision ?? ''), 'Pin settings and source baseline');
  check(config.draftSettings && typeof config.draftSettings === 'object' && !Array.isArray(config.draftSettings),
    'Pin the exact supported nonsecret persisted draft projection separately from DOM settings');
  for (const root of [config.sourceRepository, config.checkoutRoot, fileURLToPath(new URL('../../../', import.meta.url))]) {
    const distance = relative(resolve(root), resolve(config.stateDirectory));
    check(distance && (distance === '..' || distance.startsWith('..' + sep) || isAbsolute(distance)), 'Keep adapter evidence outside source checkouts');
  }
  const semanticSettings = Object.fromEntries(Object.keys(defaultSettingsSelectors).map(key => [key, config.settings[key]]));
  check(Object.values(semanticSettings).every(value => value !== undefined) &&
    hash(JSON.stringify(semanticSettings)) === config.settingsHash, 'Complete semantic settings hash mismatch');
  const session = randomUUID();
  const evidence = resolve(config.stateDirectory, 'adapter-evidence', session);
  const ready = mkdir(evidence, { recursive: true, mode: 0o700 });
  let sequence = 0;
  let discovery;
  let stageScript;
  let primaryCache;
  let staged = false;
  let trustFiles;
  let activeKnownHosts=config.knownHostsFile;
  let freshCache;
  let snapshotStarted = false;
  let retirementAttempted = false;
  const noOp = async () => {};

  // Every adapter receipt is an exclusively created, flushed leaf outside the source checkout.
  const record = async (name, value, bytes = false) => {
    await ready;
    const path = join(evidence, `${String(sequence++).padStart(5, '0')}-${name}${bytes ? '' : '.json'}`);
    await writeFile(path, bytes ? value : serialize(value), { flag: 'wx', mode: 0o600, flush: true });
    return path;
  };

  // Capture a command before accepting its status; no failure is silently retried.
  const run = async (file, args, options = {}) => {
    const started = now();
    let result;
    try { result = await commandRunner(file, args, options); }
    catch (error) {
      result = { exitCode: error.exitCode ?? null, stdout: error.stdout ?? '', stderr: error.stderr ?? '',
        error: { code: error.code, message: error.message } };
    }
    const receipt = await record('command', { file, args, cwd: options.cwd, timeout: options.timeout ?? 30000,
      inputSha256: options.input === undefined ? undefined : hash(options.input), input: options.input,
      started, completed: now(), ...result });
    if (result.exitCode !== 0 || typeof result.stdout !== 'string' || typeof result.stderr !== 'string') {
      throw Object.assign(new Error('Command failed; inspect private receipt ' + receipt), {
        code: 'command-failed', receipt, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, signal: result.signal });
    }
    return { ...result, receipt };
  };
  const git = async (cwd, ...args) => (await run('git', ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', ...args], { cwd })).stdout;
  const gh = async endpoint => JSON.parse((await run('gh', ['api', '--hostname', 'github.com', '--method', 'GET', endpoint])).stdout);

  // A browser response is original witnessed output, never a synthesized status getter.
  const browser = async (operation, plan, control) => {
    await (control?.assertActive ?? noOp)();
    const result = await browserRunner(config, operation, plan, control);
    check(HASH.test(result?.browserReceiptSha256??'')&&hash(readRetirementArtifact(result.browserReceipt))===result.browserReceiptSha256,
      'Original browser receipt changed before acceptance');
    const adapterReceiptSha256=hash(serialize(result));
    const receipt = await record('browser-' + operation, result);
    check(typeof result?.browserReceipt === 'string' && typeof result?.browserJobId === 'string', 'Browser receipt/operation identity missing');
    return { ...result, adapterReceipt: receipt,adapterReceiptSha256 };
  };

  // Pass only complete visible nonsecret settings and exact Start to the DOM-only setup adapter.
  const uiPlan = plan => ({ revision: plan.revision, tree: plan.tree, task: config.setupUrl, text: plan.start,
    hash: plan.startHash, previousHash: config.previousStartHash, settingsHash: config.settingsHash,
    settingsSelectors: defaultSettingsSelectors });

  // Validate the DOM settings and full logical text independently of the model's primary probe.
  const checkUI = (value, expectedHash) => {
    check(value.task === config.setupUrl && value.hash === expectedHash && typeof value.startText === 'string' &&
      (value.observedTaskUrl===config.setupUrl||value.observedTaskUrl===config.setupUrl+'?hostId=local')&&
      hash(logical(value.startText)) === expectedHash && value.settingsHash === config.settingsHash &&
      isDeepStrictEqual(value.settings, semanticSettings) && value.applyDisabled === true &&
      ['All changes saved', 'Draft saved · Not published', 'Published'].includes(value.footer),
    'Visible setup task/settings/Start drift');
    return value;
  };

  // Match the returned payload to the exact completed assistant item and its own nonce-delimited original text.
  const checkEnvelope = (value, nonce, fresh) => {
    const canonical='https://chatgpt.com/local/'+value?.task;
    const observed=value?.observedTaskUrl;
    const routed=!fresh&&value?.taskUrl===config.setupUrl+'?hostId=local'?config.setupUrl:value?.taskUrl;
    check(value && typeof value.rawResponse === 'string' && typeof value.task === 'string' && value.task &&
      typeof value.turn === 'string' && value.turn && typeof value.responseId === 'string' && value.responseId &&
      /^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}$/.test(canonical)&&routed===canonical&&
      (value.taskUrl===canonical||value.taskUrl===observed)&&
      (fresh?canonical!==config.setupUrl&&observed===canonical:
        canonical===config.setupUrl&&(observed===canonical||observed===canonical+'?hostId=local')),
    'Original browser response/task/turn identity missing');
    const begin = 'BEGIN_AGENT_OS_' + nonce, end = 'END_AGENT_OS_' + nonce;
    check(value.rawResponse.split(begin).length === 2 && value.rawResponse.split(end).length === 2,
      'Original response sentinel mismatch');
    const text = value.rawResponse.split(begin)[1].split(end)[0].trim().replace(/^```(?:json)?\s*\n/, '').replace(/\n```$/, '');
    check(isDeepStrictEqual(JSON.parse(text), value.payload) && value.payload.nonce === nonce,
      'Original response differs from supplied payload');
    check(value.payload.kind === (fresh ? 'fresh' : 'probe') &&
      (value.payload.task === undefined || value.payload.task === value.task), 'Completion marker task/kind differs from authenticated browser identity');
    return {...value,taskUrl:routed,observedTaskUrl:observed};
  };

  // Read raw tool disclosures from the exact completed turn, independently of
  // the assistant's copied payload. The browser cannot select an unowned task.
  const primaryFor = async (response, plan, expected, control) => {
    const original=await browser('read-primary',{...uiPlan(plan),readTaskUrl:response.taskUrl,
      primaryTaskId:response.task,primaryTurnId:response.turn,primaryExpected:expected},control);
    check(original.taskId===response.task&&original.turnId===response.turn&&
      isDeepStrictEqual(original.expected,expected)&&original.coverage?.complete===true&&Array.isArray(original.records),'Native evidence turn mismatch or incomplete coverage');
    return original;
  };

  // Bind the complete primary public key to unchanged existing private SSH files; never scan or write trust.
  const checkHost = async primary => {
    check(primary.runtimeId === config.expectedRuntimeId,
      'Runtime/key identity changed; retain pending for independent reconciliation');
    let expectedFingerprint=config.expectedSshFingerprint;
    if(config.runtimeKeyRefresh==='authenticated-same-runtime'){
      check(primaryCache?.primary===primary&&primaryCache.correlated,'Missing original native host provenance');
      if(!primaryCache.hostPin)primaryCache.hostPin=await createAttemptHostPin(config,primaryCache.correlated,evidence);
      const pin=primaryCache.hostPin;
      check(hash(await readRegular(pin.knownHostsFile))===pin.sha256,'Attempt host pin changed');
      activeKnownHosts=pin.knownHostsFile;expectedFingerprint=pin.fingerprint;
      await record('attempt-host-pin',pin);
    }else{
      check(primary.fingerprint===expectedFingerprint,'SSH key changed; explicit same-runtime policy is required');
    }
    const parts = primary.ssh.publicKey.trim().split(/\s+/);
    check(parts.length >= 2 && 'SHA256:' + createHash('sha256').update(Buffer.from(parts[1], 'base64')).digest('base64').replace(/=+$/, '') === expectedFingerprint,
      'Complete public key does not match independently trusted fingerprint');
    const configBytes = await readRegular(config.sshConfig), knownBytes = await readRegular(config.knownHostsFile);
    const actual = { sshConfig: hash(configBytes), knownHosts: hash(knownBytes) };
    check(!trustFiles || isDeepStrictEqual(actual, trustFiles), 'Existing SSH configuration/trust changed during operation');
    const found = await run('ssh-keygen', ['-F', config.sshHostKeyAlias, '-f', activeKnownHosts]);
    const matchedKeys = found.stdout.split(/\r?\n/).filter(line => line && !line.startsWith('#'));
    check(matchedKeys.length > 0 && matchedKeys.every(line => {
      const fields = line.trim().split(/\s+/);
      return fields.length >= 3 && fields[1] === parts[0] && fields[2] === parts[1];
    }), 'Configured known-hosts entry does not contain the independently bound complete key');
    trustFiles = actual;
    await record('ssh-binding', { runtimeId: primary.runtimeId, fingerprint: primary.fingerprint, publicKey: primary.ssh.publicKey,
      sshHostKeyAlias: config.sshHostKeyAlias, files: actual, receipt: found.receipt });
  };

  // Strict checking uses only the existing owner trust file and exact existing HostKeyAlias.
  const ssh = async (script, args = [], control = {}) => {
    await (control.assertActive ?? noOp)();
    return run('ssh', ['-F', config.sshConfig, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'UpdateHostKeys=no', '-o', 'GlobalKnownHostsFile=none', '-o', 'UserKnownHostsFile=' + activeKnownHosts,
      '-o', 'HostKeyAlias=' + config.sshHostKeyAlias, '-o', 'ConnectTimeout=10', config.sshAlias,
      'bash', '--noprofile', '--norc', '-s', '--', ...args], { input: script, timeout: 120000 });
  };

  // Fresh read-only SSH source evidence may advance only after this adapter's journal-controlled staging.
  const remoteSource = async control => {
    const script = 'set -euo pipefail\ncd /workspace/agent-os\ngit_safe() { git --no-replace-objects -c core.hooksPath=/dev/null "$@"; }\nprintf "%s\\n" "$(git_safe rev-parse HEAD)" "$(git_safe symbolic-ref --short HEAD)" "$(git_safe remote get-url origin)" "$(git_safe rev-parse --show-toplevel)"\ngit_safe --no-optional-locks status --porcelain --untracked-files=all --ignored=traditional\n';
    const result = await ssh(script, [], control);
    const lines = result.stdout.replace(/\r\n/g, '\n').split('\n');
    check(lines[0] === (staged ? discovery.revision : config.previousRevision) && lines[1] === 'work' &&
      lines[2] === ORIGIN && lines[3] === '/workspace/agent-os' && lines.slice(4).join('\n') === '',
    'Remote source is dirty, unknown or not journal-staged');
    return { revision: lines[0], clean: true, receipt: result.receipt };
  };

  // Revalidate owner-published source/CI and a separately produced immutable review packet on every discovery.
  const discover = async () => {
    const origin = (await git(config.sourceRepository, 'remote', 'get-url', 'origin')).trim();
    check([ORIGIN, 'git@github.com:' + REPO + '.git', 'ssh://git@github.com/' + REPO + '.git'].includes(origin), 'Declared source origin mismatch');
    await git(config.sourceRepository, 'fetch', '--no-tags', 'origin', 'refs/heads/main');
    const revision = (await git(config.sourceRepository, 'rev-parse', 'FETCH_HEAD')).trim();
    check(SHA.test(revision), 'Invalid fetched main revision');
    const main = (await git(config.sourceRepository, 'ls-remote', '--exit-code', 'origin', 'refs/heads/main')).trim().split(/\s+/)[0];
    check(main === revision, 'Owner main changed during discovery');
    await mkdir(config.checkoutRoot, { recursive: true, mode: 0o700 });
    const candidate = resolve(config.checkoutRoot, revision);
    try {
      const stat = await lstat(candidate);
      check(stat.isDirectory() && !stat.isSymbolicLink(), 'Candidate checkout is redirected');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await git(config.sourceRepository, 'worktree', 'add', '--detach', candidate, revision);
    }
    check(await realpath(candidate) === candidate, 'Candidate checkout canonical path mismatch');
    const actual = (await git(candidate, 'rev-parse', 'HEAD')).trim();
    const tree = (await git(candidate, 'rev-parse', 'HEAD^{tree}')).trim();
    check(actual === revision && SHA.test(tree) && (await git(candidate, 'rev-parse', '--abbrev-ref', 'HEAD')).trim() === 'HEAD' &&
      await git(candidate, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--ignored=traditional') === '',
    'Candidate is not the clean detached exact source');
    const reviewFile = resolve(config.reviewDirectory, revision + '.json');
    const reviewBytes = await readRegular(reviewFile), review = JSON.parse(reviewBytes);
    check(review.decision === 'ACCEPT' && review.independent === true && review.reviewer === config.reviewer &&
      review.revision === revision && review.tree === tree && typeof review.receipt === 'string' && review.receipt,
    'Independent current source/tree acceptance missing');
    const enrollment = JSON.parse(await readRegular(config.promotionEnrollment));
    check(enrollment.repo === REPO && enrollment.policy?.mode === 'verified-main', 'Existing verified-main enrollment policy required');
    let proof;
    const proofPrevious = revision === config.previousRevision
      ? (await git(candidate, 'rev-parse', revision + '^')).trim() : config.previousRevision;
    check(SHA.test(proofPrevious), 'Missing verified-main proof baseline');
    try { proof = await prove({ checkout: candidate, repo: REPO, revision, previous: proofPrevious, policy: enrollment.policy }); }
    catch (error) { await record('trust-proof-failed', { code: error.code, message: error.message }); throw error; }
    check(proof.tree === tree && Number.isSafeInteger(proof.runId) && Number.isSafeInteger(proof.attempt), 'Exact promotion proof mismatch');
    const mainResponse = await gh('repos/' + REPO + '/git/ref/heads/main');
    const runResponse = await gh('repos/' + REPO + '/actions/runs/' + proof.runId + '/attempts/' + proof.attempt);
    const jobsResponse = await gh('repos/' + REPO + '/actions/runs/' + proof.runId + '/attempts/' + proof.attempt + '/jobs?per_page=100');
    check(mainResponse.object?.sha === revision && runResponse.head_sha === revision && runResponse.head_branch === 'main' &&
      runResponse.event === 'push' && runResponse.conclusion === 'success' && runResponse.actor?.login === 'Amitdvl' &&
      runResponse.triggering_actor?.login === 'Amitdvl' && jobsResponse.jobs?.length === 2 &&
      ['windows-latest', 'macos-15'].every(platform => jobsResponse.jobs.some(job => job.name === 'Validate and test on ' + platform &&
        job.head_sha === revision && job.conclusion === 'success' && job.steps.every(step => step.conclusion === 'success'))),
    'Retained exact owner/main/hosted proof drifted');
    const proofReceipt = await record('trust-proof', { proof, reviewFile, reviewSha256: hash(reviewBytes) });
    const start = logical(await git(candidate, 'show', revision + ':templates/instructions/cloud-start.md'));
    const oldStart = logical(await git(candidate, 'show', config.previousRevision + ':templates/instructions/cloud-start.md'));
    const helperPath = 'scripts/cloud-publication/unattended/verify-runtime.sh';
    const helperPresent = (await git(candidate, 'ls-tree', revision, '--', helperPath)).trim();
    const helperInSource = !!helperPresent &&
      (await git(candidate, 'show', revision + ':' + helperPath)).replace(/\r/g, '') ===
      (await readRegular(fileURLToPath(new URL('./verify-runtime.sh', import.meta.url)))).toString().replace(/\r/g, '');
    check(hash(oldStart) === config.previousStartHash, 'Previous committed Start differs from the declared baseline');
    stageScript = (await git(candidate, 'show', revision + ':scripts/cloud-publication/stage.sh')).replace(/\r\n/g, '\n');
    check(stageScript.startsWith('set -euo pipefail\n'), 'Reviewed staging helper is unavailable');
    config.reviewFile = reviewFile;
    discovery = { revision, tree, checkout: { path: candidate, revision, tree, clean: true, detached: true },
      main: { repository: REPO, branch: 'main', revision },
      ci: { revision, conclusion: 'success', ownerVerified: true, workflowVerified: true, receipt: proofReceipt,
        jobs: [{ platform: 'windows', conclusion: 'success' }, { platform: 'macos', conclusion: 'success' }] },
      review, reviewSha256: hash(reviewBytes), start, startHash: hash(start), previousStartHash: hash(oldStart), helperInSource };
    return clone(discovery);
  };

  // Cache only primary configuration/status for five minutes; DOM and strict SSH evidence are always fresh.
  const inspect = async (_plan, control = {}) => {
    check(discovery, 'Discover the exact reviewed release before inspecting setup');
    const expectedHash = primaryCache?.applied ? discovery.startHash : config.previousStartHash;
    const plan = { ...config, ...discovery, setupUrl: config.setupUrl, previousVersion: config.previousVersion,
      previousRevision: config.previousRevision, settings: config.settings, draftSettings: config.draftSettings,
      currentRevision: staged ? discovery.revision : config.previousRevision,
      probeStartHash: expectedHash };
    const ui = checkUI(await browser('inspect', uiPlan(plan), control), expectedHash);
    const signature = hash(JSON.stringify({ hash: ui.hash, settings: ui.settings, footer: ui.footer }));
    const elapsed = primaryCache ? now() - primaryCache.at : Infinity;
    if (!primaryCache || elapsed < 0 || elapsed >= Math.min(config.probeCacheMs ?? 300000, 300000) || primaryCache.signature !== signature) {
      const nonce = randomBytes(24).toString('hex');
      // Probe the actual current checkout, which can still be the predecessor.
      // Missing, redirected or different blobs retain the embedded fallback.
      let probeHelperInSource = true;
      for (const file of probeSourceChain()) {
        const entry = (await git(discovery.checkout.path, 'ls-tree', plan.currentRevision, '--', file.path)).trim();
        if (!/^100(?:644|755) blob [a-f0-9]{40}\t/.test(entry) ||
            (await git(discovery.checkout.path, 'show', plan.currentRevision + ':' + file.path)).replace(/\r\n/g, '\n') !== file.source) {
          probeHelperInSource = false; break;
        }
      }
      const probePlan = { ...plan, nonce, probeHelperInSource };
      const prompt = probeBuilder(probePlan, nonce);
      const result = checkEnvelope(await browser('probe', { ...uiPlan(probePlan), nonce, prompt, promptHash: hash(prompt), timeoutMs: 600000 }, control), nonce, false);
      const original=await primaryFor(result,probePlan,{status:1,draft:1,commands:1},control);
      const correlated=correlateProbe(original,probePlan,result.payload);
      const primary = probeValidator(correlated.payload, probePlan);
      await record('primary-correlation',correlated.provenance);
      await record('primary-probe', primary);
      primaryCache = { primary, correlated, signature, at: now(), applied: expectedHash === discovery.startHash, receipt: result.adapterReceipt };
    }
    await checkHost(primaryCache.primary);
    const source = await remoteSource(control);
    const primary = primaryCache.primary;
    return { ready: true, hash: ui.hash, settings: clone(config.settings), receipt: ui.adapterReceipt,
      task: { id: new URL(config.setupUrl).pathname.split('/').at(-1), url: config.setupUrl, sourceConfig: primary.status.source_config_id,
        sourceVersion: primary.status.source_config_version_id, latestVersion: primary.status.latest_published_config_version_id,
        baseVersion: primary.draft.baseVersion, runtimeId: primary.runtimeId, revision: source.revision, clean: true },
      primaryReceipt: primaryCache.receipt, sourceReceipt: source.receipt };
  };

  // Run only the reviewed ordinary-file staging helper with strict host checking and the original exact baseline.
  const sshStage = async (plan, control = {}) => {
    check(discovery?.revision === plan.revision && discovery.tree === plan.tree, 'Stage plan differs from discovered source');
    check(primaryCache, 'A current authenticated primary host binding is required before SSH staging');
    await checkHost(primaryCache.primary);
    check(typeof stageScript === 'string', 'Reviewed source staging helper is missing');
    await (control.assertActive ?? noOp)();
    const result = await ssh(stageScript, [plan.revision, 'apply', config.previousRevision], control);
    check(result.stdout.trim() === plan.revision, 'Stage helper did not return the exact reviewed source');
    staged = true;
    const source = await remoteSource(control);
    return { revision: source.revision, clean: true, exitCode: 0, receipt: result.receipt };
  };

  // Apply only exact full Start through the dedicated setup; refresh primary proof after the runtime/config transition.
  const applyStart = async (plan, control = {}) => {
    check(staged && primaryCache, 'Stage and authenticate the setup before applying Start');
    await checkHost(primaryCache.primary);
    await remoteSource(control);
    const result = checkUI(await browser('apply-start', uiPlan(plan), control), plan.startHash);
    primaryCache = { applied: true, at: 0, signature: null };
    return { applied: true, hash: result.hash, receipt: result.adapterReceipt };
  };

  // Save once, then obtain the new version exclusively from one untouched fresh task's supported primary evidence.
  const snapshot = async (plan, control = {}) => {
    check(!snapshotStarted && staged && primaryCache?.primary, 'Snapshot already attempted or primary setup proof missing');
    await checkHost(primaryCache.primary);
    await remoteSource(control);
    await (control.assertActive ?? noOp)();
    snapshotStarted = true;
    await record('snapshot-intent', { attemptNonce: plan.nonce, revision: plan.revision, sourceConfig: config.sourceConfig,
      previousVersion: config.previousVersion, reviewSha256: plan.reviewSha256 });
    const saved = checkUI(await browser('publish', uiPlan(plan), control), plan.startHash);
    check(saved.footer === 'Published' && saved.witness?.published === true && saved.witness.saveDisabled === true &&
      saved.witness.applyDisabled === true, 'Dedicated snapshot publication is uncertain');
    primaryCache = undefined;
    const nonce = hash(plan.nonce + ':fresh').slice(0, 48);
    const freshPlan = { ...plan, nonce, helperInSource: discovery.helperInSource };
    const prompt = freshBuilder(freshPlan, nonce);
    const response = checkEnvelope(await browser('verify-fresh', { ...uiPlan(freshPlan), nonce, attemptNonce:plan.nonce,
      prompt, promptHash: hash(prompt), timeoutMs: 720000 }, control), nonce, true);
    const native=await primaryFor(response,freshPlan,{status:2,commands:1},control);
    const primaryUI = { nonce, task: response.task, startText: response.startText, startHash: response.startHash,
      applyDisabled: response.applyDisabled, repository: REPO, footer: response.startedFrom === 'agent-os' ? 'Started from agent-os' : null,native };
    const commands=native.records.filter(item=>item.kind==='commands');
    check(commands.length===1,'Missing original fresh command output');
    const originalArchive=parseFreshCommandOutput(commands[0].output,freshPlan);
    for(const field of ['archiveBase64','archiveSha256'])if(response.payload[field]!==undefined)
      check(response.payload[field]===originalArchive[field],'Legacy archive copy differs from native stdout');
    const payload={...response.payload,task:response.task,archiveBase64:originalArchive.archiveBase64,archiveSha256:originalArchive.archiveSha256};
    const normalized = await freshValidator(payload, freshPlan, primaryUI);
    check(normalized.sourceVersion === normalized.latestVersion && normalized.sourceVersion !== config.previousVersion,
      'Fresh primary evidence did not establish a new current publication');
    const archive = Buffer.from(originalArchive.archiveBase64, 'base64');
    const archivePath = await record('fresh-original.json.gz', archive, true);
    const fullReceipt = await record('fresh-validated', normalized);
    const normalizedForDriver = { ...normalized, task: response.task, attemptNonce: plan.nonce, primary: true, receipt: fullReceipt };
    delete normalizedForDriver.files;
    delete normalizedForDriver.primaryArtifact;
    const o=native.ownership;
    check(o&&response.ownership&&o.verificationJobId===response.browserJobId&&o.primaryJobId===native.browserJobId&&
      isDeepStrictEqual({...o,primaryJobId:undefined},{...response.ownership,primaryJobId:undefined})&&
      o.attemptNonce===plan.nonce&&o.freshNonce===nonce&&o.task===response.task&&o.turn===response.turn&&
      o.url===response.taskUrl&&o.buildId===config.publisherBuildId,'Original fresh tab ownership missing');
    const evidence=[{path:archivePath,sha256:hash(archive)},{path:fullReceipt,sha256:hash(serialize(normalized))},
      {path:response.adapterReceipt,sha256:response.adapterReceiptSha256},{path:native.adapterReceipt,sha256:native.adapterReceiptSha256},
      {path:response.browserReceipt,sha256:response.browserReceiptSha256},{path:native.browserReceipt,sha256:native.browserReceiptSha256}];
    for(const entry of evidence)check(hash(readRetirementArtifact(entry.path))===entry.sha256,'Original cleanup evidence changed before acceptance');
    normalizedForDriver.retirement={ownership:clone(o),evidence};
    freshCache = { attemptNonce: plan.nonce, revision: plan.revision, sourceConfig: plan.sourceConfig, startHash: plan.startHash,
      version: normalized.sourceVersion, result: normalizedForDriver, receipt: fullReceipt,
      receiptHash: hash(await readRegular(fullReceipt)), archivePath, archiveHash: hash(archive) };
    return { published: true, hash: plan.startHash, task: { id: plan.task.id }, witness: { attemptNonce: plan.nonce,
      taskId: plan.task.id, sourceConfig: plan.sourceConfig, previousVersion: plan.previousVersion,
      version: normalized.sourceVersion, receipt: saved.adapterReceipt, freshReceipt: fullReceipt, archivePath } };
  };

  // Reuse the exact same immutable fresh result; never launch another task or model turn during driver verification.
  const verifyFresh = async plan => {
    check(freshCache && freshCache.attemptNonce === plan.nonce && freshCache.revision === plan.revision &&
      freshCache.sourceConfig === plan.sourceConfig && freshCache.startHash === plan.startHash &&
      freshCache.version === plan.publication?.version, 'No matching single-attempt fresh qualification exists');
    check(hash(await readRegular(freshCache.receipt)) === freshCache.receiptHash &&
      hash(await readRegular(freshCache.archivePath)) === freshCache.archiveHash, 'Immutable fresh evidence changed');
    return clone(freshCache.result);
  };

  // Retire one proven owned page only after the driver's immutable accepted generation exists.
  const retireFresh = async (plan,control={}) => {
    check(!retirementAttempted,'Retirement already attempted; reconcile without replay');
    const fresh=await verifyFresh(plan);
    check(isDeepStrictEqual(plan.fresh?.retirement,fresh.retirement),'Accepted fresh retirement evidence changed');
    const ticket={schemaVersion:1,ownership:fresh.retirement.ownership,sourceConfig:plan.sourceConfig,
      publishedVersion:plan.publication.version,revision:plan.revision,tree:plan.tree,
      acceptance:plan.acceptance,evidence:fresh.retirement.evidence};
    const ticketPath=await record('fresh-retirement-ticket',ticket);
    const retirement={ticketPath,ticketSha256:hash(readRetirementArtifact(ticketPath)),ownership:ticket.ownership};
    validateRetirement(retirement,{stateDirectory:config.stateDirectory,setupUrl:config.setupUrl,sourceConfig:config.sourceConfig,
      revision:plan.revision,tree:plan.tree,attemptNonce:plan.nonce,buildId:config.publisherBuildId});
    await (control.assertActive??noOp)();
    retirementAttempted=true;
    const result=await browser('retire-fresh',{...uiPlan(plan),attemptNonce:plan.nonce,retirement},control);
    check(['closed','preserved','pending'].includes(result.status)&&result.modelTurns===0&&
      isDeepStrictEqual(result.ownership,ticket.ownership)&&[0,1].includes(result.removeCalls),
    'Retirement result is uncertain');
    return {status:result.status,reason:result.reason,removeCalls:result.removeCalls,modelTurns:0,
      ownership:ticket.ownership,ticketPath,ticketSha256:retirement.ticketSha256,receipt:result.adapterReceipt};
  };

  return { discover, inspect, sshStage, applyStart, snapshot, verifyFresh,retireFresh,
    recordEvidence: (name, data) => record('driver-' + name, data), evidenceDirectory: evidence };
}
