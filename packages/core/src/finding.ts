/**
 * The shared contract between every guard (repo, supply-chain, runtime).
 * Keep this small and stable: dashboards, alerts and policy all consume it.
 */
export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';
export type Confidence = 'low' | 'medium' | 'high';
export type Action = 'allow' | 'warn' | 'quarantine' | 'block';
export type GuardKind = 'repo' | 'supply-chain' | 'runtime';

export interface Subject {
  /** Repository identifier (path or remote URL). Never includes credentials. */
  repo?: string;
  /** File path inside the repo, or an API route for runtime findings. */
  path?: string;
  /** Commit the finding applies to. */
  commit?: string;
  /** Extra key/value pairs (ip, tokenId, package name...). Must not hold secrets. */
  extra?: Record<string, string>;
}

export interface Evidence {
  /** Short snippet, truncated and redacted by the producer. Never a whole file. */
  snippet?: string;
  line?: number;
  detail?: string;
}

export interface Finding {
  /** Unique per finding instance. */
  id: string;
  guard: GuardKind;
  /** Rule that fired, e.g. "RS-001". */
  rule: string;
  title: string;
  /** Plain-English reason shown to the developer. */
  why: string;
  severity: Severity;
  confidence: Confidence;
  subject: Subject;
  evidence: Evidence;
  /** What the policy engine decided (or the rule's default). */
  action: Action;
  /** ISO 8601. */
  ts: string;
}

export const SEVERITY_ORDER: readonly Severity[] = ['info', 'low', 'medium', 'high', 'critical'];

export function compareSeverity(a: Severity, b: Severity): number {
  return SEVERITY_ORDER.indexOf(a) - SEVERITY_ORDER.indexOf(b);
}

/** Cut evidence down so a finding never leaks a whole file or a long secret. */
export function truncate(s: string, max = 160): string {
  return s.length <= max ? s : `${s.slice(0, max)}… [+${s.length - max} chars]`;
}
