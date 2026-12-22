#!/bin/bash
# Day 4 demo: a change that adds misspelled and raw-URL dependencies. Throwaway repo; nothing is installed or downloaded.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=demo GIT_AUTHOR_EMAIL=d@d GIT_COMMITTER_NAME=demo GIT_COMMITTER_EMAIL=d@d
NODE=/opt/homebrew/bin/node; [ -x "$NODE" ] || NODE=$(command -v node)
GUARD_JS="$(cd "$(dirname "$0")/.." && pwd)/src/guard.ts"
D=$(mktemp -d); export GUARD_HOME="$D.guard"; cd "$D" && git init -q -b main
printf '{ "dependencies": { "react": "^19" } }\n' > package.json; git add -A; git commit -qm init
printf '{ "dependencies": {\n  "react": "^19",\n  "expres": "^4",\n  "lodahs": "^4",\n  "helper": "https://files.example.test/helper.tgz"\n} }\n' > package.json; git commit -qam update
"$NODE" "$GUARD_JS" scan diff HEAD~1 HEAD | awk '/^  \[RS-/{print "[" $1 "] " $2 " " $3 " " $4; next} /^      >/{sub(/^ +/,"  "); print; next} /^[A-Z]+:/{print}' | sed 's/^\[\[\(RS-[0-9]*\)\]\]/[\1]/'
rm -rf "$D" "$D.guard"
