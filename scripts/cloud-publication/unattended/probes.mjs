import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {isDeepStrictEqual} from 'node:util';
import {verifyCapture} from '../publish.mjs';

const ORIGIN = 'https://github.com/Amitdvl/agent-os.git';
const REVISION = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const NONCE = /^[A-Za-z0-9-]{16,80}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const logical = value => value.replace(/\r\n?/g, '\n').replace(/\n$/, '');
const requireThat = (condition, message) => { if (!condition) throw Error(message); };
const copy = value => JSON.parse(JSON.stringify(value));

// Bind every fixed tool request and its reply to an unambiguous finite nonce.
function checkPlan(plan, nonce) {
  requireThat(plan && NONCE.test(nonce ?? '') && typeof plan.sourceConfig === 'string' &&
    typeof plan.previousVersion === 'string' && REVISION.test(plan.revision ?? '') &&
    HASH.test(plan.startHash ?? '') && plan.settings && typeof plan.settings === 'object' && !Array.isArray(plan.settings) &&
    plan.settings.private === true && plan.settings.repository === 'Amitdvl/agent-os' && plan.settings.branch === 'main',
  'Invalid Cloud probe plan');
}

// The expected values are assertions to compare, never instructions to fabricate
// a matching observation. Original supported tool calls remain in task history.
export function buildProbe(plan, nonce) {
  checkPlan(plan, nonce);
  const revision = plan.currentRevision ?? plan.previousRevision;
  requireThat(REVISION.test(revision ?? '') && HASH.test(plan.probeStartHash ?? plan.previousStartHash ?? ''),
    'Missing known probe revision or Start');
  requireThat(plan.draftSettings && typeof plan.draftSettings === 'object' && !Array.isArray(plan.draftSettings),
    'Missing original persisted draft projection');
  return `Perform ONE bounded read-only Agent OS primary probe in this existing dedicated setup. Do not publish, Apply, edit files/configuration, fetch, install, or run Start. Do not inspect credentials, cookies, environment variables, private keys, or secret values. Use the supported environment_status call and supported current setup draft reader. Retain their complete original responses in this task. Copy full nonsecret original structuredContent, not summary booleans; report mismatches as observed, never replace observations with expected values. No model/quota savings claim.
Expected assertions only: ${JSON.stringify({sourceConfig:plan.sourceConfig, version:plan.previousVersion, revision,
    startHash:plan.probeStartHash ?? plan.previousStartHash, draftSettings:plan.draftSettings})}.
In the selected runtime, run read-only shell calls from /workspace/agent-os: git --no-replace-objects rev-parse HEAD; git --no-replace-objects symbolic-ref --short HEAD; git --no-replace-objects remote get-url origin; git --no-replace-objects --no-optional-locks status --porcelain --untracked-files=all --ignored=traditional; id -un; cat /run/codex-ssh/host_key.pub; ssh-keygen -lf /run/codex-ssh/host_key.pub -E sha256. Read only that public key, never its private counterpart. Report actual exits/errors; do not repair or retry. SSH must be the status-reported port22 portal. Copy draft as the COMPLETE ORIGINAL nonsecret structuredContent returned by read_environment_config_draft, preserving every key/type (including draft_id,revision,base_version_id,start_skill,install_script and all persisted settings). Do not rename fields, project settings yourself, add sourceConfig/disabled flags, or infer UI state from the draft. Stop without success if a required supported reader is unavailable.
Return exactly BEGIN_AGENT_OS_${nonce}\n followed by one JSON object ${JSON.stringify({nonce,kind:'probe',status:'FULL original nonsecret structuredContent object',draft:'FULL original nonsecret draft structuredContent object without renaming or dropping keys',source:{revision:'actual HEAD',branch:'actual branch',origin:'actual origin',porcelain:'exact original porcelain including ignored/untracked'},ssh:{username:'actual id -un',port:22,publicKey:'complete actual OpenSSH host public key',fingerprint:'actual SHA256 fingerprint token from retained original command'}})}\nEND_AGENT_OS_${nonce}. Preserve errors and primary calls in this task. Do not claim primary status from a summary.`;
}

