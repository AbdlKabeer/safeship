import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Everything below runs against a throwaway HOME, git config and guard home. Never the developer's real ones.
const ROOT = mkdtempSync(join(tmpdir(), 'guard-cli-test-'));
const GUARD = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'cli', 'src', 'guard.ts');
Object.assign(process.env, {
  HOME: join(ROOT, 'home'), GIT_CONFIG_GLOBAL: join(ROOT, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GUARD_HOME: join(ROOT, 'ghome'),
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
});
delete process.env.GUARD_MODE; delete process.env.GUARD_ACTIVE;
mkdirSync(process.env.HOME!, { recursive: true });

// Synthetic loader marker, assembled at runtime so this file does not contain it.
const MARK = ['global', "['_", "V'] = '8-123-1';"].join('');
const BAD = { 'config.js': `module.exports = {};\n${MARK}\n` };

interface R { code: number; out: string }
const sh = (cmd: string, args: string[], cwd?: string, input?: string): R => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', input, timeout: 30_000 });
  return { code: r.status ?? -1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const git = (cwd: string, ...a: string[]) => sh('git', a, cwd);
const guard = (args: string[], cwd?: string) => sh(process.execPath, [GUARD, ...args], cwd);
const gcfg = () => git(ROOT, 'config', '--global', '--list').out;

function reset(): void {
  rmSync(process.env.GUARD_HOME!, { recursive: true, force: true });
  writeFileSync(process.env.GIT_CONFIG_GLOBAL!, '[user]\n\tname = t\n\temail = t@t\n[pull]\n\trebase = false\n');
  delete process.env.GUARD_MODE;
}
function put(dir: string, files: Record<string, string>): void {
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); }
}
function commit(dir: string, files: Record<string, string>, msg = 'c'): string {
  put(dir, files); git(dir, 'add', '-A'); const r = git(dir, 'commit', '-qm', msg); assert.equal(r.code, 0, r.out);
  return git(dir, 'rev-parse', 'HEAD').out.trim();
}
let n = 0;
function newRepo(files: Record<string, string>): string {
  const d = join(ROOT, `repo${n++}`); mkdirSync(d); git(d, 'init', '-q', '-b', 'main'); commit(d, files, 'init'); return d;
}
const head = (d: string) => git(d, 'rev-parse', 'HEAD').out.trim();
const clone = (src: string) => { const d = join(ROOT, `clone${n++}`); const r = git(ROOT, 'clone', '-q', src, d); return { d, r }; };
const quarantineRefs = (d: string) => git(d, 'for-each-ref', 'refs/guard/quarantine').out.trim();

test('install then uninstall restores the git config exactly', () => {
  reset();
  const before = gcfg();
  const i = guard(['install']); assert.equal(i.code, 0, i.out);
  assert.match(gcfg(), /core\.hookspath=.*ghome\/hooks/i);
  for (const h of ['post-merge', 'post-rewrite', 'post-checkout', 'post-commit', 'reference-transaction'])
    assert.ok(existsSync(join(process.env.GUARD_HOME!, 'hooks', h)), h);
  const u = guard(['uninstall']); assert.equal(u.code, 0, u.out);
  assert.equal(gcfg(), before);
  assert.ok(!existsSync(join(process.env.GUARD_HOME!, 'hooks')));
});

test('existing hooks: refuses without --chain, chains with it, restores on uninstall', () => {
  reset();
  const prev = join(ROOT, 'prev-hooks'); mkdirSync(prev, { recursive: true });
  const marker = join(ROOT, 'prev-hook-ran');
  writeFileSync(join(prev, 'post-commit'), `#!/bin/sh\necho ran > '${marker}'\n`, { mode: 0o755 });
  git(ROOT, 'config', '--global', 'core.hooksPath', prev);
  const before = gcfg();
  const refused = guard(['install']); assert.equal(refused.code, 2); assert.equal(gcfg(), before);
  assert.equal(guard(['install', '--chain']).code, 0);
  const r = newRepo({ 'a.txt': 'x\n' }); commit(r, { 'b.txt': 'y\n' });
  assert.ok(existsSync(marker), 'the previous hook must still run');
  assert.equal(guard(['uninstall']).code, 0);
  assert.equal(gcfg(), before);
});

