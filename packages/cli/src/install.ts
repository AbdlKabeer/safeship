import { spawnSync } from 'node:child_process';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { guardHome } from '@safeship/repo-scan';

export const HOOKS = ['post-merge', 'post-rewrite', 'post-checkout', 'post-commit', 'reference-transaction'] as const;
const MARKER = '# safeship guard hook';
const ALIASES = ['safe-pull', 'safe-clone'] as const;

export interface State {
  version: 1; installedAt: string; hooksPath: string; previousHooksPath: string | null;
  node: string; guardScript: string; aliases: string[];
}

export const hooksDir = () => join(guardHome(), 'hooks');
export const statePath = () => join(guardHome(), 'state.json');
export const guardScript = () => join(dirname(fileURLToPath(import.meta.url)), 'guard.ts');
export const readState = (): State | null => { try { return JSON.parse(readFileSync(statePath(), 'utf8')) as State; } catch { return null; } };

const gitCfg = (args: string[]) => spawnSync('git', ['config', '--global', ...args], { encoding: 'utf8' });
export const getGlobal = (key: string): string | null => { const r = gitCfg(['--get', key]); return r.status === 0 ? r.stdout.trim() : null; };
const expand = (p: string) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
/** A node path that survives upgrades: prefer the one on PATH (e.g. /opt/homebrew/bin/node) over a versioned Cellar path. */
export function stableNode(): string {
  const real = realpathSync(process.execPath);
  for (const d of (process.env.PATH ?? '').split(':').filter(Boolean)) {
    const c = join(d, 'node');
    try { accessSync(c, constants.X_OK); if (realpathSync(c) === real) return c; } catch { /* not here */ }
  }
  return process.execPath;
}
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The hook is a small POSIX sh script: it runs guard, then the hook it replaced (if chaining), with the same stdin. */
export function hookScript(name: string, node: string, script: string, prevDir: string): string {
  const stdinHook = name === 'post-rewrite' || name === 'reference-transaction';
  const capture = stdinHook && prevDir !== '';
  const ours = capture ? '< "$tmp"' : stdinHook ? '' : '< /dev/null';
  const L = [
    '#!/bin/sh', `${MARKER}: ${name}. Managed by \`guard install\`; remove with \`guard uninstall\`.`,
    '[ -n "$GUARD_ACTIVE" ] && exit 0', 'GP=$PPID; GUARD_GIT_PID=$GP; export GUARD_GIT_PID',
  ];
  if (capture) L.push('tmp=$(mktemp "${TMPDIR:-/tmp}/guard-hook.XXXXXX") || exit 0', 'cat > "$tmp"');
  if (name === 'reference-transaction') {
    L.push('run=0', 'if [ "$1" = committed ]; then case "$(ps -o args= -p "$GP" 2>/dev/null)" in *reset*) run=1;; esac; fi');
  } else if (name === 'post-commit') {
    // only a cherry-pick in progress needs scanning; ordinary commits skip starting node
    L.push('run=0', '[ -f "$(git rev-parse --git-path CHERRY_PICK_HEAD 2>/dev/null)" ] && run=1');
  } else if (name === 'post-checkout') {
    L.push('run=0', '[ "$3" = 1 ] && [ "$1" != "$2" ] && run=1');
  } else if (name === 'post-rewrite') {
    L.push('run=0', '[ "$1" = rebase ] && run=1');
  } else L.push('run=1');
  L.push(`[ "$run" = 1 ] && ${q(node)} ${q(script)} hook ${name} "$@" ${ours}`);
  L.push('rc=0');
  if (prevDir) L.push(`PREV=${q(join(prevDir, name))}`, `if [ -x "$PREV" ]; then "$PREV" "$@" ${capture ? '< "$tmp"' : ''}; rc=$?; fi`);
  if (capture) L.push('rm -f "$tmp"');
  L.push('exit $rc');
  return L.join('\n') + '\n';
}

export function install(opts: { chain: boolean }): number {
  const dir = hooksDir(); const cur = getGlobal('core.hooksPath'); const prior = readState();
  const node = stableNode(); const script = guardScript();
  let previous: string | null = prior && cur === dir ? prior.previousHooksPath : cur;
  if (previous === dir) previous = null;
  if (previous && !opts.chain) {
    console.error(`You already use git hooks from: ${previous}\nGuard can run alongside them (yours keep working, guard runs first).\nRe-run with --chain to do that. Nothing was changed.`);
    return 2;
  }
  mkdirSync(dir, { recursive: true });
  const prevDir = previous ? expand(previous) : '';
  for (const h of HOOKS) { const f = join(dir, h); writeFileSync(f, hookScript(h, node, script, prevDir)); chmodSync(f, 0o755); }
  const setAliases: string[] = [];
  for (const a of ALIASES) {
    if (getGlobal(`alias.${a}`) === null) { gitCfg([`alias.${a}`, `!${q(node)} ${q(script)} ${a}`]); setAliases.push(a); }
  }
  const state: State = { version: 1, installedAt: new Date().toISOString(), hooksPath: dir, previousHooksPath: previous, node, guardScript: script, aliases: setAliases };
  writeFileSync(statePath(), JSON.stringify(state, null, 2) + '\n');
  gitCfg(['core.hooksPath', dir]);
  console.log(`guard installed.\n  hooks:   ${dir}\n  chained: ${previous ?? 'none'}\n  aliases: ${setAliases.length ? setAliases.map((a) => `git ${a}`).join(', ') : 'none set (already defined, left alone)'}\n  mode:    run \`guard mode\` to see or change (default: quarantine)\nUndo any time with: guard uninstall`);
  return 0;
}

export function uninstall(): number {
  const st = readState();
  if (!st) { console.log('guard is not installed (no state file). Nothing to do.'); return 0; }
  const cur = getGlobal('core.hooksPath');
  if (cur === st.hooksPath) {
    if (st.previousHooksPath) gitCfg(['core.hooksPath', st.previousHooksPath]); else gitCfg(['--unset', 'core.hooksPath']);
  } else console.log(`Note: core.hooksPath is now ${cur ?? 'unset'}, not guard's; left as is.`);
  for (const a of st.aliases) gitCfg(['--unset', `alias.${a}`]);
  if (existsSync(st.hooksPath)) {
    for (const f of readdirSync(st.hooksPath)) {
      const p = join(st.hooksPath, f);
      if (readFileSync(p, 'utf8').includes(MARKER)) rmSync(p);
    }
    try { rmdirSync(st.hooksPath); } catch { /* user added files; keep the folder */ }
  }
  rmSync(statePath(), { force: true });
  console.log(`guard uninstalled. core.hooksPath restored to: ${st.previousHooksPath ?? '(unset)'}\nYour config and ignore file in ${guardHome()} were kept.`);
  return 0;
}
