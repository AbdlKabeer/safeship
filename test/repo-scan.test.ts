import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRules, parseIgnore, scanDiff, scanTree, scanWorktree } from '../packages/repo-scan/src/index.ts';

// Isolate from the developer's own global git config and hooks.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });

// Synthetic loader marker, assembled at runtime so this file does not contain it (the scanner must scan clean on itself).
const MARK = ['global', "['_", "V'] = '8-123-1';"].join('');

const rules = loadRules(join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'repo-scan', 'rules'));
const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();

/** Make a throwaway repo. `files` are all synthetic and harmless. */
function repo(files: Record<string, string | Buffer>): string {
  const d = mkdtempSync(join(tmpdir(), 'guard-test-'));
  sh(d, 'init', '-q', '-b', 'main');
  put(d, files);
  sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'init');
  return d;
}
function put(d: string, files: Record<string, string | Buffer>) {
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(d, p)), { recursive: true }); writeFileSync(join(d, p), c); }
}
function commit(d: string, files: Record<string, string | Buffer>): [string, string] {
  const base = sh(d, 'rev-parse', 'HEAD'); put(d, files);
  sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'change');
  return [base, sh(d, 'rev-parse', 'HEAD')];
}
const ids = (r: { findings: Array<{ rule: string }> }) => [...new Set(r.findings.map((f) => f.rule))].sort();
const cleanup = (d: string) => rmSync(d, { recursive: true, force: true });

test('clean change is allowed', () => {
  const d = repo({ 'README.md': 'hi\n', 'src/a.js': 'export const a = 1;\n' });
  const [b, h] = commit(d, { 'src/a.js': 'export const a = 2;\n', 'docs/notes.md': 'notes\n' });
  const r = scanDiff(d, b, h, { rules });
  assert.equal(r.verdict, 'allow'); assert.equal(r.findings.length, 0); cleanup(d);
});

test('diff: loader marker is blocked, with file and line', () => {
  const d = repo({ 'a.js': 'x\n' });
  const [b, h] = commit(d, { 'config.js': `module.exports = {};\n${MARK}\n` });
  const r = scanDiff(d, b, h, { rules });
  assert.equal(r.verdict, 'block');
  const f = r.findings.find((x) => x.rule === 'RS-001')!;
  assert.equal(f.subject.path, 'config.js'); assert.equal(f.evidence.line, 2); cleanup(d);
});

test('diff: auto-run editor task, hook dir and install script are quarantined', () => {
  const d = repo({ 'package.json': '{"name":"x","scripts":{"test":"jest"}}\n' });
  const [b, h] = commit(d, {
    '.vscode/tasks.json': '{"tasks":[{"runOptions":{"runOn":"folderOpen"}}]}\n',
    '.husky/pre-commit': 'echo hi\n',
    'package.json': '{"name":"x","scripts":{"postinstall":"node ./setup.js"}}\n',
  });
  const r = scanDiff(d, b, h, { rules });
  assert.deepEqual(ids(r), ['RS-010', 'RS-011', 'RS-020']); assert.equal(r.verdict, 'quarantine'); cleanup(d);
});

test('diff: code hidden behind whitespace is caught', () => {
  const d = repo({ 'a.js': 'x\n' });
  const [b, h] = commit(d, { 'lib/util.js': `const ok = 1;${' '.repeat(220)}require('./other');\n` });
  assert.ok(ids(scanDiff(d, b, h, { rules })).includes('RS-009')); cleanup(d);
});

test('diff: deleted files and lockfiles are not flagged', () => {
  const d = repo({ 'init': 'x', 'package-lock.json': '{}' });
  sh(d, 'rm', '-q', 'init');
  const base = sh(d, 'rev-parse', 'HEAD'); sh(d, 'commit', '-qm', 'del');
  const [b, h] = commit(d, { 'package-lock.json': `{"x":"${MARK.repeat(30)}"}` });
  assert.equal(scanDiff(d, base, sh(d, 'rev-parse', 'HEAD~1'), { rules }).findings.length, 0);
  assert.equal(scanDiff(d, b, h, { rules }).findings.length, 0); cleanup(d);
});

