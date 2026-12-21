import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {isDeepStrictEqual} from 'node:util';
import {verifyCapture} from '../publish.mjs';
import {buildProbeCommand} from './probe-command.mjs';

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
  const command=buildProbeCommand({...plan,nonce},nonce);
  return `Perform ONE bounded Agent OS primary probe in this existing dedicated setup. Do not publish, Apply, edit repository/settings, fetch, install, or run Start. Never inspect credentials, cookies, environment-variable dumps, private keys or secret values. Use the supported environment_status call and current setup draft reader once each, retaining full original nonsecret results. Do not rename fields or replace observations with expected values. Expected assertions only, never replace observations with expected values: ${JSON.stringify({sourceConfig:plan.sourceConfig,version:plan.previousVersion,revision,startHash:plan.probeStartHash??plan.previousStartHash,draftSettings:plan.draftSettings})}.
Then execute exactly ONE native shell command below, without prefix/suffix/rewriting or separate shell queries. It guards pristine source, runs execution status first, creates a tracked private preflight contract, reads only the public /run/codex-ssh/host_key.pub and source identity, rechecks them, and closes only after verified success. Its private temporary evidence and execution records are authorized; no source/settings edits are authorized. Use the supported writable execution context for these private records. Preserve nonzero exits and do not repair/retry checks. The owner browser will independently read the raw native tool and command outputs.
BEGIN_EXACT_NATIVE_COMMAND
${command}
END_EXACT_NATIVE_COMMAND
Use only the two required environment tools and the one fixed native command. Do not call Codex Tasks metadata, task-discovery tools or Question. The controller already owns the task identity; you do not need it. On a required-call failure retain its original result and stop without seeking metadata or asking a question. Return only BEGIN_AGENT_OS_${nonce}\n one JSON object {"nonce":${JSON.stringify(nonce)},"kind":"probe"}\nEND_AGENT_OS_${nonce}. Do not copy full status, draft, source, public key, command output or archive into your final reply. No token/quota savings claim.`;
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

// One native command creates every shell receipt and its canonical archive itself.
// Older releases receive complete pinned bytes; newer releases reuse the exact helper.
export function buildFreshCommand(plan, nonce) {
  checkPlan(plan, nonce);
  const shell = readFileSync(new URL('./verify-runtime.sh', import.meta.url), 'utf8').replace(/\r/g, '');
  const delimiter = 'AGENT_OS_HELPER_' + nonce.replace(/-/g, '_');
  requireThat(!shell.split('\n').includes(delimiter), 'Unsafe helper delimiter');
  // Qualified releases carry this exact helper. Reuse its hash-checked bytes
  // instead of sending the full program through every model context again.
  const materialize = plan.helperInSource === true
    ? `printf '%s  %s\\n' '${hash(shell)}' '/workspace/agent-os/scripts/cloud-publication/unattended/verify-runtime.sh' | sha256sum -c - >/dev/null || exit 1\ncp /workspace/agent-os/scripts/cloud-publication/unattended/verify-runtime.sh "$PRIVATE_HELPER"`
    : `cat > "$PRIVATE_HELPER" <<'${delimiter}'\n${shell}${shell.endsWith('\n') ? '' : '\n'}${delimiter}`;
  return `set -euo pipefail
umask 077
helper_dir=$(mktemp -d /tmp/agent-os-helper.XXXXXXXX)
PRIVATE_HELPER="$helper_dir/verify-runtime.sh"
${materialize}
printf '%s  %s\\n' '${hash(shell)}' "$PRIVATE_HELPER" | sha256sum -c - >/dev/null || exit 1
bash --noprofile --norc "$PRIVATE_HELPER" ${plan.revision} ${nonce}`;
}

// A model invokes fixed tools only; it does not assemble archives or synthesize primary receipts.
export function buildFreshVerification(plan, nonce) {
  const command=buildFreshCommand(plan,nonce);
  return `Perform ONE bounded fresh restoration verification for attempt ${nonce}. Do not fetch, pull, checkout, reset, edit repository/configuration, install, publish, Apply, rerun Start, repair or retry. No quota-savings claim. FIRST call supported environment_status and retain its full original nonsecret structuredContent. Require same sourceConfig ${JSON.stringify(plan.sourceConfig)}, connected/current and equal source/latest versions different from ${JSON.stringify(plan.previousVersion)}${plan.publishedVersion ? ' and exactly '+JSON.stringify(plan.publishedVersion) : ''}; stop on mismatch. Then invoke exactly ONE native shell command containing the following exact text, with no prefix, suffix, rewriting, extra shell checks or separate receipt creation. Its helper enforces untouched HEAD/origin/work/clean status, runs execution status first, and creates a private tracked contract only for local functional checks. It preserves failures and exports its own original receipts. Publication, native saved-version and DOM Start acceptance remain with the parent. Do not copy expected observations into files.\nBEGIN_EXACT_NATIVE_COMMAND\n${command}\nEND_EXACT_NATIVE_COMMAND\nAfter this command, call supported environment_status again and retain the complete original response. Original command/output/Success and both native status results will be read independently from this task's activity UI. Do not copy the archive, Base64, hash or command output into your reply; the controller derives those bytes from the original native command output. The controller independently reads full Start through its DOM adapter, never from a Git blob. Use only the two required environment_status calls and the one fixed native command. Do not call Codex Tasks metadata, task-discovery tools or Question. The controller reads task identity from its authenticated browser page; you do not need it. On a required-call failure retain its original result and stop without seeking metadata or asking a question. Return ONLY BEGIN_AGENT_OS_${nonce}\n one JSON object {"nonce":${JSON.stringify(nonce)},"kind":"fresh"}\nEND_AGENT_OS_${nonce}. Retain every failure; do not create a second archive or repair a stale source.`;
}

