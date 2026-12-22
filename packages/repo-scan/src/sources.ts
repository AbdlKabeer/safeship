import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { evaluate, isNoise, worstAction, ASSET_HEAD_BYTES, MAX_FILE_BYTES, NOISE_GLOBS } from './engine.ts';
import type { Candidate, ScanResult } from './engine.ts';
import { addedLines, changedPaths, emptyTree, git, lsTree, readBlobs, tryShow } from './git.ts';
import { matchesAny } from './glob.ts';
import { isIgnored, parseIgnore } from './ignore.ts';
import { LOCKFILES, checkLock, checkManifest, startupFiles, startupFinding } from './deps.ts';
import type { Finding } from '@safeship/core';
import type { IgnoreEntry } from './ignore.ts';
import type { Rule } from './rules.ts';

export interface ScanOptions {
  rules: Rule[];
  /** Entries from the user's OWN trusted ignore file (e.g. ~/.config/guard/ignore). */
  ignore?: IgnoreEntry[];
  repo?: string;
  /** Opt in to honouring the scanned repo's own .guardignore (worktree mode only). */
  trustRepoIgnore?: boolean;
  /** Problems found while parsing ignore files, surfaced to the caller. */
  warnings?: string[];
}

const isText = (b: Buffer) => !b.subarray(0, 8000).includes(0);
const toLines = (text: string): Array<readonly [number, string]> => text.split('\n').map((l, i) => [i + 1, l] as const);
const assetGlobs = (rules: Rule[]) => rules.filter((r) => r.kind === 'asset').flatMap((r) => r.include ?? []);
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'venv', '.venv', '__pycache__', 'coverage']);

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const vendored = (p: string) => p.split('/').includes('node_modules');
const isManifest = (p: string) => baseName(p) === 'package.json' && !vendored(p);
const isLockfile = (p: string) => LOCKFILES.includes(baseName(p)) && !vendored(p);
const SEVERITY = ['critical', 'high', 'medium', 'low', 'info'];

/** Add dependency/startup findings to a line-scan result, honouring the same ignore entries. */
function merge(res: ScanResult, extra: Finding[], ignore: readonly IgnoreEntry[], repo: string, commit?: string): ScanResult {
  for (const f of extra) {
    if (isIgnored(ignore, f.rule, f.subject.path ?? '')) { res.suppressed++; continue; }
    f.subject = { ...f.subject, repo, ...(commit ? { commit } : {}) };
    res.findings.push(f); res.verdict = worstAction(res.verdict, f.action);
  }
  res.findings.sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity));
  return res;
}

/**
 * Scan what a pull/merge/checkout would bring in, WITHOUT checking anything out.
 * Ignore rules come from the user's own file and from `.guardignore` at `base`, which is already trusted.
 * A `.guardignore` that arrives in the incoming change is never honoured, or an attacker could silence the scanner.
 */
export function scanDiff(cwd: string, base: string, head: string, o: ScanOptions): ScanResult {
  const ignore = [...(o.ignore ?? [])];
  const baseIgnore = base === emptyTree(cwd) ? null : tryShow(cwd, base, '.guardignore');
  if (baseIgnore) { const p = parseIgnore(baseIgnore, `.guardignore@${base.slice(0, 8)}`); ignore.push(...p.entries); o.warnings?.push(...p.errors); }
  const added = new Map(addedLines(cwd, base, head, NOISE_GLOBS).map((f) => [f.path, f.lines] as const));
  const aGlobs = assetGlobs(o.rules);
  const cands: Candidate[] = [];
  const changed = changedPaths(cwd, base, head);
  for (const path of changed) {
    const c: Candidate = { path };
    const lines = added.get(path);
    if (lines) c.lines = lines;
    if (matchesAny(aGlobs, path)) { try { c.head = git(cwd, ['show', `${head}:${path}`]).subarray(0, ASSET_HEAD_BYTES); } catch { /* removed or unreadable */ } }
    cands.push(c);
  }
  const res = evaluate(cands, { rules: o.rules, ignore, repo: o.repo ?? cwd, commit: head });
  const extra: Finding[] = [];
  const before = (p: string) => (base === emptyTree(cwd) ? null : tryShow(cwd, base, p));
  for (const path of changed) {
    if (!isManifest(path) && !isLockfile(path)) continue;
    const now = tryShow(cwd, head, path);
    if (now !== null) extra.push(...(isManifest(path) ? checkManifest : checkLock)(path, before(path), now, false));
  }
  // A startup file changed by this very update, and it runs commands or looks up a remote host.
  const risky = new Set(res.findings.filter((f) => f.rule === 'RS-007' || f.rule === 'RS-003').map((f) => f.subject.path));
  if (risky.size) {
    for (const e of lsTree(cwd, head).filter((x) => isManifest(x.path))) {
      const startup = new Set(startupFiles(e.path, tryShow(cwd, head, e.path) ?? ''));
      for (const p of changed) if (startup.has(p) && risky.has(p)) { risky.delete(p); extra.push(startupFinding(p, `run by a script in ${e.path}`)); }
    }
  }
  return merge(res, extra, ignore, o.repo ?? cwd, head);
}

