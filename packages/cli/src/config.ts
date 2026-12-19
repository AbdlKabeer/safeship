import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { guardHome } from '@safeship/repo-scan';

/**
 * warn       print findings, never roll anything back
 * quarantine (default) roll back a bad pull/switch; make a bad fresh clone inert by MOVING its files aside (nothing deleted)
 * block      like quarantine, but a bad fresh clone's files are deleted from disk (history stays in .git)
 */
export type Mode = 'warn' | 'quarantine' | 'block';
export const MODES: readonly Mode[] = ['warn', 'quarantine', 'block'];
export const isMode = (v: unknown): v is Mode => MODES.includes(v as Mode);

const configFile = () => join(guardHome(), 'config.json');

export function currentMode(): Mode {
  if (isMode(process.env.GUARD_MODE)) return process.env.GUARD_MODE;
  try { const m = (JSON.parse(readFileSync(configFile(), 'utf8')) as { mode?: unknown }).mode; if (isMode(m)) return m; } catch { /* no config */ }
  return 'quarantine';
}

export function setMode(mode: Mode): void {
  mkdirSync(guardHome(), { recursive: true });
  const cur = existsSync(configFile()) ? (JSON.parse(readFileSync(configFile(), 'utf8')) as object) : {};
  writeFileSync(configFile(), JSON.stringify({ ...cur, mode }, null, 2) + '\n');
}
