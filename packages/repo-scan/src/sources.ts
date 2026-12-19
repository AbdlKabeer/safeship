import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { evaluate, isNoise, ASSET_HEAD_BYTES, MAX_FILE_BYTES, NOISE_GLOBS } from './engine.ts';
import type { Candidate, ScanResult } from './engine.ts';
import { addedLines, changedPaths, emptyTree, git, lsTree, readBlobs, tryShow } from './git.ts';
import { matchesAny } from './glob.ts';
import { parseIgnore } from './ignore.ts';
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
  for (const path of changedPaths(cwd, base, head)) {
    const c: Candidate = { path };
    const lines = added.get(path);
    if (lines) c.lines = lines;
    if (matchesAny(aGlobs, path)) { try { c.head = git(cwd, ['show', `${head}:${path}`]).subarray(0, ASSET_HEAD_BYTES); } catch { /* removed or unreadable */ } }
    cands.push(c);
  }
  return evaluate(cands, { rules: o.rules, ignore, repo: o.repo ?? cwd, commit: head });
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
  return evaluate(cands, { rules: o.rules, ignore: o.ignore ?? [], repo: o.repo ?? cwd, commit: rev });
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
  function* cands(): Generator<Candidate> {
    for (const path of walk(root, root, { n: 50_000 })) {
      const full = join(root, path); const size = lstatSync(full).size; const c: Candidate = { path };
      if (matchesAny(aGlobs, path)) {
        const fd = openSync(full, 'r'); const b = Buffer.alloc(Math.min(size, ASSET_HEAD_BYTES));
        try { readSync(fd, b, 0, b.length, 0); } finally { closeSync(fd); }
        c.head = b;
      }
      if (size <= MAX_FILE_BYTES && !isNoise(path)) { const b = readFileSync(full); if (isText(b)) c.lines = toLines(b.toString('utf8')); }
      yield c;
    }
  }
  return evaluate(cands(), { rules: o.rules, ignore, repo: root });
}
