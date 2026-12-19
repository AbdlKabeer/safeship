import { matchesAny } from './glob.ts';

export interface IgnoreEntry { rule: string; glob: string; reason: string }
export interface ParsedIgnore { entries: IgnoreEntry[]; errors: string[] }

/**
 * Format, one per line:   RS-007  scripts/**  -- build tooling legitimately shells out
 * A reason is REQUIRED. Entries without one are rejected, never silently applied.
 * Rule may be "*" to cover every rule for those paths (discouraged).
 */
export function parseIgnore(text: string, source = 'ignore file'): ParsedIgnore {
  const entries: IgnoreEntry[] = []; const errors: string[] = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const sep = line.indexOf(' -- ');
    const head = (sep < 0 ? line : line.slice(0, sep)).trim().split(/\s+/);
    const reason = sep < 0 ? '' : line.slice(sep + 4).trim();
    if (head.length !== 2 || !(head[0] === '*' || /^RS-\d{3}$/.test(head[0]!))) { errors.push(`${source}:${i + 1}: expected "RS-000 path-glob -- reason"`); return; }
    if (reason.length < 5) { errors.push(`${source}:${i + 1}: a reason (-- why) is required, so this entry was NOT applied`); return; }
    entries.push({ rule: head[0]!, glob: head[1]!, reason });
  });
  return { entries, errors };
}

export const isIgnored = (entries: readonly IgnoreEntry[], rule: string, path: string): boolean =>
  entries.some((e) => (e.rule === '*' || e.rule === rule) && matchesAny([e.glob], path));
