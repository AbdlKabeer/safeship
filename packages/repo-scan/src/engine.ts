import { randomUUID } from 'node:crypto';
import type { Action, Finding } from '@safeship/core';
import { truncate } from '@safeship/core';
import { matchesAny } from './glob.ts';
import { isIgnored } from './ignore.ts';
import type { IgnoreEntry } from './ignore.ts';
import type { Rule } from './rules.ts';

/** One file as the engine sees it, however it was obtained (diff, git tree, or disk). */
export interface Candidate {
  path: string;
  /** Text lines to check: [lineNumber, text]. Absent for binary files. */
  lines?: ReadonlyArray<readonly [number, string]>;
  /** First bytes of the file, for asset-disguise checks. */
  head?: Buffer;
}

export interface EvalOptions {
  rules: Rule[];
  ignore?: readonly IgnoreEntry[];
  repo?: string;
  commit?: string;
  /** Line-check generated and third-party files too (used when scanning installed packages). */
  includeNoise?: boolean;
}

export interface ScanResult {
  findings: Finding[];
  suppressed: number;
  filesScanned: number;
  verdict: Action;
  ms: number;
}

/** Files whose content rules would only produce noise (generated, minified, lock data). */
export const NOISE_GLOBS = ['**/node_modules/**', '**/*.min.*', '**/*.map', '**/*.svg', '**/*.lock', '**/package-lock.json', '**/pnpm-lock.yaml'];
export const isNoise = (path: string): boolean => matchesAny(NOISE_GLOBS, path);
export const MAX_FILE_BYTES = 1_000_000;
export const ASSET_HEAD_BYTES = 3000;
const PER_RULE_PER_FILE = 3;
const ACTION_ORDER: Action[] = ['allow', 'warn', 'quarantine', 'block'];
export const worstAction = (a: Action, b: Action): Action => (ACTION_ORDER.indexOf(a) >= ACTION_ORDER.indexOf(b) ? a : b);

const applies = (r: Rule, path: string) => (!r.include?.length || matchesAny(r.include, path)) && !matchesAny(r.exclude, path);

function snippetFor(line: string, idx: number): string {
  const start = Math.max(0, idx - 30);
  return truncate(line.slice(start, start + 120).replace(/\s{4,}/g, ' ⟨whitespace⟩ '), 160);
}

export function evaluate(cands: Iterable<Candidate>, o: EvalOptions): ScanResult {
  const t0 = performance.now();
  const compiled = o.rules.map((rule) => ({ rule, re: new RegExp(rule.pattern, rule.flags ?? '') }));
  const findings: Finding[] = []; let suppressed = 0; let filesScanned = 0;

  const emit = (rule: Rule, path: string, ev: Finding['evidence']): void => {
    if (o.ignore && isIgnored(o.ignore, rule.id, path)) { suppressed++; return; }
    findings.push({
      id: randomUUID(), guard: 'repo', rule: rule.id, title: rule.title, why: rule.why,
      severity: rule.severity, confidence: rule.confidence,
      subject: { ...(o.repo ? { repo: o.repo } : {}), path, ...(o.commit ? { commit: o.commit } : {}) },
      evidence: ev, action: rule.action, ts: new Date().toISOString(),
    });
  };

  for (const c of cands) {
    filesScanned++;
    const noise = !o.includeNoise && isNoise(c.path);
    const hitsPerRule = new Map<string, number>();
    for (const { rule, re } of compiled) {
      if (!applies(rule, c.path)) continue;
      if (rule.kind === 'path') {
        if (re.test(c.path)) emit(rule, c.path, { detail: 'file path matches' });
      } else if (rule.kind === 'asset') {
        if (c.head && re.test(c.head.toString('latin1', 0, ASSET_HEAD_BYTES))) emit(rule, c.path, { detail: 'script-like text in the first bytes of a non-script file' });
      } else if (c.lines && !noise) {
        for (const [no, raw] of c.lines) {
          const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
          if (rule.minLineLength && line.length < rule.minLineLength) continue;
          const m = re.exec(line);
          if (!m) continue;
          const n = (hitsPerRule.get(rule.id) ?? 0) + 1; hitsPerRule.set(rule.id, n);
          if (n > PER_RULE_PER_FILE) break;
          emit(rule, c.path, {
            line: no,
            snippet: rule.minLineLength ? `[${rule.id === 'RS-008' ? 'line' : 'long line'} of ${line.length} chars] ${snippetFor(line, 0)}` : snippetFor(line, m.index),
          });
        }
      }
    }
  }

  const order = ['critical', 'high', 'medium', 'low', 'info'];
  findings.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
  const verdict = findings.reduce<Action>((v, f) => worstAction(v, f.action), 'allow');
  return { findings, suppressed, filesScanned, verdict, ms: Math.round(performance.now() - t0) };
}
