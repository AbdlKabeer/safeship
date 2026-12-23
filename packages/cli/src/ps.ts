/**
 * `guard ps`: a read-only look at what is running and what is set to start by itself.
 * It reports. It never kills a process or changes a file, and it redacts anything that looks like a secret.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export interface Proc { pid: number; ppid: number; tty: string; etime: string; command: string }
export type Level = 'high' | 'review';
export interface Hit { level: Level; kind: 'process' | 'persistence'; subject: string; reasons: string[]; command: string }

const INTERPRETER = /^(node|nodejs|bun|deno|python[\d.]*|ruby|perl|sh|bash|zsh|dash|osascript|powershell|pwsh)$/i;
const INLINE_FLAG: Record<string, RegExp> = {
  node: /^(-e|-p|--eval|--print)$/, nodejs: /^(-e|-p|--eval|--print)$/, bun: /^(-e|--eval)$/,
  python: /^-c$/, ruby: /^-e$/, perl: /^-e$/i, sh: /^-c$/, bash: /^-c$/, zsh: /^-c$/, dash: /^-c$/, osascript: /^-e$/,
};
/** Hidden folders that developer tools normally run from. */
const TOOL_DIRS = /\/node_modules\/|\/\.(bin|venv|next|turbo|expo|nvm|npm|yarn|pnpm|pnpm-store|bun|deno|volta|fnm|asdf|pyenv|rbenv|rustup|cargo|vscode|vscode-server|cursor|windsurf|claude|local|cache|gradle|m2|docker|orbstack|config|codeium|antigravity|sdkman|jenv|nodenv|mise)(\/|$)/;

const HIDDEN_PROGRAM = 'the program itself lives in a temporary or hidden folder';

