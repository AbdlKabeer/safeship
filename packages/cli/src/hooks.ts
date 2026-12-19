import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { git, loadScanContext, renderResult, scanDiff, scanTree } from '@safeship/repo-scan';
import type { ScanResult } from '@safeship/repo-scan';
import { currentMode } from './config.ts';

const say = (s: string) => console.error(s);
const isBad = (r: ScanResult) => r.verdict === 'quarantine' || r.verdict === 'block';
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const zeros = (s: string) => /^0+$/.test(s);

/** Run git with GUARD_ACTIVE set, so our own rollbacks do not trigger the hooks again. */
function sg(cwd: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GUARD_ACTIVE: '1' } });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() };
}
const rev = (cwd: string, r: string): string | null => { const x = sg(cwd, ['rev-parse', '-q', '--verify', r]); return x.ok && x.out ? x.out : null; };
const gitDir = (cwd: string) => sg(cwd, ['rev-parse', '--absolute-git-dir']).out;
const inRebase = (cwd: string) => ['rebase-merge', 'rebase-apply'].some((d) => existsSync(sg(cwd, ['rev-parse', '--git-path', d]).out.replace(/^(?!\/)/, `${cwd}/`)));

function scan(cwd: string, kind: 'diff' | 'tree', a: string, b?: string): ScanResult {
  const ctx = loadScanContext();
  const o = { rules: ctx.rules, ignore: ctx.ignore, warnings: ctx.warnings };
  const res = kind === 'diff' ? scanDiff(cwd, a, b!, o) : scanTree(cwd, a, o);
  if (ctx.warnings.length) say(ctx.warnings.map((w) => `safeship: (!) ${w}`).join('\n'));
  return res;
}

function saveRejected(cwd: string, sha: string): string {
  const ref = `refs/guard/quarantine/${stamp()}-${sha.slice(0, 8)}`;
  sg(cwd, ['update-ref', ref, sha]);
  return ref;
}

const resetKeep = (cwd: string, sha: string) => sg(cwd, ['reset', '-q', '--keep', sha]).ok || sg(cwd, ['reset', '-q', '--merge', sha]).ok;

/** Scan base..head; if hostile, roll back using `rollback` (unless mode is warn). */
function guardRange(cwd: string, base: string, head: string, what: string, rollback: () => boolean): void {
  const res = scan(cwd, 'diff', base, head);
  if (!res.findings.length) return;
  say(renderResult(res));
  if (!isBad(res)) return;
  const ref = saveRejected(cwd, head);
  if (currentMode() === 'warn') { say(`safeship: mode is "warn", so ${what} was left in place. Review it before running anything.`); return; }
  if (rollback()) say(`safeship: REJECTED ${what}. Rolled back to ${base.slice(0, 8)}. The rejected commits are kept at ${ref}.\n         Review with: git diff ${base.slice(0, 8)} ${ref}`);
  else say(`safeship: REJECTED ${what} but could not roll back automatically. Run: git reset --keep ${base}  and do NOT run npm or dev servers.`);
}

function afterIncoming(cwd: string, what: string): void {
  const orig = rev(cwd, 'ORIG_HEAD'); const head = rev(cwd, 'HEAD');
  if (!orig || !head || orig === head) return;
  guardRange(cwd, orig, head, what, () => resetKeep(cwd, orig));
}

/** Move (quarantine) or delete (block) every tracked file of a hostile fresh checkout. History stays in .git. */
function neutralizeCheckout(cwd: string, mode: 'quarantine' | 'block'): string | null {
  const dest = join(gitDir(cwd), 'guard-quarantine', stamp());
  const files = git(cwd, ['ls-files', '-z']).toString('utf8').split('\0').filter(Boolean);
  const dirs = new Set<string>();
  for (const f of files) {
    const src = join(cwd, f);
    let st; try { st = lstatSync(src); } catch { continue; }
    if (!st.isFile() && !st.isSymbolicLink()) continue;
    if (mode === 'quarantine') { mkdirSync(dirname(join(dest, f)), { recursive: true }); renameSync(src, join(dest, f)); } else rmSync(src, { force: true });
    for (let d = dirname(f); d !== '.' && d !== '/'; d = dirname(d)) dirs.add(d);
  }
  for (const d of [...dirs].sort((x, y) => y.length - x.length)) { try { rmdirSync(join(cwd, d)); } catch { /* not empty */ } }
  return mode === 'quarantine' ? dest : null;
}

