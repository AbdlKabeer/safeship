#!/usr/bin/env node
import { loadScanContext, renderResult, scanDiff, scanPackages, scanTree, scanWorktree } from '@safeship/repo-scan';
import type { ScanResult } from '@safeship/repo-scan';
import { MODES, currentMode, isMode, setMode } from './config.ts';
import { doctor } from './doctor.ts';
import { release, runHook } from './hooks.ts';
import { install, uninstall } from './install.ts';
import { ps } from './ps.ts';
import { safeClone, safePull } from './safe.ts';

const USAGE = `guard: scan code before it runs

  guard install [--chain]      set up global git hooks (--chain keeps your existing hooks working)
  guard uninstall              restore your git config exactly
  guard doctor                 show what protects this machine and what does not
  guard mode [warn|quarantine|block]   show or set what happens to hostile changes
  guard scan [diff <a> <b> | tree <rev> | worktree [dir]]   scan by hand (default: current folder)
  guard packages [dir] [--json]  look inside installed packages (node_modules) without running them
  guard ps [--json]            look for suspicious background processes and startup entries (read-only)
  guard safe-pull [remote] [branch]    fetch, scan, fast-forward only if clean
  guard safe-clone <url> [dir]         clone without checkout, scan, check out only if clean
  guard release                        put back files a quarantined clone moved aside`;

const [cmd, ...rest] = process.argv.slice(2);

function scan(args: string[]): number {
  const ctx = loadScanContext();
  const o = { rules: ctx.rules, ignore: ctx.ignore, warnings: ctx.warnings };
  const [kind = 'worktree', a, b] = args.filter((x) => !x.startsWith('--'));
  let r: ScanResult;
  if (kind === 'diff' && a && b) r = scanDiff(process.cwd(), a, b, o);
  else if (kind === 'tree' && a) r = scanTree(process.cwd(), a, o);
  else if (kind === 'worktree') r = scanWorktree(a ?? '.', o);
  else { console.error(USAGE); return 2; }
  console.log(args.includes('--json') ? JSON.stringify({ ...r, warnings: ctx.warnings }, null, 2) : renderResult(r, ctx.warnings));
  return r.verdict === 'block' || r.verdict === 'quarantine' ? 1 : 0;
}

function packages(args: string[]): number {
  const ctx = loadScanContext();
  const dir = args.find((x) => !x.startsWith('--')) ?? '.';
  const r = scanPackages(dir, { rules: ctx.rules, ignore: ctx.ignore });
  if (args.includes('--json')) console.log(JSON.stringify({ ...r, warnings: ctx.warnings }, null, 2));
  else {
    if (!r.packages) { console.log('No installed packages found (no node_modules here).'); return 0; }
    console.log(renderResult(r, ctx.warnings));
    const s = r.installScripts;
    console.log(`\nChecked ${r.packages} installed packages. ${s.length} run a script at install time${s.length ? ':' : '.'}`);
    for (const x of s.slice(0, 20)) console.log(`  ${x.package}  (${x.hook}: ${x.command})`);
    if (s.length > 20) console.log(`  ...and ${s.length - 20} more (use --json)`);
    if (r.skipped) console.log(`Not checked: ${r.skipped} file(s) that were too large or over the file limit.`);
  }
  return r.verdict === 'block' || r.verdict === 'quarantine' ? 1 : 0;
}

let code = 0;
try {
  switch (cmd) {
    case 'install': code = install({ chain: rest.includes('--chain') }); break;
    case 'uninstall': code = uninstall(); break;
    case 'doctor': code = doctor(); break;
    case 'mode':
      if (!rest[0]) console.log(`${currentMode()}   (options: ${MODES.join(', ')})`);
      else if (isMode(rest[0])) { setMode(rest[0]); console.log(`mode set to ${rest[0]}`); } else { console.error(`unknown mode "${rest[0]}". Options: ${MODES.join(', ')}`); code = 2; }
      break;
    case 'scan': code = scan(rest); break;
    case 'ps': code = ps(rest); break;
    case 'packages': code = packages(rest); break;
    case 'safe-pull': code = safePull(rest); break;
    case 'safe-clone': code = safeClone(rest); break;
    case 'release': console.log(release(process.cwd())); break;
    case 'hook': runHook(rest[0] ?? '', rest.slice(1)); break; // internal: called by the hook scripts
    default: console.error(USAGE); code = cmd ? 2 : 0;
  }
} catch (e) { console.error(`guard error: ${(e as Error).message}`); code = 2; }
process.exit(code);