const DOWNLOAD_AND_RUN = new RegExp(String.raw`\b(cur[l]|wge[t])\b[^;&]*\|\s*(sudo\s+)?(ba|z|da)?s[h]\b`);
const DECODE_AND_RUN = new RegExp(String.raw`base6[4]\s+(-d|--decode|-D)\b[^;&]*\|\s*(ba|z)?s[h]\b`);
const CODE_HINTS: Array<[RegExp, string]> = [
  [new RegExp(['child_', 'process|exec', 'Sync|spawn', 'Sync|\\bsubprocess\\b|os\\.sys', 'tem'].join('')), 'starts other programs'],
  [/https?:\/\/|require\(['"](node:)?(https?|net|dgram)['"]\)|\bsocket\b|urllib|requests\./, 'talks to the network'],
  [/\beval\s*\(|new Function|\bexec\s*\(|fromCharCode|atob\(|base64/, 'builds code at runtime'],
  [/\.ssh\b|\.npmrc|\.aws\b|Login Data|Local Extension Settings|keychain|wallet/i, 'mentions credential or wallet files'],
];

export function redact(s: string): string {
  return s
    .replace(/(authorization:\s*(?:bearer|basic|token)\s+)[^\s'"]+/gi, '$1<redacted>')
    .replace(/((?:token|secret|passw(?:or)?d|pwd|api[_-]?key|access[_-]?key|auth)[\w-]*["']?\s*(?:[=:]|\s)\s*["']?)(?!<redacted>)[^\s'"&;]{6,}/gi, '$1<redacted>')
    .replace(/:\/\/[^/\s:@'"]+:[^/\s@'"]+@/g, '://<redacted>@')
    .replace(/\b(npm_|ghp_|gho_|github_pat_|sk-|sk_live_|sk_test_|xox[abp]-|AKIA)[A-Za-z0-9_-]{8,}/g, '$1<redacted>')
    .replace(/[A-Za-z0-9+/=_-]{48,}/g, '<long-string>');
}
const short = (s: string, n = 160) => { const t = redact(s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}...` : t; };

export function parsePs(text: string): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), tty: m[3]!, etime: m[4]!, command: m[5]! });
  }
  return out;
}

const PRIVATE = /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?|\[?fe80:|\[?f[cd])/i;
/** pid -> remote addresses outside this machine and local network, from `lsof -Fpn`. */
export function parseLsof(text: string): Map<number, string[]> {
  const out = new Map<number, string[]>(); let pid = 0;
  for (const line of text.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n' && line.includes('->')) {
      const remote = line.slice(line.indexOf('->') + 2);
      if (!PRIVATE.test(remote)) out.set(pid, [...(out.get(pid) ?? []), remote]);
    }
  }
  return out;
}

const TEMP = /(^|[\s=])(\/private)?\/(tmp|var\/tmp|dev\/shm)\/\S+/;
const hiddenScript = (arg: string, home: string) => arg.startsWith(`${home}/`) && /\/\.[^/]+/.test(arg.slice(home.length)) && !TOOL_DIRS.test(arg);

/** Judge one command line. Shared by the process list and the startup entries. */
export function judge(command: string, home: string = homedir()): { level: Level | null; reasons: string[] } {
  const args = command.split(/\s+/).filter(Boolean);
  const exe = basename(args[0] ?? '').replace(/^-/, '');
  const family = exe.startsWith('python') || exe === 'Python' ? 'python' : exe;
  const strong: string[] = []; const weak: string[] = [];

  if (DOWNLOAD_AND_RUN.test(command)) strong.push('downloads something and runs it');
  if (DECODE_AND_RUN.test(command)) strong.push('decodes hidden text and runs it');

  if (INTERPRETER.test(exe)) {
    const flag = INLINE_FLAG[family];
    const i = flag ? args.findIndex((a, n) => n > 0 && flag.test(a)) : -1;
    if (i > 0) {
      const code = args.slice(i + 1).join(' ');
      const hints = CODE_HINTS.filter(([re]) => re.test(code)).map(([, why]) => why);
      const unreadable = code.length > 600 || /(\\x[0-9a-f]{2}){8}|[A-Za-z0-9+/=]{120}|_0x[0-9a-f]{4}/i.test(code);
      const shell = /^(sh|bash|zsh|dash)$/.test(family);
      if (!shell && (unreadable || hints.length >= 2)) strong.push(`runs code passed on the command line that ${[unreadable ? 'is very long or unreadable' : '', ...hints].filter(Boolean).join(', ')}`);
      else if (!shell && hints.length) weak.push(`runs inline code that ${hints.join(', ')}`);
    }
    const script = args.slice(1).find((a) => !a.startsWith('-'));
    if (script && i < 0) {
      if (TEMP.test(` ${script}`)) strong.push('runs a script from a temporary folder');
      else if (hiddenScript(script, home)) strong.push('runs a script from a hidden folder in your home');
    }
  }
  if (args[0] && (TEMP.test(` ${args[0]}`) || hiddenScript(args[0], home))) strong.push(HIDDEN_PROGRAM);

  return { level: strong.length ? 'high' : weak.length ? 'review' : null, reasons: [...strong, ...weak] };
}

export function classify(procs: Proc[], net: Map<number, string[]>, opts: { home?: string; self?: number[]; signer?: (path: string) => string | null } = {}): Hit[] {
  const skip = new Set(opts.self ?? []); const hits: Hit[] = [];
  for (const p of procs) {
    if (skip.has(p.pid)) continue;
    const j = judge(p.command, opts.home);
    if (!j.level) continue;
    const remote = net.get(p.pid) ?? [];
    const reasons = [...j.reasons];
    if (remote.length) reasons.push(`connected to ${[...new Set(remote)].slice(0, 3).join(', ')}`);
    if (p.tty === '??' || p.tty === '?') reasons.push('not attached to any terminal');
    let level: Level = j.level === 'review' && remote.length ? 'high' : j.level;
    // A signed app in an odd place is usually a normal tool. Never for interpreters: malware often ships a genuine, signed one.
    const exe = p.command.split(/\s+/)[0] ?? '';
    if (j.reasons.length === 1 && j.reasons[0] === HIDDEN_PROGRAM && !INTERPRETER.test(basename(exe))) {
      const by = opts.signer?.(exe);
      if (by) { level = 'review'; reasons.push(`but it is validly signed by ${by}`); }
    }
    hits.push({ level, kind: 'process', subject: `pid ${p.pid} (parent ${p.ppid}, running ${p.etime})`, reasons, command: short(p.command) });
  }
  return hits;
}

const run = (cmd: string, args: string[]) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 32 * 1024 * 1024 }); return r.error ? '' : r.stdout ?? ''; };
const list = (dir: string) => { try { return readdirSync(dir).map((f) => join(dir, f)); } catch { return []; } };
const read = (f: string) => { try { return statSync(f).size < 256 * 1024 ? readFileSync(f, 'utf8') : ''; } catch { return ''; } };
const NEW_DAYS = 14;

/** macOS only: the developer name on a valid Developer ID signature, else null. */
function signedBy(path: string): string | null {
  if (process.platform !== 'darwin' || spawnSync('codesign', ['--verify', path], { timeout: 20_000 }).status !== 0) return null;
  const info = spawnSync('codesign', ['-dv', '--verbose=2', path], { encoding: 'utf8', timeout: 20_000 }).stderr ?? '';
  return /^Authority=Developer ID Application: (.+)$/m.exec(info)?.[1] ?? null;
}

/** The command a launchd plist, systemd unit or autostart file runs. */
export function startupCommand(file: string, text: string): string {
  if (file.endsWith('.plist')) {
    try {
      const j = JSON.parse(text) as { Program?: string; ProgramArguments?: string[] };
      return (j.ProgramArguments?.length ? j.ProgramArguments : j.Program ? [j.Program] : []).join(' ');
    } catch { return ''; }
  }
  return /^\s*(?:ExecStart|Exec)\s*=\s*-?(.*)$/m.exec(text)?.[1] ?? '';
}

function persistenceEntry(where: string, command: string, extra: string[], home: string): Hit | null {
  const j = judge(command, home);
  if (!j.level && !extra.length) return null;
  return { level: j.level ?? 'review', kind: 'persistence', subject: where, reasons: [...j.reasons, ...extra], command: short(command) };
}

export function persistence(home: string = homedir(), platform: NodeJS.Platform = process.platform): { hits: Hit[]; checked: number } {
  const hits: Hit[] = []; let checked = 0;
  const files = platform === 'darwin'
    ? [join(home, 'Library/LaunchAgents'), '/Library/LaunchAgents', '/Library/LaunchDaemons'].flatMap(list).filter((f) => f.endsWith('.plist'))
    : [join(home, '.config/systemd/user'), join(home, '.config/autostart')].flatMap(list).filter((f) => /\.(service|desktop)$/.test(f));
  for (const f of files) {
    checked++;
    const text = f.endsWith('.plist') ? run('plutil', ['-convert', 'json', '-o', '-', f]) : read(f);
    let recent = false; try { recent = Date.now() - statSync(f).mtimeMs < NEW_DAYS * 86_400_000; } catch { /* unreadable */ }
    const hit = persistenceEntry(f, startupCommand(f, text), recent && f.startsWith(home) ? [`added or changed in the last ${NEW_DAYS} days`] : [], home);
    if (hit) hits.push(hit);
  }
  for (const line of run('crontab', ['-l']).split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || /^[A-Z_]+\s*=/.test(t)) continue;
    checked++;
    const command = t.replace(t.startsWith('@') ? /^@\w+\s+/ : /^(\S+\s+){5}/, '');
    const hit = persistenceEntry('crontab', command, ['runs on a schedule (cron)'], home);
    if (hit) hits.push(hit);
  }
  for (const name of ['.zshrc', '.zprofile', '.zshenv', '.bashrc', '.bash_profile', '.profile']) {
    const f = join(home, name);
    if (!existsSync(f)) continue;
    checked++;
    read(f).split('\n').forEach((line, i) => {
      const t = line.trim();
      if (t.startsWith('#') || /^(alias\s|\w+\s*\(\))/.test(t)) return;
      // only lines that would act on every new shell: judge each command on the line
      const j = judge(t, home);
      if (j.level === 'high') hits.push({ level: 'high', kind: 'persistence', subject: `${f}:${i + 1}`, reasons: [...j.reasons, 'runs every time a shell starts'], command: short(t) });
    });
  }
  return { hits, checked };
}

export function ps(args: string[]): number {
  if (process.platform === 'win32') { console.error('guard ps supports macOS and Linux only.'); return 2; }
  const uid = String(process.getuid?.() ?? '');
  const raw = run('ps', ['-ww', '-U', uid, '-o', 'pid=,ppid=,tty=,etime=,command=']);
  if (!raw) { console.error('guard ps: could not list processes.'); return 2; }
  const procs = parsePs(raw);
  const lsof = run('lsof', ['-a', '-u', uid, '-nP', '-iTCP', '-sTCP:ESTABLISHED', '-Fpn']);
  const found = classify(procs, parseLsof(lsof), { self: [process.pid, process.ppid], signer: signedBy });
  const start = persistence();
  const hits = [...found, ...start.hits].sort((a, b) => (a.level === b.level ? 0 : a.level === 'high' ? -1 : 1));
  const high = hits.filter((h) => h.level === 'high').length;

  if (args.includes('--json')) console.log(JSON.stringify({ processes: procs.length, startupEntries: start.checked, hits }, null, 2));
  else {
    for (const h of hits) console.log(`[${h.level}] ${h.kind}: ${h.subject}\n    why: ${h.reasons.join('; ')}\n    cmd: ${h.command}`);
    console.log(`\nChecked ${procs.length} of your processes and ${start.checked} startup entries: ${high} high, ${hits.length - high} to review.`);
    if (!lsof) console.log('Note: network connections could not be read (lsof missing or nothing connected).');
    console.log(high
      ? 'A match is not proof. Do not paste this anywhere public. If you do not recognise it: go offline, do not just delete the repo, and change your keys and passwords from another device.'
      : 'Nothing here matches known tricks. That does not prove the machine is clean.');
  }
  return high ? 1 : 0;
}
