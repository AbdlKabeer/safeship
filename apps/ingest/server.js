import http from 'node:http';
import { defaultDetectors } from '../../packages/detectors/index.js';

/**
 * Ingest service. Projects come from env: PROJECTS='{"pk_live_abc":"my-app"}'
 * Alerts go to console and, if ALERT_SLACK_WEBHOOK is set, to Slack.
 */
export function createIngest({ projects, onAlert = defaultAlert } = {}) {
  const state = new Map(); // project -> {detectors, blocks:Set, alerts:[]}
  const get = (p) => state.get(p) ?? (state.set(p, { detectors: defaultDetectors(), blocks: new Map(), alerts: [] }), state.get(p));

  async function defaultAlert(project, a) {
    console.log(`[ALERT][${project}][${a.severity}] ${a.type}: ${a.message}`);
    if (process.env.ALERT_SLACK_WEBHOOK)
      fetch(process.env.ALERT_SLACK_WEBHOOK, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `:rotating_light: *${a.type}* (${project})\n${a.message}${a.block ? `\nSuggested block: ${a.block.kind}=${a.block.value}` : ''}` }) }).catch(() => {});
  }

  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const key = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const project = projects[key];
    if (!project) return send(401, { error: 'invalid_key' });
    const s = get(project);
    const url = new URL(req.url, 'http://x');

    if (req.method === 'POST' && url.pathname === '/v1/events') {
      let body = ''; let size = 0;
      for await (const c of req) { size += c.length; if (size > 1e6) return send(413, { error: 'too_large' }); body += c; }
      let events; try { events = JSON.parse(body).events; } catch { return send(400, { error: 'bad_json' }); }
      if (!Array.isArray(events)) return send(400, { error: 'bad_payload' });
      for (const e of events) for (const d of s.detectors) for (const a of d.process(e)) {
        s.alerts.push({ ...a, ts: Date.now() }); await onAlert(project, a);
      }
      return send(202, { accepted: events.length });
    }
    if (req.method === 'GET' && url.pathname === '/v1/blocklist')
      return send(200, { blocks: [...s.blocks.values()] });
    // One-click block (Slack button / dashboard calls this)
    if (req.method === 'POST' && url.pathname === '/v1/blocks') {
      let body = ''; for await (const c of req) body += c;
      const { kind, value } = JSON.parse(body || '{}');
      if (!['ip', 'token'].includes(kind) || !value) return send(400, { error: 'bad_block' });
      s.blocks.set(`${kind}:${value}`, { kind, value }); return send(201, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/v1/alerts') return send(200, { alerts: s.alerts });
    send(404, { error: 'not_found' });
  });
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const projects = JSON.parse(process.env.PROJECTS ?? '{"pk_dev_local":"dev"}');
  createIngest({ projects }).listen(process.env.PORT ?? 4000, () => console.log('ingest listening on', process.env.PORT ?? 4000));
}
