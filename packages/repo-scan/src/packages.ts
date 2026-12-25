/**
 * Look inside installed packages. Files are only read, never executed or imported.
 * Third-party code is full of minified and clever constructs, so only high-confidence rules apply here.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { Finding } from '@safeship/core';
import { truncate } from '@safeship/core';
import { ASSET_HEAD_BYTES, evaluate, worstAction } from './engine.ts';
import type { Candidate, ScanResult } from './engine.ts';
import { matchesAny } from './glob.ts';
import { isIgnored } from './ignore.ts';
import type { IgnoreEntry } from './ignore.ts';
import type { Rule } from './rules.ts';

export interface InstallScript { package: string; hook: string; command: string; path: string }
export interface PackagesResult extends ScanResult { packages: number; installScripts: InstallScript[]; skipped: number }

const CODE = /\.(c?js|mjs|c?ts|mts|jsx|tsx|sh|bash|py|ps1)$/i;
const MAX_BYTES = 5_000_000;
/** Published libraries often pad lines by 40 to 100 spaces; hiding code off screen takes far more. */
const HIDDEN_GAP = 200;
/** What follows the gap must read like the start of code, not test data or control characters. */
const HIDDEN_CODE = String.raw`(;|\(|!|(const|var|let|global|require|eval|function|import|async|process|module|if|try)\b)`;
const MAX_FILES = 300_000;
const HOOKS = ['preinstall', 'install', 'postinstall'] as const;

/** Install commands that fetch or hide what they run. Ordinary `node build.js` scripts are only listed. */
const RISKY = [
  new RegExp(String.raw`\b(cur[l]|wge[t])\b[^;&]*\|\s*(ba|z)?s[h]\b`),
  new RegExp(String.raw`base6[4]\s+(-d|--decode|-D)\b`),
  new RegExp(String.raw`\bnod[e]\s+(-e|-p|--eval|--print)\s.*(https?:|child_proces[s]|eva[l]\(|fromCharCod[e]|Buffer\.from)`),
  new RegExp(String.raw`\b(power[s]hell|Invoke-WebReques[t])\b`, 'i'),
];

const isPackageRoot = (parts: string[]) => {
  const i = parts.lastIndexOf('node_modules');
  if (i < 0) return false;
  const rest = parts.slice(i + 1);
  return rest.length === (rest[0]?.startsWith('@') ? 2 : 1) && !rest[0]!.startsWith('.');
};

export function scanPackages(dir: string, o: { rules: Rule[]; ignore?: readonly IgnoreEntry[] }): PackagesResult {
  const root = resolve(dir);
  const rules = o.rules.filter((r) => (r.kind === 'content' || r.kind === 'asset') && r.confidence === 'high')
    .map((r) => (r.id === 'RS-009' ? { ...r, pattern: `[^\\s]\\s{${HIDDEN_GAP},}${HIDDEN_CODE}` } : r));
  const assets = rules.filter((r) => r.kind === 'asset').flatMap((r) => r.include ?? []);
  const installScripts: InstallScript[] = []; const risky: Finding[] = []; const owner = new Map<string, string>();
  let packages = 0; let skipped = 0; let files = 0; let suppressed = 0;

  const readPackage = (full: string, rel: string): string => {
    let j: { name?: string; version?: string; scripts?: Record<string, unknown> };
    try { j = JSON.parse(readFileSync(full, 'utf8')); } catch { return ''; }
    packages++;
    const name = `${j.name ?? rel.replace(/\/package\.json$/, '')}@${j.version ?? '?'}`;
    for (const hook of HOOKS) {
      const command = j.scripts?.[hook];
      if (typeof command !== 'string') continue;
      installScripts.push({ package: name, hook, command: truncate(command, 80), path: rel });
      if (!RISKY.some((re) => re.test(command))) continue;
      if (o.ignore && isIgnored(o.ignore, 'RS-107', rel)) { suppressed++; continue; }
      risky.push({
        id: randomUUID(), guard: 'supply-chain', rule: 'RS-107', title: 'Installed package downloads or hides what it runs at install',
        why: 'An install script runs on your machine as soon as the package is installed.', severity: 'high', confidence: 'medium',
        subject: { repo: root, path: rel }, evidence: { detail: `${name} ${hook}: ${truncate(command, 120)}` }, action: 'quarantine', ts: new Date().toISOString(),
      });
    }
    return name;
  };

  // Symlinks are not followed: linked workspace packages are your own code, and pnpm's real files sit under .pnpm.
  function* cands(d: string, pkg: string): Generator<Candidate> {
    let entries; try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    let current = pkg;
    const parts = relative(root, d).split(sep);
    if (isPackageRoot(parts) && entries.some((e) => e.name === 'package.json' && e.isFile())) {
      current = readPackage(join(d, 'package.json'), [...parts, 'package.json'].join('/'));
    }
    for (const e of entries) {
      const full = join(d, e.name);
      if (e.isDirectory()) { if (e.name !== '.git') yield* cands(full, current); continue; }
      if (!e.isFile()) continue;
      const path = relative(root, full).split(sep).join('/');
      if (!path.split('/').includes('node_modules')) continue;
      const asset = matchesAny(assets, path);
      if (!asset && !CODE.test(e.name)) continue;
      if (++files > MAX_FILES) { skipped++; continue; }
      let size; try { size = statSync(full).size; } catch { continue; }
      const c: Candidate = { path };
      if (asset) {
        const fd = openSync(full, 'r'); const b = Buffer.alloc(Math.min(size, ASSET_HEAD_BYTES));
        try { readSync(fd, b, 0, b.length, 0); } finally { closeSync(fd); }
        c.head = b;
      } else if (size > MAX_BYTES) { skipped++; continue; }
      else c.lines = readFileSync(full, 'utf8').split('\n').map((l, i) => [i + 1, l] as const);
      owner.set(path, current);
      yield c;
    }
  }

  const res = evaluate(cands(root, ''), { rules, ignore: o.ignore, repo: root, includeNoise: true });
  for (const f of res.findings) {
    const p = owner.get(f.subject.path ?? '');
    f.guard = 'supply-chain';
    if (p) f.evidence = { ...f.evidence, detail: `in package ${p}` };
  }
  const findings = [...risky, ...res.findings];
  return { ...res, findings, suppressed: res.suppressed + suppressed, verdict: findings.reduce((v, f) => worstAction(v, f.action), res.verdict), packages, installScripts, skipped };
}
