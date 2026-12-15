#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 1 && "$1" =~ ^[a-f0-9]{40}$ ]]
revision=$1
receipt=$(mktemp -d /tmp/agent-os-fresh.XXXXXXXX)
printf '%s\n' "$receipt"
cd /workspace/agent-os
export PATH="$PWD/bin:$PATH"
capture() {
    local name=$1 status=0
    shift
    "$@" >"$receipt/$name.stdout" 2>"$receipt/$name.stderr" || status=$?
    printf '%s\n' "$status" >"$receipt/$name.exit"
    return "$status"
}
snapshot() {
    local phase=$1
    capture "$phase.head" git --no-replace-objects rev-parse HEAD
    capture "$phase.origin" git --no-replace-objects remote get-url origin
    capture "$phase.status" git --no-replace-objects --no-optional-locks status --porcelain --untracked-files=all --ignored=traditional
    [[ $(<"$receipt/$phase.head.stdout") == "$revision" ]]
    [[ $(<"$receipt/$phase.origin.stdout") == https://github.com/Amitdvl/agent-os.git ]]
    [[ ! -s "$receipt/$phase.status.stdout" ]]
}
snapshot before
capture resolve command -v agent-os
[[ $(<"$receipt/resolve.stdout") == /workspace/agent-os/bin/agent-os ]]
capture node node --version
capture help agent-os context help
capture trials agent-os context trials
snapshot after