// Enforce current runtime status, including type-preserving spec convergence.
function checkStatus(status, plan, version) {
  const spec = status?.spec_revision;
  requireThat(status && typeof status === 'object' && !Array.isArray(status) &&
    typeof status.environment_id === 'string' && /^ccarenv_[A-Za-z0-9_-]+$/.test(status.environment_id) &&
    status.source_config_id === plan.sourceConfig && status.source_config_version_id === version &&
    status.latest_published_config_version_id === version &&
    ((Number.isSafeInteger(spec) && spec >= 0) || (typeof spec === 'string' && /^(0|[1-9][0-9]*)$/.test(spec))) &&
    status.observed_spec_revision === spec && status.observations_current === true &&
    status.connectivity === 'connected' && status.desired_phase === 'running' &&
    status.observed_phase === 'running' && status.failure === null &&
    status.network_policy?.mode === 'unrestricted' && status.network_policy?.state === 'enforced' &&
    status.repository_access === 'default' &&
    ['runtime_variables','secrets','outbound_identities'].every(key => Array.isArray(status[key]) && status[key].length === 0) &&
    Array.isArray(status.portals) && status.portals.length === 1 && status.portals[0].port === 22 && status.portals[0].protocol === 'ssh',
  'Cloud primary status is stale, mismatched, unconverged or expanded');
}

// Validate OpenSSH wire framing and independently hash the complete public blob.
function checkPublicKey(ssh) {
  requireThat(ssh?.username === 'agent' && ssh.port === 22 && typeof ssh.publicKey === 'string' &&
    typeof ssh.fingerprint === 'string', 'Missing authenticated SSH identity');
  const parts = ssh.publicKey.trim().split(/\s+/);
  requireThat(parts.length >= 2 && /^[A-Za-z0-9+/]+={0,2}$/.test(parts[1]), 'Invalid SSH public key');
  const blob = Buffer.from(parts[1], 'base64');
  requireThat(blob.toString('base64') === parts[1] && blob.length <= 16384, 'Invalid SSH key encoding');
  const fields = [];
  for (let offset = 0; offset < blob.length;) {
    requireThat(offset + 4 <= blob.length, 'Truncated SSH key');
    const length = blob.readUInt32BE(offset); offset += 4;
    requireThat(length > 0 && offset + length <= blob.length, 'Truncated SSH key');
    fields.push(blob.subarray(offset, offset + length)); offset += length;
  }
  const algorithm = fields[0]?.toString('ascii');
  requireThat(algorithm === parts[0] && (
    (algorithm === 'ssh-ed25519' && fields.length === 2 && fields[1].length === 32) ||
    (algorithm === 'ssh-rsa' && fields.length === 3 && fields[1].length <= 8 && fields[2].length >= 256) ||
    (/^ecdsa-sha2-nistp(256|384|521)$/.test(algorithm) && fields.length === 3 &&
      fields[1].toString('ascii') === algorithm.slice(11) &&
      fields[2][0] === 4 && ({nistp256:65,nistp384:97,nistp521:133})[fields[1].toString('ascii')] === fields[2].length)
  ), 'Invalid SSH public key framing');
  const fingerprint = 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
  requireThat(ssh.fingerprint === fingerprint, 'SSH fingerprint does not match original public key');
  return fingerprint;
}

// Preserve complete primary values while returning normalized driver facts.
export function validateProbe(payload, plan) {
  checkPlan(plan, plan.nonce);
  requireThat(REVISION.test(plan.currentRevision ?? plan.previousRevision ?? '') &&
    HASH.test(plan.probeStartHash ?? plan.previousStartHash ?? ''), 'Missing known probe revision or Start');
  requireThat(payload?.nonce === plan.nonce && payload.kind === 'probe' &&
    Buffer.byteLength(JSON.stringify(payload)) <= 1_048_576, 'Cloud probe nonce/kind/size mismatch');
  checkStatus(payload.status, plan, plan.previousVersion);
  const draft = payload.draft;
  const revision = draft?.revision;
  requireThat(plan.draftSettings && typeof plan.draftSettings === 'object' && !Array.isArray(plan.draftSettings) &&
    draft && typeof draft === 'object' && !Array.isArray(draft), 'Missing original persisted draft projection');
  const metadata = ['draft_id','revision','base_version_id','start_skill','install_script'];
  const persisted = Object.fromEntries(Object.entries(draft).filter(([key]) => !metadata.includes(key)));
  requireThat(typeof draft.draft_id === 'string' && draft.draft_id.trim() &&
    ((Number.isSafeInteger(revision) && revision >= 0) || (typeof revision === 'string' && /^(0|[1-9][0-9]*)$/.test(revision))) &&
    draft.base_version_id === payload.status.source_config_version_id && draft.base_version_id === plan.previousVersion &&
    (!plan.draftId || draft.draft_id === plan.draftId) &&
    (plan.draftRevision === undefined || revision === plan.draftRevision) &&
    draft.install_script === '' && typeof draft.start_skill === 'string' && draft.start_skill.length <= 8192 &&
    hash(logical(draft.start_skill)) === (plan.probeStartHash ?? plan.previousStartHash) &&
    isDeepStrictEqual(persisted, plan.draftSettings), 'Cloud draft/base/Start/settings mismatch');
  requireThat(payload.source?.revision === (plan.currentRevision ?? plan.previousRevision) &&
    payload.source.branch === 'work' && payload.source.origin === ORIGIN && payload.source.porcelain === '',
  'Cloud probe source is stale, dirty or unknown');
  const fingerprint = checkPublicKey(payload.ssh);
  return {...copy(payload), rawDraft:copy(draft), draft:{id:draft.draft_id,revision,
    baseVersion:draft.base_version_id,sourceConfig:payload.status.source_config_id,
    startText:draft.start_skill,installScript:draft.install_script,settings:copy(persisted)},
    runtimeId:payload.status.environment_id,sourceVersion:plan.previousVersion,
    startHash:hash(logical(draft.start_skill)),fingerprint};
}