// Parse only the exact nonce-bound original stdout, never a prose or assistant extraction.
export function parseFreshCommandOutput(output, plan) {
  checkPlan(plan,plan.nonce);
  const begin='BEGIN_AGENT_OS_ARCHIVE_'+plan.nonce+'\n',end='\nEND_AGENT_OS_ARCHIVE_'+plan.nonce+'\n';
  requireThat(typeof output==='string'&&output.startsWith(begin)&&output.endsWith(end)&&output.length<=2_810_000,
    'Missing original native archive markers');
  const text=output.slice(begin.length,-end.length);
  requireThat(!text.includes('\n'),'Ambiguous native archive output');
  const envelope=JSON.parse(text);
  requireThat(envelope?.nonce===plan.nonce&&Number.isInteger(envelope.runnerExit)&&envelope.runnerExit>=0&&envelope.runnerExit<=255&&
    Object.keys(envelope).sort().join(',')==='archiveBase64,archiveSha256,nonce,runnerExit','Invalid native archive envelope');
  unpack(envelope);
  return envelope;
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
  requireThat(files && typeof files === 'object' && !Array.isArray(files) && Object.keys(files).length <= 192,
    'Invalid fresh archive map');
  for (const [name, value] of Object.entries(files)) requireThat(
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) && !name.split('/').some(part => !part || part === '.' || part === '..') &&
    typeof value === 'string' && Buffer.byteLength(value) <= 262144, 'Unsafe fresh receipt leaf');
  requireThat(JSON.stringify(Object.fromEntries(Object.entries(files).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0))) === original,
    'Fresh archive map is noncanonical or contains duplicate keys');
  return files;
}

// Correlate original activity records, with statuses bracketing the one exact native command.
export function correlateFreshPrimary(native, plan, payload) {
  checkPlan(plan,plan.nonce);
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  const call=/^exec-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  requireThat(native?.taskId===payload.task&&uuid.test(payload.task??'')&&uuid.test(native.turnId??'')&&
    isDeepStrictEqual(native.expected,{status:2,commands:1})&&Array.isArray(native.records)&&native.records.length===3,
    'Missing original native command/status activity');
  const calls=new Set();
  for(const record of native.records){
    requireThat(record.taskId===payload.task&&record.turnId===native.turnId&&call.test(record.callId??'')&&
      !calls.has(record.callId)&&Array.isArray(record.groupCallIds)&&record.groupCallIds.includes(record.callId)&&
      typeof record.groupKey==='string'&&record.groupKey.startsWith('activity-agent-activity-group:'),
      'Native command/status attribution mismatch');
    const group=JSON.parse(record.groupKey.slice('activity-agent-activity-group:'.length));
    requireThat(Array.isArray(group)&&group.length===3&&group[0]===payload.task&&group[1]===native.turnId&&
      call.test(group[2]),'Foreign native activity group');
    calls.add(record.callId);
  }
  const [first,command,last]=native.records;
  requireThat(first.kind==='status'&&command.kind==='commands'&&last.kind==='status'&&command.success===true&&
    command.command===buildFreshCommand(plan,plan.nonce),'Original native command differs from reviewed command');
  const envelope=parseFreshCommandOutput(command.output,plan);
  requireThat(envelope.runnerExit===0&&envelope.archiveBase64===payload.archiveBase64&&
    envelope.archiveSha256===payload.archiveSha256,'Original native archive differs from assistant payload or failed');
  const status=record=>{
    const original=JSON.parse(record.rawText);
    requireThat(isDeepStrictEqual(original,record.envelope)&&original.callId===record.callId&&
      original.invocation?.server==='codex_apps'&&original.invocation.tool==='cloud_environment.environment_status'&&
      isDeepStrictEqual(original.invocation.arguments,{})&&original.result?.type==='success',
      'Original native status envelope mismatch');
    const result=original.result;
    const content=value=>{
      requireThat(Array.isArray(value)&&value.length===1&&value[0]?.type==='text'&&typeof value[0].text==='string',
        'Missing original native status representation');
      return JSON.parse(value[0].text);
    };
    const values=[result.structuredContent,content(result.content),result.raw?.structuredContent,content(result.raw?.content)];
    requireThat(values[0]&&typeof values[0]==='object'&&!Array.isArray(values[0])&&
      values.every(value=>isDeepStrictEqual(value,values[0])),'Native status representations disagree');
    return values[0];
  };
  return {before:status(first),after:status(last),commandEnvelope:envelope};
}

