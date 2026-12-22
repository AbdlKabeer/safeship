import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { guardHome, loadScanContext } from '@safeship/repo-scan';
import { currentMode } from './config.ts';
import { HOOKS, getGlobal, readState } from './install.ts';

type Level = 'ok' | 'warn' | 'FAIL';
const rows: Array<[Level, string]> = [];
const add = (l: Level, m: string) => rows.push([l, m]);
const executable = (p: string) => { try { accessSync(p, constants.X_OK); return true; } catch { return false; } };

/** Reports what protects this machine and what does not. Never prints secret values. */
export function doctor(): number {
  const [maj = 0, min = 0] = process.versions.node.split('.').map(Number);
  if (maj > 22 || (maj === 22 && min >= 18)) add('ok', `Node ${process.versions.node}`); else add('FAIL', `Node ${process.versions.node} is too old; guard needs 22.18+ (runs TypeScript directly)`);
  const gv = spawnSync('git', ['--version'], { encoding: 'utf8' });
  if (gv.status === 0) add('ok', gv.stdout.trim()); else add('FAIL', 'git not found');

  const st = readState(); const cur = getGlobal('core.hooksPath');
  if (!st) add('FAIL', cur ? `guard hooks are not installed. You already use hooks from ${cur}; add guard alongside them with: guard install --chain` : 'hooks not installed. Run: guard install');
  else if (cur !== st.hooksPath) add('FAIL', `core.hooksPath is ${cur ?? 'unset'}, not guard's (${st.hooksPath}). Something replaced it; run: guard install --chain`);
  else {
    const missing = HOOKS.filter((h) => !executable(join(st.hooksPath, h)));
    if (missing.length) add('FAIL', `hook file(s) missing or not executable: ${missing.join(', ')}. Run: guard install`);
    else add('ok', `hooks installed (${HOOKS.length}) at ${st.hooksPath}`);
    if (!existsSync(st.guardScript) || !existsSync(st.node)) add('FAIL', `hooks point at a path that no longer exists (${!existsSync(st.node) ? st.node : st.guardScript}). Re-run: guard install`);
    add('ok', st.previousHooksPath ? `chained to your previous hooks: ${st.previousHooksPath}` : 'no previous hooks to chain');
  }
  add('ok', `mode: ${currentMode()}${currentMode() === 'warn' ? ' (findings are printed but nothing is rolled back)' : ''}`);

  const ctx = loadScanContext();
  if (ctx.warnings.length) for (const w of ctx.warnings) add('warn', `ignore file problem: ${w}`);
  else add('ok', `ignore file ok (${ctx.ignore.length} entr${ctx.ignore.length === 1 ? 'y' : 'ies'}) in ${guardHome()}`);

  const local = spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'], { encoding: 'utf8' });
  if (local.status === 0 && local.stdout.trim()) add('warn', `this repo sets its own core.hooksPath (${local.stdout.trim()}), so guard's automatic checks do NOT run here. Use \`git safe-pull\` / \`guard scan\` in this repo`);

  const npmrc = join(homedir(), '.npmrc');
  if (existsSync(npmrc)) {
    const text = readFileSync(npmrc, 'utf8');
    add(/^\s*ignore-scripts\s*=\s*true\s*$/m.test(text) ? 'ok' : 'warn', /^\s*ignore-scripts\s*=\s*true\s*$/m.test(text) ? 'npm ignore-scripts=true (install scripts cannot run)' : 'npm will run install scripts of dependencies. Consider: npm config set ignore-scripts true');
    const tokens = text.split('\n').filter((l) => /_authToken\s*=\s*(?!\$\{)\S+/.test(l)).length;
    if (tokens) add('warn', `${tokens} plaintext token line(s) in ~/.npmrc (values not shown). Malware targets this file; prefer env vars or your keychain`);
  } else add('warn', 'no ~/.npmrc: npm will run install scripts of dependencies. Consider: npm config set ignore-scripts true');

  for (const [l, m] of rows) console.log(`[${l.padEnd(4)}] ${m}`);
  const fails = rows.filter(([l]) => l === 'FAIL').length; const warns = rows.filter(([l]) => l === 'warn').length;
  console.log(`\n${fails ? `${fails} problem(s)` : 'protected'}${warns ? `, ${warns} warning(s)` : ''}`);
  return fails ? 1 : 0;
}