/** Scan every file in a revision's tree (fresh clone, branch switch) without checking it out. */
export function scanTree(cwd: string, rev: string, o: ScanOptions): ScanResult {
  const aGlobs = assetGlobs(o.rules);
  const entries = lsTree(cwd, rev).filter((e) => e.type === 'blob' && e.mode !== '120000' && e.size <= 5_000_000);
  const blobs = readBlobs(cwd, [...new Set(entries.map((e) => e.sha))]);
  const cands: Candidate[] = [];
  for (const e of entries) {
    const buf = blobs.get(e.sha); const c: Candidate = { path: e.path };
    if (buf) {
      if (matchesAny(aGlobs, e.path)) c.head = buf.subarray(0, ASSET_HEAD_BYTES);
      if (isText(buf) && e.size <= MAX_FILE_BYTES && !isNoise(e.path)) c.lines = toLines(buf.toString('utf8'));
    }
    cands.push(c);
  }
  const res = evaluate(cands, { rules: o.rules, ignore: o.ignore ?? [], repo: o.repo ?? cwd, commit: rev });
  const extra: Finding[] = [];
  for (const e of lsTree(cwd, rev).filter((x) => x.type === 'blob' && x.size <= 20_000_000 && (isManifest(x.path) || isLockfile(x.path)))) {
    const text = tryShow(cwd, rev, e.path);
    if (text !== null) extra.push(...(isManifest(e.path) ? checkManifest : checkLock)(e.path, null, text, true));
  }
  return merge(res, extra, o.ignore ?? [], o.repo ?? cwd, rev);
}

function* walk(root: string, dir: string, budget: { n: number }): Generator<string> {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name); const st = lstatSync(full);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) { if (!SKIP_DIRS.has(name)) yield* walk(root, full, budget); }
    else if (st.isFile() && budget.n-- > 0) yield relative(root, full).split(sep).join('/');
  }
}

/** Scan files already on disk, before running anything. */
export function scanWorktree(dir: string, o: ScanOptions): ScanResult {
  const root = resolve(dir);
  const ignore = [...(o.ignore ?? [])];
  if (o.trustRepoIgnore) {
    try { const p = parseIgnore(readFileSync(join(root, '.guardignore'), 'utf8'), '.guardignore'); ignore.push(...p.entries); o.warnings?.push(...p.errors); } catch { /* none */ }
  }
  const aGlobs = assetGlobs(o.rules);
  const extra: Finding[] = [];
  function* cands(): Generator<Candidate> {
    for (const path of walk(root, root, { n: 50_000 })) {
      const full = join(root, path); const size = lstatSync(full).size; const c: Candidate = { path };
      if ((isManifest(path) || isLockfile(path)) && size <= 20_000_000) extra.push(...(isManifest(path) ? checkManifest : checkLock)(path, null, readFileSync(full, 'utf8'), true));
      if (matchesAny(aGlobs, path)) {
        const fd = openSync(full, 'r'); const b = Buffer.alloc(Math.min(size, ASSET_HEAD_BYTES));
        try { readSync(fd, b, 0, b.length, 0); } finally { closeSync(fd); }
        c.head = b;
      }
      if (size <= MAX_FILE_BYTES && !isNoise(path)) { const b = readFileSync(full); if (isText(b)) c.lines = toLines(b.toString('utf8')); }
      yield c;
    }
  }
  const res = evaluate(cands(), { rules: o.rules, ignore, repo: root });
  return merge(res, extra, ignore, root);
}
