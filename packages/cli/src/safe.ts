import { spawnSync } from 'node:child_process';
import { basename, resolve } from 'node:path';
import { emptyTree, loadScanContext, renderResult, scanDiff, scanTree } from '@safeship/repo-scan';
import type { ScanResult } from '@safeship/repo-scan';

const run = (cwd: string, args: string[], inherit = false) =>
  spawnSync('git', args, { cwd, encoding: 'utf8', stdio: inherit ? 'inherit' : 'pipe', env: { ...process.env, GUARD_ACTIVE: '1' } });
const out = (cwd: string, args: string[]) => (run(cwd, args).stdout ?? '').trim();
const isBad = (r: ScanResult) => r.verdict === 'quarantine' || r.verdict === 'block';

/** guard safe-pull [remote] [branch]: fetch, scan what is incoming, fast-forward only if clean. */
export function safePull(args: string[]): number {
  const cwd = process.cwd();
  const remote = args[0] ?? 'origin';
  const branch = args[1] ?? out(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const f = run(cwd, ['fetch', remote, branch]);
  if (f.status !== 0) { console.error(f.stderr || 'fetch failed'); return 2; }
  const incoming = out(cwd, ['rev-parse', 'FETCH_HEAD']); const head = out(cwd, ['rev-parse', 'HEAD']);
  if (incoming === head) { console.log('Already up to date.'); return 0; }
  const ff = run(cwd, ['merge-base', '--is-ancestor', head, incoming]).status === 0;
  const base = ff ? head : out(cwd, ['merge-base', head, incoming]) || emptyTree(cwd);
  const ctx = loadScanContext();
  const res = scanDiff(cwd, base, incoming, { rules: ctx.rules, ignore: ctx.ignore, warnings: ctx.warnings });
  if (res.findings.length || ctx.warnings.length) console.log(renderResult(res, ctx.warnings));
  if (isBad(res)) { console.log(`\nNothing was merged. Review with: git diff ${base.slice(0, 8)} ${incoming.slice(0, 8)}\nTo pull anyway after review: git pull --ff-only ${remote} ${branch}`); return 1; }
  const m = run(cwd, ['merge', '--ff-only', incoming], true);
  return m.status ?? 1;
}

/** guard safe-clone <url> [dir]: clone WITHOUT checking out, scan the whole tree, check out only if clean. */
export function safeClone(args: string[]): number {
  const url = args[0];
  if (!url) { console.error('usage: guard safe-clone <url> [dir]'); return 2; }
  const dir = resolve(args[1] ?? basename(url.replace(/\/+$/, ''), '.git'));
  const c = spawnSync('git', ['clone', '--no-checkout', '-q', url, dir], { encoding: 'utf8', stdio: ['ignore', 'inherit', 'inherit'] });
  if (c.status !== 0) return 2;
  const rev = out(dir, ['rev-parse', 'HEAD']);
  const ctx = loadScanContext();
  const res = scanTree(dir, rev, { rules: ctx.rules, ignore: ctx.ignore, warnings: ctx.warnings });
  if (res.findings.length || ctx.warnings.length) console.log(renderResult(res, ctx.warnings));
  if (isBad(res)) { console.log(`\nLeft UNCHECKED-OUT in ${dir}. Inspect with git show / git ls-tree -r HEAD. Delete it if you don't trust it.`); return 1; }
  run(dir, ['checkout', '-q', 'HEAD']);
  console.log(`checked out clean: ${dir}`);
  return 0;
}
