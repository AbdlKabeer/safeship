import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScanResult } from './engine.ts';
import { parseIgnore } from './ignore.ts';
import type { IgnoreEntry } from './ignore.ts';
import { loadRules } from './rules.ts';
import type { Rule } from './rules.ts';

/** Where guard keeps its config, ignore file, hooks and state. Override with GUARD_HOME (used by tests). */
export const guardHome = (): string => process.env.GUARD_HOME ?? join(homedir(), '.config', 'guard');
export const rulesDir = (): string => join(dirname(fileURLToPath(import.meta.url)), '..', 'rules');

export interface ScanContext { rules: Rule[]; ignore: IgnoreEntry[]; warnings: string[] }

/** Rules plus the user's OWN ignore file (never one that comes from the repo being scanned). */
export function loadScanContext(ignoreFile?: string): ScanContext {
  const file = ignoreFile ?? process.env.GUARD_IGNORE ?? join(guardHome(), 'ignore');
  const parsed = existsSync(file) ? parseIgnore(readFileSync(file, 'utf8'), file) : { entries: [], errors: [] as string[] };
  return { rules: loadRules(rulesDir()), ignore: parsed.entries, warnings: parsed.errors };
}

export function renderResult(r: ScanResult, warnings: string[] = []): string {
  const out: string[] = [];
  for (const f of r.findings) {
    out.push(`  [${f.rule}] ${f.severity}/${f.confidence} -> ${f.action}  ${f.subject.path}${f.evidence.line ? `:${f.evidence.line}` : ''}`);
    out.push(`      ${f.title}. ${f.why}`);
    if (f.evidence.snippet) out.push(`      > ${f.evidence.snippet}`);
    else if (f.guard === 'supply-chain' && f.evidence.detail) out.push(`      > ${f.evidence.detail}`);
  }
  for (const w of warnings) out.push(`  (!) ${w}`);
  out.push(`${r.verdict.toUpperCase()}: ${r.findings.length} finding(s), ${r.suppressed} suppressed, ${r.filesScanned} file(s), ${r.ms}ms`);
  return out.join('\n');
}
