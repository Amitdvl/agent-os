import {createHash, randomUUID} from 'node:crypto';
import {lstat, open, readFile, realpath} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {readFileSync} from 'node:fs';

const ROOT = '/workspace/agent-os';
const ORIGIN = 'https://github.com/Amitdvl/agent-os.git';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const CALL = /^exec-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const NONCE = /^[A-Za-z0-9-]{16,80}$/;
const REVISION = /^[a-f0-9]{40}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const logical = value => value.replace(/\r\n?/g, '\n').replace(/\n$/, '');
const clone = value => JSON.parse(JSON.stringify(value));
const requireThat = (condition, message) => { if (!condition) throw Error(message); };
const correlations = new WeakSet();
const git = ['git', '--no-replace-objects', '--no-optional-locks', '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false'];
const commands = [
  {name: 'root', argv: [...git, 'rev-parse', '--show-toplevel']},
  {name: 'revision', argv: [...git, 'rev-parse', 'HEAD']},
  {name: 'branch', argv: [...git, 'symbolic-ref', '--short', 'HEAD']},
  {name: 'origin', argv: [...git, 'remote', 'get-url', 'origin']},
  {name: 'porcelain', argv: [...git, 'status', '--porcelain', '--untracked-files=all', '--ignored=traditional']},
  {name: 'username', argv: ['id', '-un']},
  {name: 'publicKey', argv: ['cat', '/run/codex-ssh/host_key.pub']},
  {name: 'fingerprint', argv: ['ssh-keygen', '-lf', '/run/codex-ssh/host_key.pub', '-E', 'sha256']}
];