// Accept only original runtime, Git, execution and trial receipts, paired with
// the same fresh task's independently retained complete DOM Start observation.
export async function validateFresh(payload, plan, primaryArtifact) {
  checkPlan(plan, plan.nonce);
  // The full Start observation and original native records belong to the
  // authenticated permanent browser page. The model need not discover its ID.
  requireThat(typeof primaryArtifact?.task === 'string' && primaryArtifact.task &&
    (payload?.task === undefined || payload.task === primaryArtifact.task), 'Fresh marker differs from authenticated UI task');
  payload = {...payload, task: primaryArtifact.task};
  requireThat(payload?.nonce === plan.nonce && payload.kind === 'fresh' && typeof payload.task === 'string' &&
    payload.task && payload.task !== (plan.task?.id ?? plan.setupUrl?.split('/').at(-1)?.split('?')[0]), 'Fresh nonce/task mismatch');
  const primary=correlateFreshPrimary(primaryArtifact?.native,plan,payload);
  const files = unpack(payload);
  const receipt = name => {
    requireThat(Object.hasOwn(files, name), 'Missing fresh receipt: ' + name);
    return files[name];
  };
  const {before,after}=primary;
  // Legacy archives may contain native status copies, but they never establish primary provenance.
  for(const [name,original]of [['environment_status.json',before],['after.environment_status.json',after]]){
    if(Object.hasOwn(files,name))requireThat(isDeepStrictEqual(JSON.parse(files[name]).structuredContent,original),
      'Archived status differs from original native status');
  }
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
  const session='cloud-fresh-verification-'+plan.nonce;
  requireThat(receipt('runtime/execution-session')===session+'\n'&&
    receipt('runtime/resolve.command') === 'command -v agent-os \n' &&
    receipt('runtime/execution-help.command') === 'agent-os execution help --session '+session+' \n' &&
    receipt('runtime/execution-status.command') === 'agent-os execution status --session '+session+' \n', 'Fresh execution command identity mismatch');
  const executionHelp = JSON.parse(command('runtime/execution-help'));
  const executionStatus = JSON.parse(command('runtime/execution-status'));
  command('runtime/trial-acceptance','');
  requireThat(typeof executionHelp.start === 'string' && executionHelp.start.includes('create --input') &&
    typeof executionHelp.inspect === 'string' && executionHelp.inspect.includes('status') &&
    isDeepStrictEqual(executionStatus,{status:'untracked'}), 'Fresh initialized execution output missing');
  const lifecycle={};
  for(const step of ['create','start','next','verify','next-complete','finish','final-status']){
    lifecycle[step]=JSON.parse(command('runtime/execution-'+step));
    requireThat(lifecycle[step].tier==='tracked'&&lifecycle[step].owner==='fresh-verifier'&&
      typeof lifecycle[step].id==='string'&&lifecycle[step].id===lifecycle.create.id,
      'Fresh functional contract identity or scope changed');
  }
  const localContract=JSON.parse(receipt('runtime/execution-contract.json'));
  requireThat(localContract.tier==='tracked'&&localContract.owner==='fresh-verifier'&&
    localContract.tasks?.length===1&&localContract.tasks[0].id==='functional'&&
    isDeepStrictEqual(localContract.tasks[0].requires,['local'])&&localContract.requirements?.length===1&&
    localContract.requirements[0].id==='local'&&
    lifecycle.create.complete===false&&lifecycle.start.complete===false&&
    lifecycle['next-complete'].complete===true&&lifecycle.finish.closed==='verified'&&
    lifecycle['final-status'].closed==='verified'&&lifecycle['final-status'].complete===true&&
    !Object.hasOwn(files,'runtime/execution-block.stdout'), 'Fresh functional contract is not verified and closed');
  for (const step of ['before.head','before.origin','before.status','after.head','after.origin','after.status','help','trials','resolve','node']) {
    command('capture/' + step);
  }
  const captureVersion = await verifyCapture(name => Promise.resolve(name === 'environment_status.json' || name === 'after.environment_status.json'
    ? JSON.stringify({structuredContent:name==='environment_status.json'?before:after}) : receipt('capture/' + name)), {revision:plan.revision,sourceConfig:plan.sourceConfig,priorVersion:plan.previousVersion});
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
    functionalSession:session,functionalExecutionId:lifecycle.create.id,functionalContractClosed:true,
    connected:true,current:true,beforeRevision:plan.revision,afterRevision:plan.revision,beforeClean:true,afterClean:true};
}
