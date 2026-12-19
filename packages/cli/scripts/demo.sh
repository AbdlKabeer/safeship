#!/bin/bash
# Day 3 demo. Everything happens in a throwaway sandbox: your real git config, hooks and ~/.config/guard are never touched.
set -u
NODE=/opt/homebrew/bin/node; [ -x "$NODE" ] || NODE=$(command -v node)
GUARD_JS="$(cd "$(dirname "$0")/.." && pwd)/src/guard.ts"
S=$(mktemp -d)
export HOME="$S/home" GIT_CONFIG_GLOBAL="$S/gitconfig" GIT_CONFIG_NOSYSTEM=1 GUARD_HOME="$S/ghome"
export GIT_AUTHOR_NAME=demo GIT_AUTHOR_EMAIL=d@d GIT_COMMITTER_NAME=demo GIT_COMMITTER_EMAIL=d@d
mkdir -p "$HOME"; printf '[user]\n\tname = demo\n\temail = d@d\n[pull]\n\trebase = false\n' > "$GIT_CONFIG_GLOBAL"
guard() { "$NODE" "$GUARD_JS" "$@"; }
say() { printf '\n\033[1m### %s\033[0m\n' "$*"; }
# synthetic loader marker, assembled at runtime; harmless text
bad() { printf "module.exports = {};\nglobal['%s'] = '8-123-1';\n" "_V" > "$1"; }

say "1. Install the hooks (into the sandbox only)"
guard install | head -3

say "2. A clean pull goes through"
mkdir "$S/remote" && cd "$S/remote" && git init -q -b main && echo 'v1' > app.js && git add -A && git commit -qm init
cd "$S" && git clone -q remote work
cd "$S/remote" && echo 'v2' > app.js && git commit -qam update
cd "$S/work" && git pull -q && echo "work is at: $(git log -1 --format=%s)   (expected: update)"

say "3. A hostile pull is rolled back"
cd "$S/remote" && bad config.js && git add -A && git commit -qm 'looks innocent'
cd "$S/work" && git pull -q 2>&1 | cut -c1-150
echo "work is still at: $(git log -1 --format=%s)   (expected: update)"; ls
echo "rejected commit kept for review at: $(git for-each-ref --format='%(refname)' refs/guard/quarantine)"

say "4. A hostile fresh clone is made inert (files moved aside, not deleted)"
cd "$S" && git clone -q remote cloned 2>&1 | cut -c1-150
echo "files in cloned/ now:"; ls -A cloned
echo "restore them (after review) with: guard release"; cd cloned && guard release

say "5. doctor"
guard doctor | head -9

say "6. Uninstall restores the config exactly"
guard uninstall | head -1; echo "core.hooksPath is now: '$(git config --global --get core.hooksPath)'"
echo; echo "(sandbox: $S, delete when done)"