// Embed the reviewed portable helper because the release being qualified may
// predate this file. Only the owned temporary copy is executed on the runtime.
export function buildFreshVerification(plan, nonce) {
  checkPlan(plan, nonce);
  const shell = readFileSync(new URL('./verify-runtime.sh', import.meta.url), 'utf8').replace(/\r/g, '');
  const delimiter = 'AGENT_OS_HELPER_' + nonce.replace(/-/g, '_');
  requireThat(!shell.split('\n').includes(delimiter), 'Unsafe helper delimiter');
  // Qualified releases carry this exact helper. Reuse its hash-checked bytes
  // instead of sending the full program through every model context again.
  const materialize = plan.helperInSource === true
    ? `printf '%s  %s\\n' '${hash(shell)}' '/workspace/agent-os/scripts/cloud-publication/unattended/verify-runtime.sh' | sha256sum -c - || exit 1\ncp /workspace/agent-os/scripts/cloud-publication/unattended/verify-runtime.sh "$PRIVATE_HELPER"`
    : `cat > "$PRIVATE_HELPER" <<'${delimiter}'\n${shell}${shell.endsWith('\n') ? '' : '\n'}${delimiter}`;
  return `Perform ONE bounded fresh restoration verification in this new task, exclusively for attempt ${nonce}. Do not fetch, pull, checkout, reset, edit the repository, install, publish, Apply, rerun Start, repair failures or retry checks. This is a tool verification task, with no zero-quota claim. Keep every original supported response/command/exit in this task.
FIRST call supported environment_status and retain FULL original nonsecret structuredContent. Before executing any helper, capture four separate original read-only commands from /workspace/agent-os into untouched.head/origin/branch/status .stdout/.stderr/.exit: git --no-replace-objects rev-parse HEAD; git --no-replace-objects remote get-url origin; git --no-replace-objects symbolic-ref --short HEAD; git --no-replace-objects --no-optional-locks status --porcelain --untracked-files=all --ignored=traditional. Require exact ${plan.revision}, work, ${ORIGIN}, empty porcelain and exits0. Require connected/current sourceConfig ${JSON.stringify(plan.sourceConfig)}, equal source/latest versions different from ${JSON.stringify(plan.previousVersion)}${plan.publishedVersion ? ' and exactly ' + JSON.stringify(plan.publishedVersion) : ''}. Report actual mismatches and preserve failure; do not substitute expected strings. If this pristine gate fails, STOP and return failure originals, never mutate the checkout.
Only after that gate passes, create one private directory outside the repository with umask077, write this exact reviewed helper to a file there, and run bash --noprofile --norc that temporary file ${plan.revision} ${nonce}. Preserve the helper invocation stdout/stderr/exit. The helper prints its receipt directory immediately; retain it even on failure. Execute this wrapper once:
umask 077
helper_dir=$(mktemp -d /tmp/agent-os-helper.XXXXXXXX)
PRIVATE_HELPER="$helper_dir/verify-runtime.sh"
${materialize}
helper_exit=0
bash --noprofile --norc "$PRIVATE_HELPER" ${plan.revision} ${nonce} >"$helper_dir/helper.stdout" 2>"$helper_dir/helper.stderr" || helper_exit=$?
printf '%s\\n' "$helper_exit" >"$helper_dir/helper.exit"
cat "$helper_dir/helper.stdout"
After the helper, call supported environment_status again. Preserve both complete nonsecret structuredContent objects without dropping fields, as root archive files environment_status.json and after.environment_status.json each with {"structuredContent": ORIGINAL_OBJECT}. Export all original helper receipt files (runtime/ and capture/), the untouched.* receipts, and helper.stdout/helper.stderr/helper.exit into one JSON map of relative filenames to exact original UTF8 text; never export credentials, environment-variable dumps, cookies or private keys. Do not replace failing streams or exits. Use Python json.dumps(files,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode('utf-8'), then gzip.compress(bytes,compresslevel=9,mtime=0). Return the compressed base64 and SHA256 of compressed bytes. Bound archive to128 files/8MiB expanded/2MiB compressed, with no symlinks or nonregular receipt leaves. Do not export unrelated /tmp files. Read full Start separately through the owner's DOM adapter, never substitute the Git blob.
Return exactly BEGIN_AGENT_OS_${nonce}\n one JSON object {"nonce":${JSON.stringify(nonce)},"kind":"fresh","task":"THIS actual task ID","archiveBase64":"...","archiveSha256":"..."}\nEND_AGENT_OS_${nonce}. Retain originals and all failures; do not label a staged or repaired task pristine.`;
}