test('new Function is flagged in source but allowed in test files', () => {
  const d = repo({ 'a.js': 'x\n' });
  const [b, h] = commit(d, { 'src/run.js': "const f = new Function('return 1');\n", 'test/run.test.js': "const f = new Function('return 1');\n" });
  const r = scanDiff(d, b, h, { rules });
  const hits = r.findings.filter((f) => f.rule === 'RS-006').map((f) => f.subject.path);
  assert.deepEqual(hits, ['src/run.js']); cleanup(d);
});

test('tree: fresh-clone style scan finds init, api.js and a disguised font', () => {
  const d = repo({
    'init': 'echo synthetic\n', 'api.js': 'module.exports = 1;\n',
    'public/fonts/a.woff2': Buffer.concat([Buffer.from([0, 1, 2, 3]), Buffer.from("global[ 'x' ] = 1;"), Buffer.from([0, 9])]),
    'src/ok.js': 'export {};\n',
  });
  const r = scanTree(d, 'HEAD', { rules });
  assert.deepEqual(ids(r), ['RS-013', 'RS-014', 'RS-015']); assert.equal(r.verdict, 'block'); cleanup(d);
});

test('worktree: scans files on disk and skips node_modules', () => {
  const d = repo({ 'ok.js': 'x\n' });
  put(d, { 'api.js': 'module.exports = 1;\n', 'node_modules/evil/api.js': `${MARK}\n`, 'build.config.js': `const a = 1;${' '.repeat(220)}require('b');\n` });
  const r = scanWorktree(d, { rules });
  assert.deepEqual(ids(r), ['RS-009', 'RS-013']); cleanup(d);
});

test('ignore: reason is required, user ignore works, incoming .guardignore is NOT trusted', () => {
  const bad = parseIgnore('RS-013 api.js\nRS-013 api.js -- ok\nnot a rule\n');
  assert.equal(bad.entries.length, 0); assert.equal(bad.errors.length, 3);

  const d = repo({ 'a.js': 'x\n' });
  const [b, h] = commit(d, { 'api.js': 'module.exports = 1;\n', '.guardignore': 'RS-013 api.js -- attacker says it is fine\n' });
  const attacker = scanDiff(d, b, h, { rules });
  assert.ok(ids(attacker).includes('RS-013'), 'repo-supplied ignore must not silence findings');

  const mine = parseIgnore('RS-013 api.js -- this project really has a root api.js\n');
  const r = scanDiff(d, b, h, { rules, ignore: mine.entries });
  assert.equal(r.findings.filter((f) => f.rule === 'RS-013').length, 0); assert.equal(r.suppressed, 1);

  // an ignore file that already existed at `base` IS trusted
  const d2 = repo({ '.guardignore': 'RS-014 init -- this project ships a legitimate init script\n' });
  const [b2, h2] = commit(d2, { init: 'echo synthetic\n' });
  const trusted = scanDiff(d2, b2, h2, { rules });
  assert.equal(trusted.findings.length, 0); assert.equal(trusted.suppressed, 1);
  cleanup(d); cleanup(d2);
});

test('performance: a 5,000-line diff scans in under 2s', () => {
  const d = repo({ 'a.js': 'x\n' });
  const body = Array.from({ length: 5000 }, (_, i) => `export const v${i} = '${'x'.repeat(90)}';`).join('\n');
  const [b, h] = commit(d, { 'src/big.js': body });
  const r = scanDiff(d, b, h, { rules });
  assert.equal(r.findings.length, 0); assert.ok(r.ms < 2000, `took ${r.ms}ms`); cleanup(d);
});

test('safeship scans clean on itself (no rule, example, test or doc trips the scanner)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const r = scanWorktree(root, { rules });
  assert.deepEqual(r.findings.map((f) => `${f.rule} ${f.subject.path}:${f.evidence.line ?? ''}`), []);
  assert.equal(r.verdict, 'allow');
});
