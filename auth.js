'use strict';
const crypto = require('node:crypto');
const TTL = 12 * 60 * 60 * 1000;

function issue(username, station, key) {
  if (!key) throw new Error('Signing session secret is not configured.');
  const payload = Buffer.from(JSON.stringify({ u: username, s: station, exp: Date.now() + TTL })).toString('base64url');
  return payload + '.' + crypto.createHmac('sha256', key).update(payload).digest('base64url');
}

function verifyToken(token, key) {
  if (!key) return null;
  try {
    const [payload, mac, extra] = decodeURIComponent(token).split('.');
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

function cookieValues(req, name) {
  return String(req.headers.cookie || '').split(';').map(part => part.trim())
    .filter(part => part.startsWith(name + '=')).map(part => part.slice(name.length + 1));
}

function readLegacy(req, key) {
  const values = cookieValues(req, 'ws_token');
  return values.length === 1 ? verifyToken(values[0], key) : null;
}

function read(req, key, requestedStation) {
  if (requestedStation != null && requestedStation !== '') {
    const station = String(requestedStation).toUpperCase();
    if (!/^[A-Z0-9_-]+$/.test(station)) return null;
    const values = cookieValues(req, 'ws_station_' + station);
    if (values.length) {
      // A cookie name or URL never authorizes a station: verify the signed payload too.
      const identity = values.length === 1 ? verifyToken(values[0], key) : null;
      return identity && identity.station === station ? identity : null;
    }
    // Existing single-station logins continue working during the rollout.
    const legacy = readLegacy(req, key);
    return legacy && legacy.station === station ? legacy : null;
  }
  // Older clients can omit the selector only when the browser has one station.
  const stations = new Set();
  for (const part of String(req.headers.cookie || '').split(';')) {
    const match = part.trim().match(/^ws_station_([A-Z0-9_-]+)=(.*)$/);
    if (!match) continue;
    const identity = verifyToken(match[2], key);
    if (identity && identity.station === match[1]) stations.add(identity.station);
  }
  const legacy = readLegacy(req, key);
  if (legacy) stations.add(legacy.station);
  return stations.size === 1 ? read(req, key, [...stations][0]) : null;
}

function cookie(token, secure, station) {
  if (station && !/^[A-Z0-9_-]+$/.test(station)) throw new Error('Invalid station cookie.');
  return (station ? 'ws_station_' + station : 'ws_token') + '=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Strict' +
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

module.exports = { issue, read, readLegacy, cookie, sameOrigin };
