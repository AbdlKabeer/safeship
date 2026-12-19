import type { Action, Confidence, Severity } from '@safeship/core';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** What a rule looks at. */
export type RuleKind =
  | 'content'   // lines ADDED in a diff, or lines of a file in a tree/worktree scan
  | 'path'      // the file path alone (name or location is the signal)
  | 'asset'     // "binary" file (font/image) whose head contains script text
  | 'manifest'; // package.json-style files, matched per line

export interface RuleExample { text: string; path?: string }

export interface Rule {
  id: string;
  title: string;
  kind: RuleKind;
  severity: Severity;
  confidence: Confidence;
  /** Default action when no policy overrides it. */
  action: Action;
  /** JS regex source. For kind=path it is tested against the file path. */
  pattern: string;
  flags?: string;
  /** Glob-ish path filters (see matchPath in the engine, day 2). Empty = all files. */
  include?: string[];
  exclude?: string[];
  /** Only apply to lines at least this long (used for hidden-code rules). */
  minLineLength?: number;
  /** Plain-English explanation shown with every finding. */
  why: string;
  /** Threat catalogue IDs this rule helps catch, e.g. "T1". */
  threats: string[];
  /** Synthetic samples. Rules are tested against these on every run. */
  shouldMatch: RuleExample[];
  shouldNotMatch: RuleExample[];
}

const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'];
const CONFIDENCES = ['low', 'medium', 'high'];
const ACTIONS = ['allow', 'warn', 'quarantine', 'block'];
const KINDS = ['content', 'path', 'asset', 'manifest'];

export function validateRule(r: unknown, where: string): string[] {
  const errs: string[] = [];
  const o = r as Record<string, unknown>;
  const need = (k: string, t: string) => { if (typeof o[k] !== t) errs.push(`${where}: "${k}" must be a ${t}`); };
  if (typeof r !== 'object' || r === null) return [`${where}: rule must be an object`];
  need('id', 'string'); need('title', 'string'); need('pattern', 'string'); need('why', 'string');
  if (typeof o.id === 'string' && !/^RS-\d{3}$/.test(o.id)) errs.push(`${where}: id must look like RS-001`);
  if (!KINDS.includes(String(o.kind))) errs.push(`${where}: bad kind`);
  if (!SEVERITIES.includes(String(o.severity))) errs.push(`${where}: bad severity`);
  if (!CONFIDENCES.includes(String(o.confidence))) errs.push(`${where}: bad confidence`);
  if (!ACTIONS.includes(String(o.action))) errs.push(`${where}: bad action`);
  if (!Array.isArray(o.threats) || o.threats.length === 0) errs.push(`${where}: "threats" must list at least one threat id`);
  for (const k of ['shouldMatch', 'shouldNotMatch'] as const) {
    if (!Array.isArray(o[k]) || (o[k] as unknown[]).length === 0) errs.push(`${where}: "${k}" needs at least one example`);
  }
  if (typeof o.pattern === 'string') {
    try { new RegExp(o.pattern, typeof o.flags === 'string' ? o.flags : ''); }
    catch (e) { errs.push(`${where}: pattern does not compile: ${(e as Error).message}`); }
  }
  return errs;
}

export function compile(rule: Rule): RegExp {
  return new RegExp(rule.pattern, rule.flags ?? '');
}

/**
 * On disk, a rule's `pattern` and its examples may be written as arrays of fragments (`parts`).
 * They are joined when loaded. This keeps the rule files from containing the very strings they detect,
 * so the scanner does not flag its own repository (see the self-scan test).
 */
interface RawExample { text?: string; parts?: string[]; path?: string }
type RawRule = Omit<Rule, 'pattern' | 'shouldMatch' | 'shouldNotMatch'> & {
  pattern: string | string[];
  shouldMatch: RawExample[];
  shouldNotMatch: RawExample[];
};

const joinExample = (e: RawExample): RuleExample => ({ text: e.parts ? e.parts.join('') : (e.text ?? ''), ...(e.path ? { path: e.path } : {}) });

export function normalizeRule(r: RawRule): Rule {
  return {
    ...r,
    pattern: Array.isArray(r.pattern) ? r.pattern.join('') : r.pattern,
    shouldMatch: (r.shouldMatch ?? []).map(joinExample),
    shouldNotMatch: (r.shouldNotMatch ?? []).map(joinExample),
  };
}

export function loadRules(dir: string): Rule[] {
  const rules: Rule[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const parsed = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { rules: RawRule[] };
    rules.push(...parsed.rules.map(normalizeRule));
  }
  return rules;
}