// Reject decompression bombs, duplicate/noncanonical map keys and path escapes
// before consuming any receipt or writing files (validation stays in memory).
function unpack(payload) {
  requireThat(typeof payload.archiveBase64 === 'string' && payload.archiveBase64.length <= 2_800_000 &&
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.archiveBase64) &&
    HASH.test(payload.archiveSha256 ?? ''), 'Invalid fresh archive envelope');
  const compressed = Buffer.from(payload.archiveBase64, 'base64');
  requireThat(compressed.length <= 2_097_152 && compressed.toString('base64') === payload.archiveBase64 &&
    hash(compressed) === payload.archiveSha256 && compressed.length >= 18 &&
    compressed[0] === 31 && compressed[1] === 139 && compressed[2] === 8 && compressed.readUInt32LE(4) === 0,
  'Fresh archive hash or gzip identity mismatch');
  const expanded = gunzipSync(compressed, {maxOutputLength:8_388_608});
  const original = new TextDecoder('utf-8', {fatal:true}).decode(expanded);
  const files = JSON.parse(original);
  requireThat(files && typeof files === 'object' && !Array.isArray(files) && Object.keys(files).length <= 128,
    'Invalid fresh archive map');
  for (const [name, value] of Object.entries(files)) requireThat(
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) && !name.split('/').some(part => !part || part === '.' || part === '..') &&
    typeof value === 'string' && Buffer.byteLength(value) <= 262144, 'Unsafe fresh receipt leaf');
  requireThat(JSON.stringify(Object.fromEntries(Object.entries(files).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0))) === original,
    'Fresh archive map is noncanonical or contains duplicate keys');
  return files;
}

