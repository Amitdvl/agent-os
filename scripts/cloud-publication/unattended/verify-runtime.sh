#!/usr/bin/env bash
# Capture pristine runtime checks in private temporary evidence without updating
# source or rerunning Start. The EXIT trap retains failures and final Git reads.
set -euo pipefail
umask 077
[[ $# == 2 && $1 =~ ^[a-f0-9]{40}$ && $2 =~ ^[A-Za-z0-9-]{16,80}$ ]]
revision=$1
nonce=$2
receipt=$(mktemp -d /tmp/agent-os-runtime.XXXXXXXX)
mkdir "$receipt/runtime"
printf '%s\n' "$receipt"
printf '%s\n' "$nonce" >"$receipt/runtime/nonce"
sha256sum "$0" | awk '{print $1}' >"$receipt/runtime/helper.sha256"
cd /workspace/agent-os
export PATH="$PWD/bin:$PATH"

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

# Failure evidence remains available; no cleanup or automatic retry hides it.
finish() {
    local result=$?
    trap - EXIT
    set +e
    snapshot runtime/after
    local after_result=$?
    if [[ $result == 0 && $after_result != 0 ]]; then result=$after_result; fi
    printf '%s\n' "$result" >"$receipt/runtime/runner.exit"
    exit "$result"
}
trap finish EXIT
snapshot runtime/before
capture runtime/resolve command -v agent-os
[[ $(<"$receipt/runtime/resolve.stdout") == /workspace/agent-os/bin/agent-os ]]
capture runtime/execution-help agent-os execution help
capture runtime/execution-status agent-os execution status
capture runtime/restoration bash --noprofile --norc scripts/cloud-publication/capture-restoration.sh "$revision"
restoration=$(<"$receipt/runtime/restoration.stdout")
[[ $restoration =~ ^/tmp/agent-os-fresh\.[A-Za-z0-9]+$ && -d $restoration && ! -L $restoration ]]
mkdir "$receipt/capture"
for step in before.head before.origin before.status after.head after.origin after.status help trials resolve node; do
    for suffix in stdout stderr exit; do
        [[ -f $restoration/$step.$suffix && ! -L $restoration/$step.$suffix ]]
        cp -- "$restoration/$step.$suffix" "$receipt/capture/$step.$suffix"
    done
done
