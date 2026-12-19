import { createHmac, timingSafeEqual } from 'node:crypto';

const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
const hmac = (algo, secret, data) => createHmac(algo, secret).update(data).digest('hex');
const header = (h, name) => h[name] ?? h[name.toLowerCase()];

/** In-memory replay store. Swap for Redis in production (same interface). */
export class MemoryReplayStore {
  constructor() { this.seen = new Map(); }
  /** returns true if id is new */
  add(id, ttlMs) {
    const now = Date.now();
    for (const [k, exp] of this.seen) if (exp < now) this.seen.delete(k);
    if (this.seen.has(id)) return false;
    this.seen.set(id, now + ttlMs);
    return true;
  }
}

export const providers = {
  paystack: ({ rawBody, headers, secret }) =>
    safeEq(hmac('sha512', secret, rawBody), header(headers, 'x-paystack-signature') ?? ''),
  flutterwave: ({ headers, secret }) =>
    safeEq(header(headers, 'verif-hash') ?? '', secret),
  stripe: ({ rawBody, headers, secret, toleranceSec = 300, now = Date.now() }) => {
    const parts = Object.fromEntries(
      (header(headers, 'stripe-signature') ?? '').split(',').map((p) => p.split('=')));
    if (!parts.t || !parts.v1) return false;
    if (Math.abs(now / 1000 - Number(parts.t)) > toleranceSec) return false;
    return safeEq(hmac('sha256', secret, `${parts.t}.${rawBody}`), parts.v1);
  },
  generic: ({ rawBody, headers, secret, headerName = 'x-signature' }) =>
    safeEq(hmac('sha256', secret, rawBody), header(headers, headerName) ?? ''),
};

/**
 * Verify a webhook. rawBody MUST be the exact bytes received (string/Buffer), not re-serialised JSON.
 * @returns {{ok:boolean, reason?:string}}
 */
export function verifyWebhook({ provider, rawBody, headers, secret, eventId, store, replayTtlMs = 24 * 3600e3, ...opts }) {
  const fn = providers[provider];
  if (!fn) return { ok: false, reason: 'unknown_provider' };
  if (!secret) return { ok: false, reason: 'missing_secret' };
  if (!fn({ rawBody, headers, secret, ...opts })) return { ok: false, reason: 'bad_signature' };
  if (eventId && store && !store.add(`${provider}:${eventId}`, replayTtlMs)) return { ok: false, reason: 'replay' };
  return { ok: true };
}
