#!/usr/bin/env node
/** Minimal scanner CLI (the full `guard` CLI arrives on Day 3). */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRules } from './rules.ts';
import { parseIgnore } from './ignore.ts';
import { scanDiff, scanTree, scanWorktree } from './sources.ts';
import type { ScanResult } from './engine.ts';

const USAGE = `usage: repo-scan diff <base> <head> | tree <rev> | worktree [dir]  [--json] [--ignore <file>] [--trust-repo-ignore]
exit: 0 = allow/warn only, 1 = quarantine/block, 2 = usage error`;

function render(r: ScanResult, warnings: string[]): string {
  const out: string[] = [];
  for (const f of r.findings) {
    out.push(`  [${f.rule}] ${f.severity}/${f.confidence} -> ${f.action}  ${f.subject.path}${f.evidence.line ? `:${f.evidence.line}` : ''}`);
    out.push(`      ${f.title}. ${f.why}`);
    if (f.evidence.snippet) out.push(`      > ${f.evidence.snippet}`);
  }
  for (const w of warnings) out.push(`  (!) ${w}`);
  out.push(`${r.verdict.toUpperCase()}: ${r.findings.length} finding(s), ${r.suppressed} suppressed, ${r.filesScanned} file(s), ${r.ms}ms`);
  return out.join('\n');
}

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const val = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const pos = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--ignore');
const [mode, a, b] = pos;
if (!mode) { console.error(USAGE); process.exit(2); }

const rules = loadRules(join(dirname(fileURLToPath(import.meta.url)), '..', 'rules'));
const warnings: string[] = [];
const ignoreFile = val('--ignore') ?? process.env.GUARD_IGNORE ?? join(homedir(), '.config', 'guard', 'ignore');
const parsed = existsSync(ignoreFile) ? parseIgnore(readFileSync(ignoreFile, 'utf8'), ignoreFile) : { entries: [], errors: [] };
warnings.push(...parsed.errors);
const o = { rules, ignore: parsed.entries, warnings, trustRepoIgnore: flag('--trust-repo-ignore') };

let result: ScanResult;
try {
  if (mode === 'diff' && a && b) result = scanDiff(process.cwd(), a, b, o);
  else if (mode === 'tree' && a) result = scanTree(process.cwd(), a, o);
  else if (mode === 'worktree') result = scanWorktree(a ?? '.', o);
  else { console.error(USAGE); process.exit(2); }
} catch (e) { console.error(`repo-scan error: ${(e as Error).message}`); process.exit(2); }

console.log(flag('--json') ? JSON.stringify({ ...result, warnings }, null, 2) : render(result, warnings));
process.exit(result.verdict === 'block' || result.verdict === 'quarantine' ? 1 : 0);
