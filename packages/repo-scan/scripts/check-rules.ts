/**
 * Validates every rule file and runs each rule against its own synthetic examples.
 * Exit code 1 on any problem, so it can gate CI.
 */
import { loadRules, validateRule, compile } from '../src/rules.ts';
import type { Rule, RuleExample } from '../src/rules.ts';
import { matchesAny as anyGlob } from '../src/glob.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'rules');
const rules = loadRules(dir);
const errors: string[] = [];
const ids = new Set<string>();

function applies(rule: Rule, path: string): boolean {
  if (rule.include?.length && !anyGlob(rule.include, path)) return false;
  return !anyGlob(rule.exclude, path);
}
function hits(rule: Rule, ex: RuleExample): boolean {
  const fallback = rule.kind === 'asset' ? 'public/fonts/a.woff2' : rule.kind === 'manifest' ? 'package.json' : 'src/example.js';
  const path = ex.path ?? (rule.kind === 'path' ? ex.text : fallback);
  if (!applies(rule, path)) return false;
  if (rule.minLineLength && ex.text.length < rule.minLineLength) return false;
  return compile(rule).test(rule.kind === 'path' ? path : ex.text);
}

for (const r of rules) {
  if (ids.has(r.id)) errors.push(`${r.id}: duplicate id`);
  ids.add(r.id);
  const v = validateRule(r, r.id);
  if (v.length) { errors.push(...v); continue; }
  for (const ex of r.shouldMatch) if (!hits(r, ex)) errors.push(`${r.id}: should MATCH but did not: ${ex.text.slice(0, 60)}`);
  for (const ex of r.shouldNotMatch) if (hits(r, ex)) errors.push(`${r.id}: should NOT match but did: ${ex.text.slice(0, 60)}`);
}

if (errors.length) { console.error(errors.join('\n')); console.error(`\n${errors.length} problem(s) in ${rules.length} rules`); process.exit(1); }
console.log(`ok: ${rules.length} rules valid, all examples behave as expected`);
