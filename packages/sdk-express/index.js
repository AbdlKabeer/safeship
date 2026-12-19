/**
 * Express/Connect middleware. Fail-open: any internal error never affects the host app.
 *   app.use(guard({ key: 'pk_...', endpoint: 'https://ingest...', identify: (req) => ({ tokenId: req.user?.id }) }))
 */
export function guard({ key, endpoint, identify = () => ({}), flushMs = 2000, maxBatch = 200, enforce = false, blocklistMs = 30000 } = {}) {
  let buf = []; const blocked = { ip: new Set(), token: new Set() };
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${key}` };

  const flush = async () => {
    if (!buf.length) return; const events = buf; buf = [];
    try { await fetch(`${endpoint}/v1/events`, { method: 'POST', headers, body: JSON.stringify({ events }) }); } catch {}
  };
  const refresh = async () => {
    try {
      const { blocks } = await (await fetch(`${endpoint}/v1/blocklist`, { headers })).json();
      blocked.ip = new Set(blocks.filter((b) => b.kind === 'ip').map((b) => b.value));
      blocked.token = new Set(blocks.filter((b) => b.kind === 'token').map((b) => b.value));
    } catch {}
  };
  const t1 = setInterval(flush, flushMs); t1.unref?.();
  if (enforce) { const t2 = setInterval(refresh, blocklistMs); t2.unref?.(); refresh(); }

  const mw = (req, res, next) => {
    try {
      const ip = req.ip ?? req.socket?.remoteAddress;
      if (enforce) {
        const id = identify(req);
        if (blocked.ip.has(ip) || (id.tokenId && blocked.token.has(id.tokenId))) { res.statusCode = 403; return res.end('blocked'); }
      }
      res.on('finish', () => {
        try {
          const id = identify(req);
          buf.push({ ts: Date.now(), method: req.method, route: req.route?.path ? (req.baseUrl ?? '') + req.route.path : req.path ?? req.url,
            status: res.statusCode, ip, ...id, ua: req.headers['user-agent'] });
          if (buf.length >= maxBatch) flush();
        } catch {}
      });
    } catch {}
    next();
  };
  mw.flush = flush; mw.refresh = refresh; mw.stop = () => clearInterval(t1);
  return mw;
}