// Only validated nonce/revision assertions enter this literal program. Source
// and key queries are reads; its sole writes are private evidence and the one
// tracked preflight contract. Git optional writes/hooks/fsmonitor are disabled.
export function buildEmbeddedProbeCommand(plan, nonce) {
  requireThat(plan && NONCE.test(nonce ?? '') && (plan.nonce === undefined || plan.nonce === nonce) &&
    REVISION.test(plan.currentRevision ?? plan.previousRevision ?? ''), 'Invalid probe command nonce or known revision');
  return `cd /workspace/agent-os && export PATH="$PWD/bin:$PATH" && python3 -I - <<'AGENT_OS_READ_ONLY_PROBE'
import json
import os
import pathlib
import subprocess
import sys
import tempfile

nonce = ${JSON.stringify(nonce)}
expected_revision = ${JSON.stringify(plan.currentRevision ?? plan.previousRevision)}
queries = json.loads(${JSON.stringify(JSON.stringify(commands))})
session = "cloud-probe-" + nonce
receipt = pathlib.Path(tempfile.mkdtemp(prefix="agent-os-probe.", dir="/tmp"))
records = []
errors = []
created = False
closed = False
def save(name, value):
    path = receipt / name
    with path.open("x", encoding="utf-8", newline="\\n") as stream:
        stream.write(json.dumps(value, sort_keys=True, separators=(",", ":")))
        stream.flush()
        os.fsync(stream.fileno())
    return str(path)
def capture(query):
    try:
        result = subprocess.run(query["argv"], cwd="/workspace/agent-os", stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, check=False)
        record = dict(query, exitCode=result.returncode,
                      stdout=result.stdout.decode("utf-8", "strict"), stderr=result.stderr.decode("utf-8", "strict"))
    except subprocess.TimeoutExpired as error:
        record = dict(query, exitCode=124, stdout=(error.stdout or b"").decode("utf-8", "replace"),
                      stderr=(error.stderr or b"").decode("utf-8", "replace") + "\\nprobe subprocess timed out")
    except (OSError, UnicodeError) as error:
        record = dict(query, exitCode=127, stdout="", stderr=type(error).__name__ + ": " + str(error))
    records.append(record)
    save(query["name"] + ".json", record)
    return record
def successful(record):
    if record["exitCode"] != 0 or record["stderr"]:
        raise RuntimeError("Original command failed: " + record["name"])
    return record["stdout"]
def cli(name, action, *args):
    record = capture(dict(name="execution-" + name, argv=["/workspace/agent-os/bin/agent-os", "execution", action, "--session", session, *args]))
    return json.loads(successful(record))
def version(value):
    current = value.get("version")
    if isinstance(current, bool) or not isinstance(current, int) or current < 1:
        raise RuntimeError("Missing actual execution version")
    return str(current)
def snapshot(prefix):
    rows = [capture(dict(name=prefix + query["name"], argv=query["argv"])) for query in queries]
    values = {row["name"].removeprefix(prefix): successful(row) for row in rows}
    if values["root"] != "/workspace/agent-os\\n" or values["revision"] != expected_revision + "\\n" or values["branch"] != "work\\n" or values["origin"] != "https://github.com/Amitdvl/agent-os.git\\n" or values["porcelain"]:
        raise RuntimeError("Original checkout is dirty, stale or unknown")
    return values
try:
    before = snapshot("")
    initial = cli("status", "status")
    if initial != {"status": "untracked"}:
        raise RuntimeError("Existing probe occurrence must be reconciled, not replayed")
    contract = dict(request="Read and verify only this pristine checkout source and public SSH key. No publication, native goal, enrollment or settings changes.",
                    owner="probe-reader", tier="tracked",
                    requirements=[dict(id="preflight", outcome="Original source and public-key reads succeed and stay identical in this bounded occurrence.")],
                    tasks=[dict(id="read", title="Verify read-only source and public-key preflight", owner="probe-reader", requires=["preflight"], deps=[])])
    contract_path = save("execution-contract.json", contract)
    row = cli("create", "create", "--input", contract_path)
    created = True
    start_path = save("execution-start-input.json", dict(type="start", id="read"))
    cli("start", "record", "--version", version(row), "--input", start_path)
    after = snapshot("after.")
    if after != before:
        raise RuntimeError("Source or runtime public key changed during collection")
    row = cli("next", "next")
    verified_files = sorted(str(receipt / (record["name"] + ".json")) for record in records)
    verify_path = save("execution-verify-input.json", dict(type="verify", id="read", exitCode=0,
                       summary="Original guarded source and public-key reads succeeded unchanged; no publication or remote saved-state acceptance is claimed.",
                       files=[contract_path, *verified_files]))
    cli("verify", "record", "--version", version(row), "--input", verify_path)
    row = cli("next-complete", "next")
    if row.get("complete") is not True:
        raise RuntimeError("Read-only preflight contract is incomplete")
    cli("finish", "finish", "--version", version(row))
    final = cli("final-status", "status")
    if final.get("closed") != "verified" or final.get("complete") is not True or final.get("tier") != "tracked":
        raise RuntimeError("Read-only preflight did not close verified")
    closed = True
except Exception as error:
    errors.append(type(error).__name__ + ": " + str(error))
    if created and not closed:
        try:
            row = cli("block-next", "next")
            block_path = save("execution-block-input.json", dict(type="block", id="read", owner="probe-reader",
                              reason="The original preflight or its bookkeeping failed.", attempts="One bounded occurrence, without repair or retry.",
                              proof="All original command records remain in this private receipt directory.",
                              condition="The responsible owner inspects the retained occurrence and authorizes recovery.",
                              next="Return this failed occurrence to the coordinator; do not claim preflight complete."))
            cli("block", "record", "--version", version(row), "--input", block_path)
            cli("blocked-status", "status")
        except Exception as block_error:
            errors.append(type(block_error).__name__ + ": " + str(block_error))
values = {record["name"]: record["stdout"] for record in records}
def line(name):
    return values.get(name, "").removesuffix("\\n")
fingerprint_fields = values.get("fingerprint", "").split()
output = {"nonce": nonce,
          "source": {"revision": line("revision"), "branch": line("branch"),
                     "origin": line("origin"), "porcelain": values.get("porcelain", "")},
          "ssh": {"username": line("username"), "port": 22, "publicKey": line("publicKey"),
                  "fingerprint": fingerprint_fields[1] if len(fingerprint_fields) > 1 else ""},
          "commands": records, "errors": errors, "runnerExit": 0 if closed and not errors else 1,
          "execution": dict(session=session, receiptDirectory=str(receipt), contractCreated=created,
                            state="verified" if closed else "blocked" if created else "pending")}
print(json.dumps(output, sort_keys=True, separators=(",", ":"), ensure_ascii=True), flush=True)
sys.exit(output["runnerExit"])
AGENT_OS_READ_ONLY_PROBE`;
}