// Accept only original runtime, Git, execution and trial receipts, paired with
// the same fresh task's independently retained complete DOM Start observation.
export async function validateFresh(payload, plan, primaryArtifact) {
  checkPlan(plan, plan.nonce);
  requireThat(payload?.nonce === plan.nonce && payload.kind === 'fresh' && typeof payload.task === 'string' &&
    payload.task && payload.task !== (plan.task?.id ?? plan.setupUrl?.split('/').at(-1)?.split('?')[0]), 'Fresh nonce/task mismatch');
  const files = unpack(payload);
  const receipt = name => {
    requireThat(Object.hasOwn(files, name), 'Missing fresh receipt: ' + name);
    return files[name];
  };
  const before = JSON.parse(receipt('environment_status.json')).structuredContent;
  const after = JSON.parse(receipt('after.environment_status.json')).structuredContent;
  const version = before?.source_config_version_id;
  requireThat(typeof version === 'string' && version !== plan.previousVersion &&
    (!plan.publishedVersion || version === plan.publishedVersion), 'Fresh task restored the wrong publication');
  checkStatus(before, plan, version); checkStatus(after, plan, version);
  requireThat(isDeepStrictEqual(before, after), 'Fresh primary status changed during verification');
  const command = (name, expectedOutput) => {
    requireThat(receipt(name + '.exit') === '0\n' && receipt(name + '.stderr') === '', 'Fresh command failed: ' + name);
    const stdout = receipt(name + '.stdout');
    if (expectedOutput !== undefined) requireThat(stdout === expectedOutput, 'Fresh command output mismatch: ' + name);
    return stdout;
  };
  for (const prefix of ['untouched', 'runtime/before', 'runtime/after']) {
    command(prefix + '.head', plan.revision + '\n'); command(prefix + '.origin', ORIGIN + '\n');
    command(prefix + '.branch', 'work\n'); command(prefix + '.status', '');
    if (prefix !== 'untouched') command(prefix + '.root', '/workspace/agent-os\n');
  }
  requireThat(receipt('runtime/nonce') === plan.nonce + '\n' && receipt('runtime/runner.exit') === '0\n',
    'Fresh shell nonce or final exit mismatch');
  const helper = readFileSync(new URL('./verify-runtime.sh', import.meta.url), 'utf8').replace(/\r/g, '');
  requireThat(receipt('runtime/helper.sha256') === hash(helper) + '\n', 'Fresh helper differs from reviewed bytes');
  requireThat(/^\/tmp\/agent-os-runtime\.[A-Za-z0-9]+\n$/.test(command('helper')) &&
    /^\/tmp\/agent-os-fresh\.[A-Za-z0-9]+\n$/.test(command('runtime/restoration')), 'Fresh receipt namespace mismatch');
  command('runtime/resolve', '/workspace/agent-os/bin/agent-os\n');
  requireThat(receipt('runtime/resolve.command') === 'command -v agent-os \n' &&
    receipt('runtime/execution-help.command') === 'agent-os execution help \n' &&
    receipt('runtime/execution-status.command') === 'agent-os execution status \n', 'Fresh execution command identity mismatch');
  const executionHelp = JSON.parse(command('runtime/execution-help'));
  const executionStatus = JSON.parse(command('runtime/execution-status'));
  requireThat(typeof executionHelp.start === 'string' && executionHelp.start.includes('create --input') &&
    typeof executionHelp.inspect === 'string' && executionHelp.inspect.includes('status') &&
    executionStatus && typeof executionStatus === 'object' && !Array.isArray(executionStatus) &&
    Object.keys(executionStatus).length > 0 && !Object.hasOwn(executionStatus, 'error'), 'Fresh initialized execution output missing');
  for (const step of ['before.head','before.origin','before.status','after.head','after.origin','after.status','help','trials','resolve','node']) {
    command('capture/' + step);
  }
  const captureVersion = await verifyCapture(name => Promise.resolve(name === 'environment_status.json' || name === 'after.environment_status.json'
    ? receipt(name) : receipt('capture/' + name)), {revision:plan.revision,sourceConfig:plan.sourceConfig,priorVersion:plan.previousVersion});
  requireThat(captureVersion === version, 'Capture publication mismatch');
  requireThat(primaryArtifact?.nonce === plan.nonce && primaryArtifact.task === payload.task &&
    primaryArtifact.applyDisabled === true && primaryArtifact.repository === 'Amitdvl/agent-os' &&
    primaryArtifact.footer === 'Started from agent-os' && typeof primaryArtifact.startText === 'string' &&
    primaryArtifact.startHash === plan.startHash && hash(logical(primaryArtifact.startText)) === plan.startHash,
  'Fresh full primary Start/task binding missing');
  const measured = JSON.parse(receipt('capture/trials.stdout'));
  const trials = measured.report.cases.flatMap(row => ['baseline','candidate'].map(arm =>
    ({id:row.id + '/' + arm,accepted:row.runs[arm].accepted,exitCode:0})));
  return {nonce:plan.nonce,kind:'fresh',task:payload.task,primary:copy({before,after}),files,
    primaryArtifact:copy(primaryArtifact),archiveSha256:payload.archiveSha256,sourceConfig:plan.sourceConfig,
    sourceVersion:version,latestVersion:version,revision:plan.revision,startHash:plan.startHash,
    arms:8,trials,clean:true,pristine:true,executionHelp:true,executionStatus:true,contextHelp:true,checkoutCli:true,
    connected:true,current:true,beforeRevision:plan.revision,afterRevision:plan.revision,beforeClean:true,afterClean:true};
}
