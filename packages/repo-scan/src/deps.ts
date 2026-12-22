/**
 * Dependency and lockfile checks. Unlike the line rules these compare two versions of a file
 * (what did this change ADD?), so they live in code. Offline only: no package names leave the machine.
 */
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import type { Action, Confidence, Finding, Severity } from '@safeship/core';
import { truncate } from '@safeship/core';

interface Meta { title: string; why: string; severity: Severity; confidence: Confidence; action: Action }
export const DEP_RULES: Record<string, Meta> = {
  'RS-023': { title: 'A file that your start/test scripts run was changed and now runs commands', severity: 'high', confidence: 'medium', action: 'quarantine',
    why: 'Code in a startup file runs as soon as you start or test the app. This change adds command execution or a remote lookup to such a file.' },
  'RS-101': { title: 'Dependency installed straight from a git repository', severity: 'medium', confidence: 'medium', action: 'warn',
    why: 'Git dependencies skip the registry, so their content can change without a new version. Check who owns the repository and pin a commit.' },
  'RS-102': { title: 'Dependency installed from a raw URL', severity: 'high', confidence: 'medium', action: 'quarantine',
    why: 'A tarball URL can serve anything, to anyone, at any time. Legitimate packages come from a registry.' },
  'RS-103': { title: 'Lockfile downloads a package from an unfamiliar host', severity: 'high', confidence: 'medium', action: 'quarantine',
    why: 'Editing download addresses in a lockfile swaps the code you install while package.json looks untouched.' },
  'RS-104': { title: 'Same package version now has different contents', severity: 'high', confidence: 'high', action: 'quarantine',
    why: 'A published version never changes. A different integrity hash for the same version means the lockfile was altered.' },
  'RS-105': { title: 'New dependency runs a script during install', severity: 'medium', confidence: 'low', action: 'warn',
    why: 'Install scripts execute code on your machine during npm install. Many real packages need one, so check that this one is expected.' },
  'RS-106': { title: 'Dependency name looks like a misspelling of a popular package', severity: 'high', confidence: 'medium', action: 'quarantine',
    why: 'Attackers publish packages one typo away from popular ones and wait for someone to install them.' },
};

function finding(rule: string, path: string, detail: string, action?: Action): Finding {
  const m = DEP_RULES[rule]!;
  return { id: randomUUID(), guard: rule === 'RS-023' ? 'repo' : 'supply-chain', rule, title: m.title, why: m.why, severity: m.severity, confidence: m.confidence,
    subject: { path }, evidence: { snippet: truncate(detail), detail }, action: action ?? m.action, ts: new Date().toISOString() };
}

const POPULAR = new Set(('lodash lodash-es express axios mongoose moment webpack eslint prettier typescript rollup vite dotenv chalk commander debug request async bluebird ' +
  'underscore classnames redux react react-dom preact react-router react-router-dom react-native react-redux redux-thunk react-query jquery bootstrap tailwindcss postcss ' +
  'autoprefixer babel jest mocha chai sinon nodemon cors helmet morgan multer passport bcrypt bcryptjs jsonwebtoken socket.io rimraf mkdirp fs-extra glob blob minimist ' +
  'yargs yarn inquirer winston pino formik next nest nuxt svelte angular vuex pinia prisma sequelize typeorm mysql mysql2 redis ioredis mongodb sqlite3 graphql form-data ' +
  'node-fetch superagent cheerio puppeteer playwright sharp jimp nodemailer stripe twilio aws-sdk firebase supabase ethers web3 uuid nanoid date-fns dayjs ramda rxjs ' +
  'core-js tslib esbuild parcel gulp grunt husky lint-staged ts-node concurrently cross-env cross-spawn semver shelljs colors ansi-styles supports-color readable-stream ' +
  'body-parser cookie-parser compression express-session serve-static http-proxy path-to-regexp marked highlight.js three chart.js immer framer-motion styled-components ' +
  'emotion sass less clsx vitest cypress storybook turbo lerna electron expo metro openai discord.js core cors knex nanoevents ' +
  // real packages that happen to sit one letter from another one
  'color xlsx jose ulid cuid mime send serve sirv yaml toml json5 open execa cron croner luxon bull bullmq nats mqtt csv globby luxon swr viem wagmi mobx urql jotai faker chance boxen meow').split(' '));

/** true when a and b differ by exactly one insert, delete, substitution or swap of neighbours. */
export function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

