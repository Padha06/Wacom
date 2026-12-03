'use strict';
const crypto = require('node:crypto');
const TTL = 12 * 60 * 60 * 1000;

function issue(username, station, key) {
  if (!key) throw new Error('Signing session secret is not configured.');
  const payload = Buffer.from(JSON.stringify({ u: username, s: station, exp: Date.now() + TTL })).toString('base64url');
  return payload + '.' + crypto.createHmac('sha256', key).update(payload).digest('base64url');
}

function read(req, key) {
  if (!key) return null;
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)ws_token=([^;]+)/);
  if (!match) return null;
  try {
    const [payload, mac, extra] = decodeURIComponent(match[1]).split('.');
    if (!payload || !mac || extra) return null;
    const expected = crypto.createHmac('sha256', key).update(payload).digest();
    const supplied = Buffer.from(mac, 'base64url');
    if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!Number.isFinite(data.exp) || data.exp <= Date.now() || typeof data.u !== 'string' || !data.u ||
        typeof data.s !== 'string' || !/^[A-Z0-9_-]+$/.test(data.s)) return null;
    return { username: data.u, station: data.s };
  } catch { return null; }
}

function cookie(token, secure) {
  return 'ws_token=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Strict' +
    (secure ? '; Secure' : '') + '; Max-Age=' + (token ? TTL / 1000 : 0);
}

function sameOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  try {
    const origin = new URL(req.headers.origin);
    const protocol = process.env.VERCEL || req.socket.encrypted ? 'https:' : 'http:';
    return origin.host === req.headers.host && origin.protocol === protocol;
  } catch { return false; }
}

module.exports = { issue, read, cookie, sameOrigin };
