/** Sliding-window helpers + detectors. Pure in-memory; swap maps for Redis for multi-node. */
class Windows {
  constructor(ms) { this.ms = ms; this.m = new Map(); }
  push(key, val, t) {
    const arr = this.m.get(key) ?? [];
    arr.push([t, val]);
    const cut = t - this.ms;
    while (arr.length && arr[0][0] < cut) arr.shift();
    this.m.set(key, arr);
    return arr;
  }
}

/**
 * Event: {ts, method, route, path, status, ip, tokenId, objectId, username, ua}
 * Each detector returns an array of alerts: {type, severity, key, message, block?:{kind,value}, evidence}
 */
export class BolaDetector {
  constructor({ windowMs = 5 * 60e3, distinctThreshold = 50, denyRatio = 0.3 } = {}) {
    this.w = new Windows(windowMs); this.distinctThreshold = distinctThreshold; this.denyRatio = denyRatio; this.fired = new Set();
  }
  process(e) {
    if (!e.tokenId || e.objectId == null) return [];
    const key = `${e.tokenId}|${e.route}`;
    const arr = this.w.push(key, { id: String(e.objectId), status: e.status }, e.ts);
    const ids = new Set(arr.map(([, v]) => v.id));
    const denied = arr.filter(([, v]) => v.status === 403 || v.status === 404).length / arr.length;
    const nums = [...ids].map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    let seq = 0; for (let i = 1; i < nums.length; i++) if (nums[i] - nums[i - 1] <= 2) seq++;
    const sequential = nums.length > 1 && seq / (nums.length - 1) > 0.8;
    if (ids.size >= this.distinctThreshold && (denied >= this.denyRatio || sequential) && !this.fired.has(key)) {
      this.fired.add(key);
      return [{
        type: 'bola', severity: 'high', key,
        message: `Token ${e.tokenId} touched ${ids.size} distinct objects on ${e.route}` + (sequential ? ' (sequential IDs)' : '') + ` — ${(denied * 100) | 0}% denied`,
        block: { kind: 'token', value: e.tokenId },
        evidence: { distinct: ids.size, deniedRatio: denied, sequential, ip: e.ip },
      }];
    }
    return [];
  }
}

const AUTH_ROUTE = /(login|signin|auth|password|reset|otp|verify)/i;
export class AuthAbuseDetector {
  constructor({ windowMs = 10 * 60e3, ipFailLimit = 20, userDistinctIps = 10, ipDistinctUsers = 10, otpSendLimit = 5 } = {}) {
    this.ipFails = new Windows(windowMs); this.userIps = new Windows(windowMs);
    this.ipUsers = new Windows(windowMs); this.otp = new Windows(windowMs);
    Object.assign(this, { ipFailLimit, userDistinctIps, ipDistinctUsers, otpSendLimit }); this.fired = new Set();
  }
  _once(k) { if (this.fired.has(k)) return false; this.fired.add(k); return true; }
  process(e) {
    if (!AUTH_ROUTE.test(e.route ?? '')) return [];
    const out = [];
    const fail = e.status === 401 || e.status === 403 || e.status === 400;
    if (e.phone && /otp/i.test(e.route) && e.method === 'POST') {
      const n = this.otp.push(e.phone, 1, e.ts).length;
      if (n >= this.otpSendLimit && this._once(`otp|${e.phone}`))
        out.push({ type: 'otp_abuse', severity: 'high', key: e.phone, message: `${n} OTP requests for one phone in window (SMS pumping / bombing)`, evidence: { n, ip: e.ip } });
    }
    if (!fail) return out;
    if (e.ip) {
      const n = this.ipFails.push(e.ip, 1, e.ts).length;
      if (n >= this.ipFailLimit && this._once(`ip|${e.ip}`))
        out.push({ type: 'brute_force', severity: 'high', key: e.ip, message: `${n} failed auth attempts from ${e.ip}`, block: { kind: 'ip', value: e.ip }, evidence: { n } });
      if (e.username) {
        const u = new Set(this.ipUsers.push(e.ip, e.username, e.ts).map(([, v]) => v)).size;
        if (u >= this.ipDistinctUsers && this._once(`spray|${e.ip}`))
          out.push({ type: 'credential_stuffing', severity: 'high', key: e.ip, message: `${e.ip} tried ${u} different accounts (password spraying / stuffing)`, block: { kind: 'ip', value: e.ip }, evidence: { distinctUsers: u } });
      }
    }
    if (e.username && e.ip) {
      const ips = new Set(this.userIps.push(e.username, e.ip, e.ts).map(([, v]) => v)).size;
      if (ips >= this.userDistinctIps && this._once(`dist|${e.username}`))
        out.push({ type: 'distributed_brute_force', severity: 'medium', key: e.username, message: `Account ${e.username} attacked from ${ips} IPs (distributed)`, evidence: { distinctIps: ips } });
    }
    return out;
  }
}

export class ScrapingDetector {
  constructor({ windowMs = 5 * 60e3, reqLimit = 600 } = {}) { this.w = new Windows(windowMs); this.reqLimit = reqLimit; this.fired = new Set(); }
  process(e) {
    if (e.method !== 'GET') return [];
    const key = e.tokenId ?? e.ip; if (!key) return [];
    const n = this.w.push(key, 1, e.ts).length;
    if (n >= this.reqLimit && !this.fired.has(key)) {
      this.fired.add(key);
      return [{ type: 'scraping', severity: 'medium', key, message: `${key} made ${n} GET requests in window`, block: e.tokenId ? { kind: 'token', value: e.tokenId } : { kind: 'ip', value: e.ip }, evidence: { n } }];
    }
    return [];
  }
}

export const defaultDetectors = () => [new BolaDetector(), new AuthAbuseDetector(), new ScrapingDetector()];
