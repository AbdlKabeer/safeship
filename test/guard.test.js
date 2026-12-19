import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyWebhook, MemoryReplayStore } from '../packages/webhook-guard/index.js';
import { BolaDetector, AuthAbuseDetector } from '../packages/detectors/index.js';
import { createIngest } from '../apps/ingest/server.js';
import { guard } from '../packages/sdk-express/index.js';

test('paystack: valid, tampered, replay', () => {
  const body = '{"event":"charge.success"}', secret = 'sk_test';
  const sig = createHmac('sha512', secret).update(body).digest('hex');
  const store = new MemoryReplayStore();
  const args = { provider: 'paystack', rawBody: body, headers: { 'x-paystack-signature': sig }, secret, eventId: 'e1', store };
  assert.equal(verifyWebhook(args).ok, true);
  assert.equal(verifyWebhook(args).reason, 'replay');
  assert.equal(verifyWebhook({ ...args, rawBody: body + ' ', eventId: 'e2' }).reason, 'bad_signature');
});

test('stripe: stale timestamp rejected', () => {
  const body = '{}', secret = 'whsec', t = Math.floor(Date.now() / 1000) - 3600;
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  const r = verifyWebhook({ provider: 'stripe', rawBody: body, headers: { 'stripe-signature': `t=${t},v1=${v1}` }, secret });
  assert.equal(r.ok, false);
});

test('BOLA: sequential ID enumeration flagged, normal use not', () => {
  const d = new BolaDetector(); let alerts = [];
  for (let i = 1; i <= 60; i++) alerts.push(...d.process({ ts: i * 1000, tokenId: 'u1', route: '/orders/:id', objectId: i, status: i % 2 ? 403 : 200 }));
  assert.equal(alerts.length, 1); assert.equal(alerts[0].block.value, 'u1');
  const d2 = new BolaDetector(); let a2 = [];
  for (let i = 0; i < 100; i++) a2.push(...d2.process({ ts: i * 1000, tokenId: 'u2', route: '/orders/:id', objectId: 7, status: 200 }));
  assert.equal(a2.length, 0);
});

test('credential stuffing: one IP, many usernames', () => {
  const d = new AuthAbuseDetector(); let alerts = [];
  for (let i = 0; i < 12; i++) alerts.push(...d.process({ ts: i, method: 'POST', route: '/login', status: 401, ip: '1.2.3.4', username: `u${i}` }));
  assert.ok(alerts.some((a) => a.type === 'credential_stuffing'));
});

test('end to end: SDK -> ingest -> alert -> block', async () => {
  const alerts = [];
  const srv = createIngest({ projects: { pk_t: 'app' }, onAlert: (_, a) => alerts.push(a) });
  await new Promise((r) => srv.listen(0, r));
  const endpoint = `http://127.0.0.1:${srv.address().port}`;
  const mw = guard({ key: 'pk_t', endpoint, enforce: true, flushMs: 60000 });
  const fakeRes = () => { const h = {}; return { statusCode: 401, on: (_, f) => (h.f = f), end() {}, fire: () => h.f() }; };
  for (let i = 0; i < 25; i++) {
    const res = fakeRes();
    mw({ method: 'POST', path: '/login', ip: '9.9.9.9', headers: {}, user: null }, res, () => {});
    res.fire();
  }
  await mw.flush();
  assert.ok(alerts.some((a) => a.type === 'brute_force'));
  await fetch(`${endpoint}/v1/blocks`, { method: 'POST', headers: { authorization: 'Bearer pk_t' }, body: JSON.stringify({ kind: 'ip', value: '9.9.9.9' }) });
  await mw.refresh();
  let status; const res = { on() {}, end() {}, set statusCode(v) { status = v; }, get statusCode() { return status; } };
  mw({ method: 'GET', path: '/x', ip: '9.9.9.9', headers: {} }, res, () => assert.fail('should be blocked'));
  assert.equal(status, 403);
  mw.stop(); srv.close();
});