// The runner and this module form the complete non-builtin source chain. Git
// discovery compares canonical LF blobs; the Cloud shell checks the same bytes.
export function probeSourceChain() {
  return ['probe-command.mjs', 'run-probe.mjs'].map(name => {
    const source = readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    return {path: 'scripts/cloud-publication/unattended/' + name, source, sha256: hash(source)};
  });
}

// Keep the original command for older baselines. A compact invocation is safe
// only when discovery proved the entire chain at the current probe revision.
export function buildProbeCommand(plan, nonce) {
  if (plan?.probeHelperInSource !== true) return buildEmbeddedProbeCommand(plan, nonce);
  requireThat(NONCE.test(nonce ?? '') && (plan.nonce === undefined || plan.nonce === nonce) &&
    REVISION.test(plan.currentRevision ?? plan.previousRevision ?? ''), 'Invalid probe command nonce or known revision');
  const files = probeSourceChain().map(file => [file.path.split('/').at(-1), file.sha256]);
  // Bootstrap tools come only from system-owned environment directories. The
  // checkout's CLI PATH is added later by the unchanged, already-gated program.
  return `PATH=/usr/local/bin:/usr/bin:/bin:/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin; export PATH
python3 -I - ${plan.currentRevision ?? plan.previousRevision} ${nonce} <<'AGENT_OS_PROBE_GUARD'
import hashlib,os,pathlib,shutil,stat,subprocess,sys
os.environ["PATH"]="/usr/local/bin:/usr/bin:/bin:/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin"
r=pathlib.Path("/workspace/agent-os")
assert r.is_dir() and r.resolve()==r
d=r/"scripts/cloud-publication/unattended"
for name,digest in ${JSON.stringify(files)}:
 p=d/name
 assert p.resolve()==p and stat.S_ISREG(p.lstat().st_mode)
 assert hashlib.sha256(p.read_bytes()).hexdigest()==digest
g=shutil.which("git");n=shutil.which("node")
assert g and n
args=[g,"--no-replace-objects","--no-optional-locks","-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-c","core.untrackedCache=false"]
queries=[["rev-parse","--show-toplevel"],["rev-parse","HEAD"],["symbolic-ref","--short","HEAD"],["remote","get-url","origin"],["status","--porcelain","--untracked-files=all","--ignored=traditional"]]
for query,expected in zip(queries,[str(r)+"\\n",sys.argv[1]+"\\n","work\\n","https://github.com/Amitdvl/agent-os.git\\n",""]):
 assert subprocess.check_output(args+query,cwd=r).decode()==expected
os.chdir(r)
os.environ.pop("NODE_OPTIONS",None);os.environ.pop("NODE_PATH",None)
os.execv(n,[n,str(d/"run-probe.mjs"),*sys.argv[1:]])
AGENT_OS_PROBE_GUARD`;
}

// Parse and hash the full OpenSSH public blob, validating its standard wire
// framing. Comments are retained in evidence but never written as trust syntax.
function publicIdentity(ssh) {
  requireThat(ssh?.username === 'agent' && ssh.port === 22 && typeof ssh.publicKey === 'string' &&
    ssh.publicKey.length <= 32768 && !/[\r\n\0]/.test(ssh.publicKey), 'Invalid original SSH public identity');
  const [algorithm, encoded] = ssh.publicKey.trim().split(/\s+/);
  requireThat(typeof encoded === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded), 'Invalid public key encoding');
  const blob = Buffer.from(encoded, 'base64');
  requireThat(blob.length <= 16384 && blob.toString('base64') === encoded, 'Noncanonical public key encoding');
  const fields = [];
  for (let offset = 0; offset < blob.length;) {
    requireThat(offset + 4 <= blob.length, 'Truncated public key framing');
    const length = blob.readUInt32BE(offset); offset += 4;
    requireThat(length > 0 && offset + length <= blob.length, 'Truncated public key framing');
    fields.push(blob.subarray(offset, offset + length)); offset += length;
  }
  requireThat(fields[0]?.toString('ascii') === algorithm && (
    (algorithm === 'ssh-ed25519' && fields.length === 2 && fields[1].length === 32) ||
    (algorithm === 'ssh-rsa' && fields.length === 3 && fields[1].length <= 8 && fields[2].length >= 256) ||
    (/^ecdsa-sha2-nistp(256|384|521)$/.test(algorithm) && fields.length === 3 &&
      fields[1].toString('ascii') === algorithm.slice(11) && fields[2][0] === 4 &&
      ({nistp256: 65, nistp384: 97, nistp521: 133})[fields[1].toString('ascii')] === fields[2].length)
  ), 'Invalid original public key framing');
  const fingerprint = 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
  requireThat(ssh.fingerprint === fingerprint, 'Original public key fingerprint mismatch');
  return {algorithm, encoded, fingerprint};
}

