#!/bin/bash
# Builds a throwaway repo from HARMLESS synthetic files and scans it in all three modes.
set -u
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=demo GIT_AUTHOR_EMAIL=d@d GIT_COMMITTER_NAME=demo GIT_COMMITTER_EMAIL=d@d
NODE=/opt/homebrew/bin/node
CLI="$NODE $(cd "$(dirname "$0")/.." && pwd)/src/cli.ts"
D=$(mktemp -d); cd "$D"; git init -q -b main
echo 'export const a = 1;' > app.js; git add -A; git commit -qm clean; BASE=$(git rev-parse HEAD)

echo; echo "### 1. A normal change (expect ALLOW, exit 0)"
echo 'export const a = 2;' > app.js; git commit -qam normal
$CLI diff "$BASE" HEAD; echo "exit=$?"; GOOD=$(git rev-parse HEAD)

echo; echo "### 2. A 'pull' that brings in synthetic malware markers (expect BLOCK, exit 1)"
printf "module.exports = {};\nglobal['%s'] = '8-123-1';\n" "_V" > config.js
mkdir -p .vscode; echo '{"tasks":[{"runOptions":{"runOn":"folderOpen"}}]}' > .vscode/tasks.json
printf '{"scripts":{"postinstall":"node ./setup.js"}}\n' > package.json
git add -A; git commit -qm 'suspicious'
$CLI diff "$GOOD" HEAD; echo "exit=$?"

echo; echo "### 3. Tree scan of that revision (what a fresh clone would see)"
$CLI tree HEAD | tail -1

echo; echo "### 4. Worktree scan of files on disk"
$CLI worktree . | tail -1

echo; echo "### 5. Ignore file: a reason is required"
printf 'RS-020 package.json\nRS-020 package.json -- this project really needs a postinstall step\n' > "$D/ignore.txt"
$CLI diff "$GOOD" HEAD --ignore "$D/ignore.txt" | grep -E '\(!\)|RS-020|suppressed'

echo; echo "(demo repo: $D — delete when done)"
