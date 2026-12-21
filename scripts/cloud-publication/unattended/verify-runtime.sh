#!/usr/bin/env bash
# Capture pristine runtime checks in private temporary evidence without updating
# source or rerunning Start. The EXIT trap retains failures and final Git reads.
set -euo pipefail
umask 077
if [[ $# == 2 && $1 =~ ^[a-f0-9]{40}$ && $2 =~ ^[A-Za-z0-9-]{16,80}$ ]]; then
    revision=$1
    nonce=$2
    receipt=$(mktemp -d /tmp/agent-os-runtime.XXXXXXXX)
    result=0
    bash --noprofile --norc "$0" --capture "$revision" "$nonce" "$receipt" >"$receipt/helper.stdout" 2>"$receipt/helper.stderr" || result=$?
    printf '%s\n' "$result" >"$receipt/helper.exit"
    # Export only this invocation's original regular receipts, including failed commands.
    python3 - "$receipt" "$nonce" "$result" <<'AGENT_OS_ARCHIVE_PY'
import base64, gzip, hashlib, json, os, pathlib, stat, sys
root, nonce, result = pathlib.Path(sys.argv[1]), sys.argv[2], int(sys.argv[3])
if root.is_symlink() or root.resolve() != root.absolute():
    raise RuntimeError('Redirected receipt namespace')
files = {}
for directory, dirs, names in os.walk(root, followlinks=False):
    for name in dirs:
        if pathlib.Path(directory, name).is_symlink():
            raise RuntimeError('Redirected receipt directory')
    for name in names:
        leaf = pathlib.Path(directory, name)
        if not stat.S_ISREG(leaf.lstat().st_mode) or leaf.is_symlink():
            raise RuntimeError('Nonregular receipt leaf')
        relative = leaf.relative_to(root).as_posix()
        if not (relative in ('helper.stdout', 'helper.stderr', 'helper.exit') or
                relative.startswith('runtime/') or relative.startswith('capture/') or relative.startswith('untouched.')):
            raise RuntimeError('Unexpected receipt leaf')
        raw = leaf.read_bytes()
        if len(raw) > 262144:
            raise RuntimeError('Receipt leaf exceeds bound')
        files[relative] = raw.decode('utf-8', errors='strict')
if len(files) > 192:
    raise RuntimeError('Too many receipt leaves')
raw = json.dumps(files, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
if len(raw) > 8388608:
    raise RuntimeError('Expanded archive exceeds bound')
compressed = gzip.compress(raw, compresslevel=9, mtime=0)
if len(compressed) > 2097152:
    raise RuntimeError('Compressed archive exceeds bound')
envelope = dict(nonce=nonce, archiveBase64=base64.b64encode(compressed).decode('ascii'),
                archiveSha256=hashlib.sha256(compressed).hexdigest(), runnerExit=result)
output = ('BEGIN_AGENT_OS_ARCHIVE_' + nonce + '\n' +
          json.dumps(envelope, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + '\n' +
          'END_AGENT_OS_ARCHIVE_' + nonce + '\n')
sys.stdout.buffer.write(output.encode('utf-8'))
AGENT_OS_ARCHIVE_PY
    exit "$result"
fi
[[ $# == 4 && $1 == --capture && $2 =~ ^[a-f0-9]{40}$ && $3 =~ ^[A-Za-z0-9-]{16,80}$ &&
   $4 =~ ^/tmp/agent-os-runtime\.[A-Za-z0-9]+$ && -d $4 && ! -L $4 ]]
revision=$2
nonce=$3
receipt=$4
session="cloud-fresh-verification-$nonce"
contract_created=0
mkdir "$receipt/runtime"
printf '%s\n' "$receipt"
printf '%s\n' "$nonce" >"$receipt/runtime/nonce"
printf '%s\n' "$session" >"$receipt/runtime/execution-session"
sha256sum "$0" | awk '{print $1}' >"$receipt/runtime/helper.sha256"

# Preserve the exact command, complete streams and original exit for every step.
capture() {
    local name=$1 result=0
    shift
    printf '%q ' "$@" >"$receipt/$name.command"
    printf '\n' >>"$receipt/$name.command"
    "$@" >"$receipt/$name.stdout" 2>"$receipt/$name.stderr" || result=$?
    printf '%s\n' "$result" >"$receipt/$name.exit"
    return "$result"
}

# Read all identity fields even after an earlier failed field, then enforce them.
snapshot() {
    local phase=$1 result=0
    capture "$phase.root" git --no-replace-objects rev-parse --show-toplevel || result=$?
    capture "$phase.head" git --no-replace-objects rev-parse HEAD || result=$?
    capture "$phase.branch" git --no-replace-objects symbolic-ref --short HEAD || result=$?
    capture "$phase.origin" git --no-replace-objects remote get-url origin || result=$?
    capture "$phase.status" git --no-replace-objects --no-optional-locks status --porcelain --untracked-files=all --ignored=traditional || result=$?
    [[ $(<"$receipt/$phase.root.stdout") == /workspace/agent-os &&
       $(<"$receipt/$phase.head.stdout") == "$revision" &&
       $(<"$receipt/$phase.branch.stdout") == work &&
       $(<"$receipt/$phase.origin.stdout") == https://github.com/Amitdvl/agent-os.git &&
       ! -s "$receipt/$phase.status.stdout" ]] || result=1
    return "$result"
}

# Read the actual single-writer contract version, never assume a fixed journal generation.
execution_version() {
    python3 - "$receipt/runtime/$1.stdout" "${2:-version}" <<'AGENT_OS_VERSION_PY'
import json, pathlib, sys
row = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
version = row.get('version')
if not isinstance(version, int) or isinstance(version, bool) or version < 1:
    raise RuntimeError('Missing execution version')
if sys.argv[2] == 'complete' and row.get('complete') is not True:
    raise RuntimeError('Functional contract remains incomplete')
print(version)
AGENT_OS_VERSION_PY
}

# Verify only completed local functional checks, backed by original immutable command receipts.
complete_contract() {
    local version
    capture runtime/execution-next agent-os execution next --session "$session" || return $?
    version=$(execution_version execution-next) || return $?
    python3 - "$receipt" <<'AGENT_OS_VERIFY_PY' || return $?
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
files = sorted(str(leaf.resolve()) for leaf in root.rglob('*') if leaf.is_file() and
               (leaf.suffix in ('.stdout', '.stderr', '.exit', '.command') or
                leaf.name in ('helper.sha256', 'nonce', 'execution-session', 'execution-contract.json')) and
               leaf.name not in ('helper.stdout', 'helper.stderr', 'helper.exit'))
event = dict(type='verify', id='functional', summary='Original pristine source, initialized checkout CLI, execution help and context trials all passed; no publication or DOM acceptance is claimed.', exitCode=0, files=files)
(root / 'runtime/execution-verify.json').write_text(json.dumps(event, separators=(',', ':')), encoding='utf-8')
AGENT_OS_VERIFY_PY
    capture runtime/execution-verify agent-os execution record --session "$session" --version "$version" --input "$receipt/runtime/execution-verify.json" || return $?
    capture runtime/execution-next-complete agent-os execution next --session "$session" || return $?
    version=$(execution_version execution-next-complete complete) || return $?
    capture runtime/execution-finish agent-os execution finish --session "$session" --version "$version" || return $?
    capture runtime/execution-final-status agent-os execution status --session "$session" || return $?
    python3 - "$receipt/runtime/execution-final-status.stdout" <<'AGENT_OS_CLOSED_PY'
import json, pathlib, sys
row = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
if row.get('closed') != 'verified' or row.get('complete') is not True or row.get('tier') != 'tracked':
    raise RuntimeError('Functional contract did not close verified')
AGENT_OS_CLOSED_PY
}

# A failed check remains an open local block; its original command failures are never verified.
block_contract() {
    local version
    capture runtime/execution-block-next agent-os execution next --session "$session" || return $?
    version=$(execution_version execution-block-next) || return $?
    cat >"$receipt/runtime/execution-block.json" <<'AGENT_OS_BLOCK'
{"type":"block","id":"functional","reason":"The original local functional verification or its bookkeeping failed.","owner":"fresh-verifier","attempts":"Ran the single bounded original helper without repair or retry.","proof":"Original command stdout, stderr, exits and final Git identity are retained in this occurrence's private receipt directory.","condition":"The responsible owner inspects the retained failure and authorizes an explicit recovery occurrence.","next":"Return the original failure to the publication coordinator; do not claim this functional contract complete."}
AGENT_OS_BLOCK
    capture runtime/execution-block agent-os execution record --session "$session" --version "$version" --input "$receipt/runtime/execution-block.json" || return $?
    capture runtime/execution-blocked-status agent-os execution status --session "$session"
}

# Failure evidence remains available; no cleanup or automatic retry hides it.
finish() {
    local result=$?
    trap - EXIT
    set +e
    snapshot runtime/after
    local after_result=$?
    if [[ $result == 0 && $after_result != 0 ]]; then result=$after_result; fi
    printf '%s\n' "$result" >"$receipt/runtime/runner.exit"
    if [[ $contract_created == 1 ]]; then
        if [[ $result == 0 ]]; then
            complete_contract
            local completion_result=$?
            if [[ $completion_result != 0 ]]; then result=$completion_result; fi
        fi
        if [[ $result != 0 ]]; then block_contract; fi
    fi
    printf '%s\n' "$result" >"$receipt/runtime/runner.exit"
    exit "$result"
}
trap finish EXIT
cd /workspace/agent-os
# The helper itself records/enforces pristine identity before any checkout CLI call.
snapshot untouched
export PATH="$PWD/bin:$PATH"
snapshot runtime/before
capture runtime/resolve command -v agent-os
[[ $(<"$receipt/runtime/resolve.stdout") == /workspace/agent-os/bin/agent-os ]]
capture runtime/execution-status agent-os execution status --session "$session"
python3 - "$receipt/runtime/execution-status.stdout" <<'AGENT_OS_NEW_PY'
import json, pathlib, sys
if json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8')) != {'status': 'untracked'}:
    raise RuntimeError('Existing occurrence contract must be reconciled, not replayed')
AGENT_OS_NEW_PY
cat >"$receipt/runtime/execution-contract.json" <<'AGENT_OS_CONTRACT'
{"request":"Verify only the pristine local checkout and startup functional behavior in this fresh occurrence. Publication, native saved-version and DOM Start acceptance remain with the parent coordinator.","owner":"fresh-verifier","tier":"tracked","requirements":[{"id":"local","outcome":"The reviewed checkout remains pristine, resolves its CLI, and passes execution help and context startup trials."}],"tasks":[{"id":"functional","title":"Verify local checkout and startup functions only","requires":["local"],"deps":[],"owner":"fresh-verifier"}]}
AGENT_OS_CONTRACT
capture runtime/execution-create agent-os execution create --session "$session" --input "$receipt/runtime/execution-contract.json"
contract_created=1
version=$(execution_version execution-create)
printf '%s\n' '{"type":"start","id":"functional"}' >"$receipt/runtime/execution-start.json"
capture runtime/execution-start agent-os execution record --session "$session" --version "$version" --input "$receipt/runtime/execution-start.json"
capture runtime/execution-help agent-os execution help --session "$session"
restoration_result=0
capture runtime/restoration bash --noprofile --norc scripts/cloud-publication/capture-restoration.sh "$revision" || restoration_result=$?
restoration=$(<"$receipt/runtime/restoration.stdout")
[[ $restoration =~ ^/tmp/agent-os-fresh\.[A-Za-z0-9]+$ && -d $restoration && ! -L $restoration ]]
mkdir "$receipt/capture"
for step in before.head before.origin before.status after.head after.origin after.status help trials resolve node; do
    for suffix in stdout stderr exit; do
        if [[ -e $restoration/$step.$suffix ]]; then
            [[ -f $restoration/$step.$suffix && ! -L $restoration/$step.$suffix ]]
            cp -- "$restoration/$step.$suffix" "$receipt/capture/$step.$suffix"
        fi
    done
done
if [[ $restoration_result != 0 ]]; then exit "$restoration_result"; fi
capture runtime/trial-acceptance python3 - "$receipt/capture/trials.stdout" <<'AGENT_OS_TRIAL_ACCEPTANCE'
import json, pathlib, sys
rows = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8')).get('report', {}).get('cases')
if not isinstance(rows, list) or len(rows) != 4 or len({row.get('id') for row in rows}) != 4 or not all(
        isinstance(row.get('id'), str) and row['id'] and all(
            row.get('runs', {}).get(arm, {}).get('accepted') is True for arm in ('baseline', 'candidate')) for row in rows):
    raise RuntimeError('Original measured context trials did not accept all eight arms')
AGENT_OS_TRIAL_ACCEPTANCE