test('other hooks keep running: the repo\'s own, or the previous global folder\'s', () => {
  reset();
  const mark = (dir: string, name: string, tag: string, extra = '') => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), `#!/bin/sh\n${extra}echo "${tag} $*" >> '${join(ROOT, tag)}'\n`, { mode: 0o755 });
  };
  const ran = (tag: string) => existsSync(join(ROOT, tag));
  const r = newRepo({ 'a.txt': 'x\n' });
  const own = join(r, '.git', 'hooks');
  mark(own, 'pre-commit', 'own-pre-commit');
  mark(own, 'post-checkout', 'own-post-checkout');
  mark(own, 'reference-transaction', 'own-ref', 'cat >/dev/null\n');
  assert.equal(guard(['install']).code, 0);
  commit(r, { 'b.txt': 'y\n' }); git(r, 'checkout', '-qb', 'other');
  assert.ok(ran('own-pre-commit') && ran('own-post-checkout') && ran('own-ref'));
  writeFileSync(join(own, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  put(r, { 'c.txt': 'z\n' }); git(r, 'add', '-A');
  assert.notEqual(git(r, 'commit', '-qm', 'no').code, 0, 'a failing pre-commit must still block the commit');
  assert.equal(guard(['uninstall']).code, 0);
  assert.ok(!existsSync(join(process.env.GUARD_HOME!, 'hooks')));

  reset();
  const prev = join(ROOT, 'prev-hooks2'); mark(prev, 'pre-push', 'prev-pre-push', 'cat >/dev/null\n');
  git(ROOT, 'config', '--global', 'core.hooksPath', prev);
  assert.equal(guard(['install', '--chain']).code, 0);
  const src = newRepo({ 'a.txt': 'x\n' }); const { d } = clone(src);
  git(d, 'checkout', '-qb', 'feature'); commit(d, { 'n.txt': '1\n' });
  assert.equal(git(d, 'push', '-q', 'origin', 'feature').code, 0);
  assert.ok(ran('prev-pre-push'));
  assert.equal(guard(['uninstall']).code, 0);
});

test('pull: clean change is applied, hostile change is rolled back and kept for review', () => {
  reset(); guard(['install']);
  const remote = newRepo({ 'app.js': 'a\n' }); const { d: local, r: c } = clone(remote); assert.equal(c.code, 0, c.out);
  commit(remote, { 'app.js': 'b\n' });
  assert.equal(git(local, 'pull', '-q').code, 0); assert.equal(head(local), head(remote));
  const safe = head(local);
  commit(remote, BAD);
  const p = git(local, 'pull', '-q');
  assert.match(p.out, /REJECTED/); assert.equal(head(local), safe); assert.ok(!existsSync(join(local, 'config.js')));
  assert.ok(quarantineRefs(local), 'rejected commits are kept under refs/guard/quarantine');
  guard(['uninstall']);
});

test('pull --rebase: hostile upstream is rolled back, local commit survives', () => {
  reset(); guard(['install']);
  const remote = newRepo({ 'app.js': 'a\n' }); const { d: local } = clone(remote);
  const mine = commit(local, { 'mine.txt': 'mine\n' });
  commit(remote, BAD);
  const p = git(local, 'pull', '--rebase', '-q');
  assert.match(p.out, /REJECTED/); assert.equal(head(local), mine); assert.ok(!existsSync(join(local, 'config.js')));
  assert.ok(existsSync(join(local, 'mine.txt'))); guard(['uninstall']);
});

test('fresh clone of a hostile repo: files are moved aside, not deleted, and guard release restores them', () => {
  reset(); guard(['install']);
  const remote = newRepo({ ...BAD, 'readme.md': 'hi\n' });
  const { d, r } = clone(remote); assert.match(r.out, /REJECTED/);
  assert.ok(!existsSync(join(d, 'config.js')) && !existsSync(join(d, 'readme.md')), 'worktree must be inert');
  const q = join(d, '.git', 'guard-quarantine'); assert.ok(existsSync(q));
  assert.ok(existsSync(join(q, readdirSync(q)[0]!, 'config.js')), 'file kept in quarantine');
  assert.match(guard(['release'], d).out, /restored 2 file/); assert.ok(existsSync(join(d, 'config.js')));
  guard(['uninstall']);
});

test('block mode deletes a hostile fresh clone\'s files but history stays restorable', () => {
  reset(); guard(['install']); guard(['mode', 'block']);
  const remote = newRepo(BAD); const { d } = clone(remote);
  assert.ok(!existsSync(join(d, 'config.js'))); assert.ok(!existsSync(join(d, '.git', 'guard-quarantine')));
  git(d, 'restore', '.'); assert.ok(existsSync(join(d, 'config.js'))); guard(['uninstall']);
});

