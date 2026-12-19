#!/usr/bin/env node
/** Minimal scanner CLI. The full `guard` CLI lives in packages/cli. */
import { loadScanContext, renderResult } from './context.ts';
import { scanDiff, scanTree, scanWorktree } from './sources.ts';
import type { ScanResult } from './engine.ts';

const USAGE = `usage: repo-scan diff <base> <head> | tree <rev> | worktree [dir]  [--json] [--ignore <file>] [--trust-repo-ignore]
exit: 0 = allow/warn only, 1 = quarantine/block, 2 = usage error`;

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const val = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const pos = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--ignore');
const [mode, a, b] = pos;
if (!mode) { console.error(USAGE); process.exit(2); }

const ctx = loadScanContext(val('--ignore'));
const o = { rules: ctx.rules, ignore: ctx.ignore, warnings: ctx.warnings, trustRepoIgnore: flag('--trust-repo-ignore') };

let result: ScanResult;
try {
  if (mode === 'diff' && a && b) result = scanDiff(process.cwd(), a, b, o);
  else if (mode === 'tree' && a) result = scanTree(process.cwd(), a, o);
  else if (mode === 'worktree') result = scanWorktree(a ?? '.', o);
  else { console.error(USAGE); process.exit(2); }
} catch (e) { console.error(`repo-scan error: ${(e as Error).message}`); process.exit(2); }

console.log(flag('--json') ? JSON.stringify({ ...result, warnings: ctx.warnings }, null, 2) : renderResult(result, ctx.warnings));
process.exit(result.verdict === 'block' || result.verdict === 'quarantine' ? 1 : 0);