// Every native representation must agree before a model-copied value can be
// compared to it. The DOM reader remains the producer of these original records.
function originalTool(record, kind) {
  requireThat(typeof record.rawText === 'string' && Buffer.byteLength(record.rawText) <= 2 * 1024 * 1024 &&
    typeof record.logicalText === 'string' && logical(record.logicalText) === logical(record.rawText), 'Missing complete native tool text');
  const envelope = JSON.parse(record.rawText);
  const tool = kind === 'status' ? 'cloud_environment.environment_status' : 'cloud_environment_onboarding.read_environment_config_draft';
  requireThat(isDeepStrictEqual(envelope, record.envelope) && envelope.callId === record.callId &&
    record.dialogTitle === 'Raw codex_apps.' + tool + ' tool call output' &&
    envelope.invocation?.server === 'codex_apps' && envelope.invocation.tool === tool &&
    isDeepStrictEqual(envelope.invocation.arguments, {}) && Number.isFinite(envelope.durationMs) &&
    envelope.durationMs >= 0 && envelope.result?.type === 'success', 'Original native invocation mismatch');
  const content = value => {
    requireThat(Array.isArray(value) && value.length === 1 && value[0]?.type === 'text' && typeof value[0].text === 'string',
      'Missing native content representation');
    return JSON.parse(value[0].text);
  };
  const result = envelope.result;
  const values = [result.structuredContent, content(result.content), result.raw?.structuredContent, content(result.raw?.content)];
  requireThat(values[0] && typeof values[0] === 'object' && !Array.isArray(values[0]) &&
    values.every(value => isDeepStrictEqual(value, values[0])), 'Original native representations disagree');
  return values[0];
}