test('branch switch to a hostile branch is undone', () => {
  reset(); guard(['install']);
  const r = newRepo({ 'a.txt': 'x\n' });
  git(r, 'checkout', '-q', '-b', 'evil'); commit(r, BAD); git(r, 'checkout', '-q', 'main');
  const before = head(r);
  const sw = git(r, 'checkout', 'evil');
  assert.match(sw.out, /REJECTED/); assert.equal(git(r, 'rev-parse', '--abbrev-ref', 'HEAD').out.trim(), 'main');
  assert.equal(head(r), before); assert.ok(!existsSync(join(r, 'config.js'))); guard(['uninstall']);
});

test('git reset --hard to a hostile commit is undone', () => {
  reset(); guard(['install']);
  const remote = newRepo({ 'a.txt': 'x\n' }); const { d: local } = clone(remote);
  const safe = head(local); commit(remote, BAD);
  git(local, 'fetch', '-q', 'origin');
  const rs = git(local, 'reset', '--hard', 'origin/main');
  assert.match(rs.out, /REJECTED/); assert.equal(head(local), safe); assert.ok(!existsSync(join(local, 'config.js'))); guard(['uninstall']);
});

test('cherry-pick of a hostile commit is undone', () => {
  reset(); guard(['install']);
  const r = newRepo({ 'a.txt': 'x\n' });
  git(r, 'checkout', '-q', '-b', 'evil'); commit(r, BAD); git(r, 'checkout', '-q', 'main');
  const before = head(r);
  const cp = git(r, 'cherry-pick', 'evil');
  assert.match(cp.out, /REJECTED/); assert.equal(head(r), before); assert.ok(!existsSync(join(r, 'config.js'))); guard(['uninstall']);
});

test('mode warn: findings are printed but nothing is rolled back', () => {
  reset(); guard(['install']); guard(['mode', 'warn']);
  const remote = newRepo({ 'a.txt': 'x\n' }); const { d: local } = clone(remote);
  commit(remote, BAD);
  const p = git(local, 'pull', '-q');
  assert.match(p.out, /RS-001/); assert.equal(head(local), head(remote)); guard(['uninstall']);
});

test('safe-pull and safe-clone refuse hostile code without any hooks installed', () => {
  reset();
  const remote = newRepo({ 'a.txt': 'x\n' }); const { d: local } = clone(remote);
  commit(remote, { 'a.txt': 'y\n' });
  assert.equal(guard(['safe-pull'], local).code, 0); assert.equal(head(local), head(remote));
  const safe = head(local); commit(remote, BAD);
  const bad = guard(['safe-pull'], local);
  assert.equal(bad.code, 1); assert.match(bad.out, /Nothing was merged/); assert.equal(head(local), safe);

  const target = join(ROOT, `sc${n++}`);
  const sc = guard(['safe-clone', remote, target]);
  assert.equal(sc.code, 1); assert.match(sc.out, /UNCHECKED-OUT/); assert.ok(!existsSync(join(target, 'config.js')));
  const cleanRemote = newRepo({ 'ok.txt': 'fine\n' }); const t2 = join(ROOT, `sc${n++}`);
  assert.equal(guard(['safe-clone', cleanRemote, t2]).code, 0); assert.ok(existsSync(join(t2, 'ok.txt')));
});

test('ordinary git use stays fast and never hangs with hooks installed', () => {
  reset(); guard(['install']);
  const r = newRepo({ 'a.txt': 'x\n' });
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) commit(r, { [`f${i}.txt`]: 'x\n' });
  git(r, 'reset', '--hard', 'HEAD'); git(r, 'checkout', '-q', '-b', 'topic'); git(r, 'checkout', '-q', 'main');
  assert.ok(Date.now() - t0 < 15_000, `took ${Date.now() - t0}ms`);
  guard(['uninstall']);
});

test('doctor: reports state, exit code follows protection, never prints secrets', () => {
  reset();
  const secret = 'npm_SUPERSECRETVALUE123';
  writeFileSync(join(process.env.HOME!, '.npmrc'), `//registry.npmjs.org/:_authToken=${secret}\n`);
  const before = guard(['doctor']); assert.equal(before.code, 1); assert.match(before.out, /not installed/);
  assert.match(before.out, /plaintext token/); assert.ok(!before.out.includes(secret));
  guard(['install']);
  const after = guard(['doctor']); assert.equal(after.code, 0, after.out); assert.match(after.out, /hooks installed/);
  assert.ok(!after.out.includes(secret)); guard(['uninstall']); rmSync(join(process.env.HOME!, '.npmrc'));
});

test.after(() => rmSync(ROOT, { recursive: true, force: true }));
