#!/bin/sh
set -eu
test "$(uname -s)" = Darwin
umask 077
dir="$(cd "$(dirname "$0")" && pwd -P)"
label=local.agent-os.update
file="$HOME/Library/LaunchAgents/$label.plist"
test ! -e "$file" && test ! -L "$file" || exit 1
node "$dir/poll.mjs" check
mkdir -p "$HOME/Library/LaunchAgents"
python3 - "$file" "$label" "$(command -v node)" "$dir" "$PATH" <<'PY'
import plistlib, sys
file, label, node, directory, path = sys.argv[1:]
with open(file,'xb') as output:
    plistlib.dump(dict(Label=label,ProgramArguments=[node,directory+'/poll.mjs','poll'],
         RunAtLoad=True,StartInterval=1800,WorkingDirectory=directory,
         EnvironmentVariables={'PATH':path}),output)
PY
plutil -lint "$file"
launchctl bootstrap "gui/$(id -u)" "$file"
launchctl print "gui/$(id -u)/$label" >/dev/null