function afterCheckout(cwd: string, args: string[]): void {
  const [prev = '', next = '', flag = ''] = args;
  if (flag !== '1' || !prev || prev === next || inRebase(cwd)) return;
  const fresh = zeros(prev);
  const res = fresh ? scan(cwd, 'tree', next) : scan(cwd, 'diff', prev, next);
  if (!res.findings.length) return;
  say(renderResult(res));
  if (!isBad(res)) return;
  const mode = currentMode();
  if (mode === 'warn') { say('safeship: mode is "warn", so the checkout was left in place. Review before running anything.'); return; }
  if (fresh) {
    const where = neutralizeCheckout(cwd, mode);
    say(where
      ? `safeship: REJECTED this clone. Its files were moved (not deleted) to ${where}.\n         Inspect them there; to put them back: guard release   (or delete the folder if you don't trust it).`
      : 'safeship: REJECTED this clone. Its files were removed from disk; history is still in .git (git show / git ls-tree -r HEAD). Restore with: git restore .');
  } else if (sg(cwd, ['checkout', '-q', '-']).ok || sg(cwd, ['checkout', '-q', prev]).ok) {
    say(`safeship: REJECTED this checkout (suspicious code in ${next.slice(0, 8)}). Switched back.`);
  } else say(`safeship: REJECTED this checkout but could not switch back. Run: git checkout - and do NOT run npm or dev servers.`);
}

function afterCommit(cwd: string): void {
  const gd = gitDir(cwd);
  if (!existsSync(join(gd, 'CHERRY_PICK_HEAD')) || inRebase(cwd)) return;
  const prev = rev(cwd, 'HEAD~1'); const head = rev(cwd, 'HEAD');
  if (!prev || !head) return;
  const start = (() => { try { return readFileSync(join(gd, 'sequencer', 'head'), 'utf8').trim() || prev; } catch { return prev; } })();
  guardRange(cwd, prev, head, 'this cherry-pick', () => {
    sg(cwd, ['cherry-pick', '--quit']); rmSync(join(gd, 'CHERRY_PICK_HEAD'), { force: true });
    const ok = resetKeep(cwd, start);
    const pid = Number(process.env.GUARD_GIT_PID);
    if (pid && /cherry-pick/.test(parentArgs(pid))) { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
    return ok;
  });
}

const parentArgs = (pid: number) => spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout?.trim() ?? '';

/** `git reset --hard/--keep/--merge <commit>` runs no other hook, so watch ref updates. */
function afterRefUpdate(cwd: string, args: string[]): void {
  if (args[0] !== 'committed') return;
  const argv = parentArgs(Number(process.env.GUARD_GIT_PID)).split(/\s+/).filter(Boolean);
  let sub = ''; let mode = '';
  for (let i = 1; i < argv.length; i++) {
    const t = argv[i]!;
    if (!sub) { if (['-c', '-C', '--git-dir', '--work-tree', '--namespace'].includes(t)) i++; else if (!t.startsWith('-')) sub = t; }
    else if (['--hard', '--keep', '--merge'].includes(t)) mode = t;
  }
  if (sub !== 'reset' || !mode) return;
  const cur = sg(cwd, ['symbolic-ref', '-q', 'HEAD']).out || 'HEAD';
  for (const line of readFileSync(0, 'utf8').split('\n')) {
    const [old, next, ref] = line.trim().split(' ');
    if (!old || !next || ref !== cur || zeros(old) || zeros(next)) continue;
    guardRange(cwd, old, next, 'this reset', () => sg(cwd, ['reset', '-q', '--keep', old]).ok || sg(cwd, ['reset', '-q', '--hard', old]).ok);
  }
}

export function runHook(name: string, args: string[]): void {
  const cwd = process.cwd();
  try {
    if (name === 'post-merge') afterIncoming(cwd, 'this pull/merge');
    else if (name === 'post-rewrite') { if (args[0] === 'rebase') afterIncoming(cwd, 'this rebase/pull'); }
    else if (name === 'post-checkout') afterCheckout(cwd, args);
    else if (name === 'post-commit') afterCommit(cwd);
    else if (name === 'reference-transaction') afterRefUpdate(cwd, args);
  } catch (e) { say(`safeship: hook ${name} failed open (${(e as Error).message})`); }
}

/** `guard release`: put back files that a quarantined clone moved aside. */
export function release(cwd: string): string {
  const root = join(gitDir(cwd), 'guard-quarantine');
  if (!existsSync(root)) return 'nothing quarantined here';
  const latest = readdirSync(root).sort().pop();
  if (!latest) return 'nothing quarantined here';
  const base = join(root, latest); let n = 0;
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name); const rel = full.slice(base.length + 1);
      if (lstatSync(full).isDirectory()) { walk(full); continue; }
      const target = join(cwd, rel);
      if (existsSync(target)) continue;
      mkdirSync(dirname(target), { recursive: true }); renameSync(full, target); n++;
    }
  };
  walk(base);
  return `restored ${n} file(s) from ${base}. Review them before running anything.`;
}
