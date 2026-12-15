set -euo pipefail
export GIT_TERMINAL_PROMPT=0
cd /workspace/agent-os
revision=$1
mode=$2
previous=$3
[[ $revision =~ ^[0-9a-f]{40}$ && $previous =~ ^[0-9a-f]{40}$ ]]
[[ $mode == apply || $mode == check ]]
git_safe() { git --no-replace-objects -c core.hooksPath=/dev/null "$@"; }

[[ $(git_safe rev-parse --show-toplevel) == /workspace/agent-os ]]
[[ $(git_safe remote get-url origin) == https://github.com/Amitdvl/agent-os.git ]]
changes=$(git_safe status --porcelain --untracked-files=all --ignored=traditional)
[[ -z $changes ]]
branch=$(git_safe symbolic-ref --short HEAD)
[[ "$branch" == work ]]
before=$(git_safe rev-parse HEAD)
if [[ "$before" != "$revision" && "$mode" == apply ]]; then
    [[ "$before" == "$previous" ]]
    git_safe fetch --no-tags origin refs/heads/main >&2
    [[ $(git_safe rev-parse FETCH_HEAD) == "$revision" ]]
    git_safe merge-base --is-ancestor "$before" "$revision"
    git_safe merge --ff-only "$revision" >&2
fi
[[ $(git_safe rev-parse HEAD) == "$revision" ]]
[[ $(git_safe symbolic-ref --short HEAD) == "$branch" ]]
changes=$(git_safe status --porcelain --untracked-files=all --ignored=traditional)
[[ -z $changes ]]
printf '%s\n' "$revision"