export function looksLikeTyposquat(name: string): string | null {
  if (name.startsWith('@') || name.length < 4 || POPULAR.has(name)) return null;
  for (const p of POPULAR) if (p.length >= 4 && oneEditApart(name, p)) return p;
  return null;
}

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
const parseJson = (t: string | null): Record<string, unknown> => { try { return t ? (JSON.parse(t) as Record<string, unknown>) : {}; } catch { return {}; } };
function deps(text: string | null): Map<string, string> {
  const j = parseJson(text); const out = new Map<string, string>();
  for (const s of SECTIONS) for (const [n, v] of Object.entries((j[s] ?? {}) as Record<string, unknown>)) if (typeof v === 'string') out.set(n, v);
  return out;
}

const isGit = (spec: string) => /^(git(\+[a-z]+)?:|github:|gitlab:|bitbucket:)/i.test(spec) || /^https?:\/\/\S+\.git(#.*)?$/i.test(spec) || /^[\w.-]+\/[\w.-]+(#.*)?$/.test(spec);

/** `base === null` with `snapshot` set means "judge the whole file" (fresh clone, files on disk). */
export function checkManifest(path: string, base: string | null, head: string, snapshot: boolean): Finding[] {
  const before = deps(base); const out: Finding[] = [];
  for (const [name, spec] of deps(head)) {
    if (!snapshot && before.get(name) === spec) continue;
    if (/^(file|link|workspace|portal):/.test(spec)) continue;
    if (isGit(spec)) out.push(finding('RS-101', path, `${name}: ${spec}`));
    else if (/^https?:\/\//i.test(spec)) out.push(finding('RS-102', path, `${name}: ${spec}`));
    const target = spec.startsWith('npm:') ? spec.slice(4).replace(/(?<=.)@[^@]*$/, '') : name;
    if (snapshot || !before.has(name)) {
      const like = looksLikeTyposquat(target);
      if (like) out.push(finding('RS-106', path, `"${target}" is one letter from "${like}"`, snapshot ? 'warn' : undefined));
    }
  }
  return out;
}

export interface LockEntry { name: string; version: string; resolved?: string; integrity?: string; installScript?: boolean }

function parseNpmLock(text: string): LockEntry[] {
  const j = parseJson(text); const out: LockEntry[] = [];
  const add = (name: string, v: Record<string, unknown>) => out.push({ name, version: String(v.version ?? ''),
    ...(typeof v.resolved === 'string' ? { resolved: v.resolved } : {}), ...(typeof v.integrity === 'string' ? { integrity: v.integrity } : {}), ...(v.hasInstallScript ? { installScript: true } : {}) });
  if (j.packages) {
    for (const [key, v] of Object.entries(j.packages as Record<string, Record<string, unknown>>)) if (key.includes('node_modules/') && !v.link) add(key.split('node_modules/').pop()!, v);
  } else {
    const walk = (d: Record<string, Record<string, unknown>>) => { for (const [n, v] of Object.entries(d)) { add(n, v); if (v.dependencies) walk(v.dependencies as Record<string, Record<string, unknown>>); } };
    if (j.dependencies) walk(j.dependencies as Record<string, Record<string, unknown>>);
  }
  return out;
}

const unquote = (s: string) => s.replace(/^["']|["']$/g, '');
const nameOf = (spec: string) => { const s = unquote(spec.trim()); const at = s.indexOf('@', 1); return at > 0 ? s.slice(0, at) : s; };

function parseYarnLock(text: string): LockEntry[] {
  const out: LockEntry[] = []; let cur: LockEntry | null = null;
  for (const line of text.split('\n')) {
    if (line && !line.startsWith(' ') && !line.startsWith('#') && line.trimEnd().endsWith(':')) {
      const name = nameOf(line.trimEnd().slice(0, -1).split(',')[0]!);
      cur = name === '__metadata' ? null : { name, version: '' };
      if (cur) out.push(cur);
      continue;
    }
    const m = cur && /^\s+(version|resolved|integrity|checksum):?\s+(.+)$/.exec(line);
    if (!m || !cur) continue;
    const value = unquote(m[2]!.trim());
    if (m[1] === 'version') cur.version = value;
    else if (m[1] === 'resolved') cur.resolved = value.split('#')[0]!;
    else cur.integrity = value;
  }
  return out;
}

function parsePnpmLock(text: string): LockEntry[] {
  const out: LockEntry[] = []; let inPackages = false; let cur: LockEntry | null = null;
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) { inPackages = line.startsWith('packages:'); cur = null; continue; }
    if (!inPackages) continue;
    const key = /^ {2}(\S.*?):\s*$/.exec(line);
    if (key) {
      const k = unquote(key[1]!).replace(/^\//, '').replace(/\(.*$/, '');
      const at = k.lastIndexOf('@'); const slash = k.lastIndexOf('/');
      const cut = at > 0 ? at : slash;
      cur = cut > 0 ? { name: k.slice(0, cut), version: k.slice(cut + 1) } : null;
      if (cur) out.push(cur);
      continue;
    }
    if (!cur) continue;
    const integrity = /integrity:\s*([\w+/=-]+)/.exec(line); if (integrity) cur.integrity = integrity[1]!;
    const tarball = /tarball:\s*([^,}\s]+)/.exec(line); if (tarball) cur.resolved = unquote(tarball[1]!);
    if (/requiresBuild:\s*true/.test(line)) cur.installScript = true;
  }
  return out;
}

export const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml'];
export function parseLock(path: string, text: string | null): LockEntry[] {
  if (!text) return [];
  const file = posix.basename(path);
  return file === 'yarn.lock' ? parseYarnLock(text) : file === 'pnpm-lock.yaml' ? parsePnpmLock(text) : parseNpmLock(text);
}

const REGISTRIES = new Set(['registry.npmjs.org', 'registry.yarnpkg.com', 'registry.npmmirror.com', 'npm.pkg.github.com']);
const hostOf = (url: string | undefined): string | null => { try { const u = new URL(url!); return /^https?:$/.test(u.protocol) ? u.host : null; } catch { return null; } };
const algo = (i: string) => i.split('-')[0];
const PER_RULE = 5;

export function checkLock(path: string, base: string | null, head: string, snapshot: boolean): Finding[] {
  const before = parseLock(path, base);
  const byKey = new Map(before.map((e) => [`${e.name}@${e.version}`, e]));
  const names = new Set(before.map((e) => e.name));
  const knownHosts = new Set([...REGISTRIES, ...before.map((e) => hostOf(e.resolved)).filter((h): h is string => !!h)]);
  const out: Finding[] = []; const count = new Map<string, number>();
  const emit = (rule: string, detail: string, action?: Action) => { const n = (count.get(rule) ?? 0) + 1; count.set(rule, n); if (n <= PER_RULE) out.push(finding(rule, path, detail, action)); };
  for (const e of parseLock(path, head)) {
    const prev = byKey.get(`${e.name}@${e.version}`);
    if (prev?.integrity && e.integrity && prev.integrity !== e.integrity && algo(prev.integrity) === algo(e.integrity)) emit('RS-104', `${e.name}@${e.version} integrity changed`);
    const host = hostOf(e.resolved);
    if (host && !knownHosts.has(host) && (!prev || prev.resolved !== e.resolved)) emit('RS-103', `${e.name}@${e.version} from ${host}`, snapshot ? 'warn' : undefined);
    if (!snapshot && e.installScript && !names.has(e.name)) emit('RS-105', `${e.name}@${e.version}`);
  }
  return out;
}

const RUN_KEYS = /^(pre|post)?(dev|build|start|test|serve|preview)$|^(preinstall|install|postinstall|prepare)$/;
/** Local files that a package.json's lifecycle/run scripts execute with node, as repo-relative paths. */
export function startupFiles(manifestPath: string, text: string): string[] {
  const scripts = (parseJson(text).scripts ?? {}) as Record<string, unknown>;
  const dir = posix.dirname(manifestPath); const out: string[] = [];
  for (const [k, v] of Object.entries(scripts)) {
    if (!RUN_KEYS.test(k) || typeof v !== 'string') continue;
    for (const m of v.matchAll(/\b(?:node|tsx|ts-node|nodemon)\s+(?:--?[^\s]+\s+)*([\w./-]+)/g)) {
      const p = posix.normalize(posix.join(dir, m[1]!));
      out.push(p, `${p}.js`, `${p}.cjs`, `${p}.mjs`, `${p}/index.js`);
    }
  }
  return out;
}

export const startupFinding = (path: string, detail: string): Finding => finding('RS-023', path, detail);
