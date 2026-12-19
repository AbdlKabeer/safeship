import { execFileSync } from 'node:child_process';

/** Run git without a shell. Paths are not quoted (-z / quotepath off) so non-ASCII names survive. */
export function git(cwd: string, args: string[], input?: Buffer | string): Buffer {
  return execFileSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd, input, maxBuffer: 1024 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

export const gitText = (cwd: string, args: string[]): string => git(cwd, args).toString('utf8');

export function emptyTree(cwd: string): string {
  return gitText(cwd, ['hash-object', '-t', 'tree', '/dev/null']).trim();
}

export function tryShow(cwd: string, rev: string, path: string): string | null {
  try { return git(cwd, ['show', `${rev}:${path}`]).toString('utf8'); } catch { return null; }
}

export interface TreeEntry { mode: string; type: string; sha: string; size: number; path: string }

export function lsTree(cwd: string, rev: string): TreeEntry[] {
  const out = git(cwd, ['ls-tree', '-r', '-l', '-z', rev]).toString('utf8');
  const entries: TreeEntry[] = [];
  for (const rec of out.split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    const [mode, type, sha, size] = rec.slice(0, tab).split(/\s+/);
    entries.push({ mode: mode!, type: type!, sha: sha!, size: size === '-' ? 0 : Number(size), path: rec.slice(tab + 1) });
  }
  return entries;
}

/** Read many blobs with one `git cat-file --batch` process. */
export function readBlobs(cwd: string, shas: string[]): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  if (!shas.length) return out;
  const buf = git(cwd, ['cat-file', '--batch'], shas.join('\n') + '\n');
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) break;
    const [sha, type, size] = buf.toString('utf8', pos, nl).split(' ');
    if (type === 'missing' || size === undefined) { pos = nl + 1; continue; }
    const n = Number(size);
    out.set(sha!, buf.subarray(nl + 1, nl + 1 + n));
    pos = nl + 1 + n + 1;
  }
  return out;
}

export interface AddedLines { path: string; lines: Array<readonly [number, string]> }

/** Lines ADDED between two revisions, with file and line number. Deleted files are skipped. */
export function addedLines(cwd: string, base: string, head: string, excludeSpecs: string[]): AddedLines[] {
  const text = git(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-renames', '-U0', base, head, '--', '.', ...excludeSpecs.map((s) => `:(exclude,glob)${s}`)]).toString('utf8');
  const files: AddedLines[] = [];
  let cur: AddedLines | null = null; let line = 0;
  for (const l of text.split('\n')) {
    if (l.startsWith('+++ ')) {
      const p = l.slice(4).replace(/\t$/, '');
      cur = p.startsWith('b/') ? { path: p.slice(2), lines: [] } : null;
      if (cur) files.push(cur);
    } else if (l.startsWith('@@')) {
      const m = /\+(\d+)/.exec(l); line = m ? Number(m[1]) : 0;
    } else if (cur && l.startsWith('+')) { cur.lines.push([line++, l.slice(1)]); }
  }
  return files;
}

/** Paths that exist at `head` and changed since `base` (added or modified). */
export function changedPaths(cwd: string, base: string, head: string): string[] {
  const parts = git(cwd, ['diff', '--name-status', '-z', '--no-renames', base, head]).toString('utf8').split('\0');
  const paths: string[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i] && !parts[i]!.startsWith('D')) paths.push(parts[i + 1]!);
  return paths;
}