// Join one status, one draft and the one exact read-only command from the same
// original task/turn. A copied key or source object cannot establish provenance.
export function correlateProbeNative(native, plan, payload) {
  const taskId = plan?.task?.id ?? (typeof plan?.setupUrl === 'string' ? new URL(plan.setupUrl).pathname.split('/').at(-1) : undefined);
  requireThat(UUID.test(taskId ?? '') && NONCE.test(plan?.nonce ?? '') && payload?.nonce === plan.nonce && payload.kind === 'probe' &&
    (payload.task === taskId || (payload.task === undefined && ['status', 'draft', 'source', 'ssh'].every(key => Object.hasOwn(payload, key)))) &&
    typeof plan.sourceConfig === 'string' && plan.sourceConfig && typeof plan.previousVersion === 'string' && plan.previousVersion &&
    plan.settings?.private === true && plan.settings.repository === 'Amitdvl/agent-os' && plan.settings.branch === 'main' &&
    plan.draftSettings && typeof plan.draftSettings === 'object' && !Array.isArray(plan.draftSettings) &&
    /^[a-f0-9]{64}$/.test(plan.probeStartHash ?? plan.previousStartHash ?? '') &&
    native?.taskId === taskId && UUID.test(native.turnId ?? '') &&
    isDeepStrictEqual(native.expected, {status: 1, draft: 1, commands: 1}) && Array.isArray(native.records) && native.records.length === 3,
  'Missing original probe task/turn/count binding');
  const calls = new Set(), groups = new Map();
  for (const record of native.records) {
    requireThat(record.taskId === taskId && record.turnId === native.turnId && CALL.test(record.callId ?? '') &&
      !calls.has(record.callId) && Array.isArray(record.groupCallIds) && record.groupCallIds.length > 0 &&
      new Set(record.groupCallIds).size === record.groupCallIds.length && record.groupCallIds.every(id => CALL.test(id)) &&
      record.groupCallIds.includes(record.callId) && typeof record.groupKey === 'string' &&
      record.groupKey.startsWith('activity-agent-activity-group:'), 'Original native probe attribution mismatch');
    const group = JSON.parse(record.groupKey.slice('activity-agent-activity-group:'.length));
    requireThat(Array.isArray(group) && group.length === 3 && group[0] === taskId && group[1] === native.turnId &&
      CALL.test(group[2]), 'Foreign original probe activity group');
    groups.set(record.groupKey, group[2]); calls.add(record.callId);
  }
  requireThat([...groups].every(([key, first]) => native.records.some(record => record.groupKey === key && record.callId === first)),
    'Original native group first call is missing');
  const one = kind => {
    const records = native.records.filter(record => record.kind === kind);
    requireThat(records.length === 1, 'Original native probe kind mismatch');
    return records[0];
  };
  const status = originalTool(one('status'), 'status'), draft = originalTool(one('draft'), 'draft');
  const command = one('commands');
  requireThat(command.success === true && command.groupCallIds.length === 1 &&
    command.command === buildProbeCommand(plan, plan.nonce) &&
    typeof command.commandLogicalText === 'string' && logical(command.commandLogicalText) === logical(command.command) &&
    typeof command.output === 'string' && Buffer.byteLength(command.output) <= 1048576 &&
    typeof command.outputLogicalText === 'string' && logical(command.outputLogicalText) === logical(command.output) &&
    command.output.endsWith('\n') && !command.output.slice(0, -1).includes('\n'), 'Original native probe command/text mismatch');
  const observed = JSON.parse(command.output);
  requireThat(observed?.nonce === plan.nonce && Object.keys(observed).sort().join(',') === 'commands,errors,execution,nonce,runnerExit,source,ssh' &&
    Array.isArray(observed.commands) && observed.commands.length === 24 && isDeepStrictEqual(observed.errors, []) && observed.runnerExit === 0 &&
    observed.execution?.session === 'cloud-probe-' + plan.nonce && observed.execution.contractCreated === true && observed.execution.state === 'verified' &&
    /^\/tmp\/agent-os-probe\.[A-Za-z0-9_-]{8,}$/.test(observed.execution.receiptDirectory ?? ''), 'Invalid or blocked original probe stdout');
  const originals = {};
  observed.commands.forEach(record => {
    requireThat(!Object.hasOwn(originals, record.name) && record.exitCode === 0 && record.stderr === '' && typeof record.stdout === 'string' &&
      Object.keys(record).sort().join(',') === 'argv,exitCode,name,stderr,stdout', 'Original probe subprocess failed or changed');
    originals[record.name] = record.stdout;
  });
  const actualVersion = name => {
    const row = JSON.parse(originals['execution-' + name]);
    requireThat(Number.isSafeInteger(row.version) && row.version >= 1 && row.tier === 'tracked' && row.owner === 'probe-reader' && row.root === ROOT,
      'Missing original tracked execution version or scope');
    return row;
  };
  const created = actualVersion('create'), started = actualVersion('start'), next = actualVersion('next');
  const verified = actualVersion('verify'), complete = actualVersion('next-complete'), finished = actualVersion('finish'), final = actualVersion('final-status');
  requireThat(isDeepStrictEqual(JSON.parse(originals['execution-status']), {status: 'untracked'}) &&
    started.version === created.version + 1 && next.version === started.version && verified.version === next.version + 1 &&
    complete.version === verified.version && complete.complete === true && finished.version === complete.version + 1 &&
    finished.closed === 'verified' && finished.complete === true && final.version === finished.version && final.closed === 'verified' && final.complete === true,
  'Original execution contract did not finish verified');
  const directory = observed.execution.receiptDirectory;
  const executionQuery = (name, action, ...args) => ({name: 'execution-' + name,
    argv: [ROOT + '/bin/agent-os', 'execution', action, '--session', 'cloud-probe-' + plan.nonce, ...args]});
  const expectedQueries = [...commands,
    executionQuery('status', 'status'), executionQuery('create', 'create', '--input', directory + '/execution-contract.json'),
    executionQuery('start', 'record', '--version', String(created.version), '--input', directory + '/execution-start-input.json'),
    ...commands.map(query => ({name: 'after.' + query.name, argv: query.argv})), executionQuery('next', 'next'),
    executionQuery('verify', 'record', '--version', String(next.version), '--input', directory + '/execution-verify-input.json'),
    executionQuery('next-complete', 'next'), executionQuery('finish', 'finish', '--version', String(complete.version)),
    executionQuery('final-status', 'status')];
  requireThat(observed.commands.every((record, index) => record.name === expectedQueries[index].name &&
    isDeepStrictEqual(record.argv, expectedQueries[index].argv)) &&
    commands.every(query => originals[query.name] === originals['after.' + query.name]), 'Original probe query order or after/key recheck changed');
  const line = name => {
    requireThat(originals[name].endsWith('\n') && !originals[name].slice(0, -1).includes('\n'), 'Original probe line is incomplete');
    return originals[name].slice(0, -1);
  };
  const source = {revision: line('revision'), branch: line('branch'), origin: line('origin'), porcelain: originals.porcelain};
  const fingerprintFields = originals.fingerprint.trim().split(/\s+/);
  const publicKey = originals.publicKey.replace(/\n$/, '');
  requireThat(!/[\r\n]/.test(publicKey), 'Original public key is not one complete line');
  const ssh = {username: line('username'), port: 22, publicKey, fingerprint: fingerprintFields[1]};
  requireThat(line('root') === ROOT && REVISION.test(plan.currentRevision ?? plan.previousRevision ?? '') &&
    source.revision === (plan.currentRevision ?? plan.previousRevision) && source.branch === 'work' && source.origin === ORIGIN && source.porcelain === '' &&
    isDeepStrictEqual(observed.source, source) && isDeepStrictEqual(observed.ssh, ssh) &&
    Object.entries({source, ssh, status, draft}).every(([key, value]) => !Object.hasOwn(payload, key) || isDeepStrictEqual(payload[key], value)),
  'Original probe values differ from plan or copied payload');
  const spec = status.spec_revision;
  requireThat(/^ccarenv_[A-Za-z0-9_-]+$/.test(status.environment_id ?? '') && status.source_config_id === plan.sourceConfig &&
    status.source_config_version_id === plan.previousVersion && status.latest_published_config_version_id === plan.previousVersion &&
    draft.base_version_id === plan.previousVersion && status.observations_current === true && status.connectivity === 'connected' &&
    status.desired_phase === 'running' && status.observed_phase === 'running' && status.failure === null &&
    ((Number.isSafeInteger(spec) && spec >= 0) || (typeof spec === 'string' && /^(0|[1-9][0-9]*)$/.test(spec))) &&
    status.observed_spec_revision === spec && Array.isArray(status.portals) && status.portals.length === 1 &&
    status.portals[0]?.port === 22 && status.portals[0]?.protocol === 'ssh' &&
    status.network_policy?.mode === 'unrestricted' && status.network_policy.state === 'enforced' && status.repository_access === 'default' &&
    ['runtime_variables', 'secrets', 'outbound_identities'].every(key => Array.isArray(status[key]) && status[key].length === 0) &&
    (!plan.task?.runtimeId || plan.task.runtimeId === status.environment_id) &&
    (!plan.expectedRuntimeId || plan.expectedRuntimeId === status.environment_id), 'Original probe runtime/config/version is not current');
  const metadata = ['draft_id', 'revision', 'base_version_id', 'start_skill', 'install_script'];
  const persisted = Object.fromEntries(Object.entries(draft).filter(([key]) => !metadata.includes(key)));
  requireThat(typeof draft.draft_id === 'string' && draft.draft_id && (!plan.draftId || draft.draft_id === plan.draftId) &&
    ((Number.isSafeInteger(draft.revision) && draft.revision >= 0) || (typeof draft.revision === 'string' && /^(0|[1-9][0-9]*)$/.test(draft.revision))) &&
    (plan.draftRevision === undefined || draft.revision === plan.draftRevision) && draft.install_script === '' &&
    typeof draft.start_skill === 'string' && hash(logical(draft.start_skill)) === (plan.probeStartHash ?? plan.previousStartHash) &&
    isDeepStrictEqual(persisted, plan.draftSettings), 'Original probe draft/Start/settings drift');
  publicIdentity(ssh);
  // Compact model metadata names the turn only. Every returned observation is
  // assembled from original native results, never supplied expected constants.
  const canonicalPayload = {nonce: observed.nonce, kind: payload.kind, task: native.taskId,
    status: clone(status), draft: clone(draft), source: clone(source), ssh: clone(ssh)};
  const result = {nonce: observed.nonce, taskId: native.taskId, turnId: native.turnId, runtimeId: status.environment_id,
    sourceConfig: status.source_config_id, sourceVersion: status.source_config_version_id,
    latestVersion: status.latest_published_config_version_id, status: clone(status), draft: clone(draft), source, ssh,
    payload: canonicalPayload, commands: clone(observed.commands), native: clone(native), provenance: {kind: 'original-dom-probe-v1',
      nativeSha256: hash(JSON.stringify(native)), commandSha256: hash(command.command), stdoutSha256: hash(command.output)}};
  const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
  freeze(result); correlations.add(result);
  return result;
}

// Write a new attempt-only strict known_hosts pin, never modify prior trust or
// config. Changed keys need explicit same-runtime policy and original provenance.
export async function createAttemptHostPin(config, correlated, evidenceDirectory) {
  requireThat(correlations.has(correlated), 'Host pin requires original correlated native provenance');
  requireThat(config && /^ccarenv_[A-Za-z0-9_-]+$/.test(config.expectedRuntimeId ?? '') &&
    correlated.runtimeId === config.expectedRuntimeId && correlated.sourceConfig === config.sourceConfig &&
    correlated.sourceVersion === config.previousVersion && correlated.latestVersion === config.previousVersion &&
    typeof config.setupUrl === 'string' && new URL(config.setupUrl).origin === 'https://chatgpt.com' &&
    new URL(config.setupUrl).pathname === '/local/' + correlated.taskId &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(config.sshHostKeyAlias ?? '') &&
    /^SHA256:[A-Za-z0-9+/]{43}$/.test(config.expectedSshFingerprint ?? ''), 'Host pin runtime/config/task/alias mismatch');
  const key = publicIdentity(correlated.ssh), changed = key.fingerprint !== config.expectedSshFingerprint;
  requireThat(!changed || config.runtimeKeyRefresh === 'authenticated-same-runtime', 'SSH key drift is pending explicit same-runtime policy');
  requireThat(isAbsolute(evidenceDirectory ?? ''), 'Host pin needs an existing absolute private evidence directory');
  const parent = await lstat(evidenceDirectory), canonical = await realpath(evidenceDirectory);
  requireThat(parent.isDirectory() && !parent.isSymbolicLink() &&
    (process.platform === 'win32' ? canonical.toLowerCase() === resolve(evidenceDirectory).toLowerCase() : canonical === resolve(evidenceDirectory)),
  'Host pin evidence directory is redirected');
  const path = join(evidenceDirectory, 'attempt-known-hosts-' + randomUUID());
  const bytes = config.sshHostKeyAlias + ' ' + key.algorithm + ' ' + key.encoded + '\n';
  const handle = await open(path, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
  const finalParent = await lstat(evidenceDirectory), leaf = await lstat(path);
  requireThat(finalParent.dev === parent.dev && finalParent.ino === parent.ino && await realpath(evidenceDirectory) === canonical &&
    leaf.isFile() && !leaf.isSymbolicLink() && leaf.nlink === 1 && await readFile(path, 'utf8') === bytes,
  'Host pin readback or parent identity changed; preserve the evidence');
  return {knownHostsFile: path, sshHostKeyAlias: config.sshHostKeyAlias, runtimeId: correlated.runtimeId,
    fingerprint: key.fingerprint, previousFingerprint: config.expectedSshFingerprint, changed,
    sha256: hash(bytes), provenance: clone(correlated.provenance)};
}
