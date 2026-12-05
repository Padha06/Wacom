const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Load .env locally if present (Vercel/Railway inject env vars directly, so this is a no-op in prod)
try { require('dotenv').config(); } catch (e) {}

const ROOT = path.join(__dirname, 'public');

// ---- Configuration from environment (Vercel/Railway) with config.json fallback (local) ----
let fileConfig = {};
try { fileConfig = require('./config.json'); } catch (e) {}

function stripQuotes(v) {
  let s = String(v).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}

function envOrFile(envName, fileKey, def) {
  const envRaw = process.env[envName];
  if (envRaw != null && String(envRaw).trim() !== '') return stripQuotes(envRaw);
  const fileVal = fileConfig[fileKey];
  if (fileVal != null && String(fileVal).trim() !== '') return stripQuotes(fileVal);
  return def;
}

const config = {
  port: parseInt(envOrFile('PORT', 'port', '3000'), 10) || 3000,
  tenantId: envOrFile('TENANT_ID', 'tenantId', ''),
  environment: envOrFile('ENVIRONMENT', 'environment', ''),
  company: envOrFile('COMPANY', 'company', ''),
  companyGuid: envOrFile('COMPANY_GUID', 'companyGuid', ''),
  clientId: envOrFile('CLIENT_ID', 'clientId', ''),
  clientSecret: envOrFile('CLIENT_SECRET', 'clientSecret', '')
};

const bc = require('./bc.js')(config);
const { buildSignedPdf } = require('./pdf.js');

// Cookie sessions are signed server-side and never exposed to browser JavaScript.
const auth = require('./auth.js');
const AUTH_SECRET = process.env.AUTH_SECRET || config.clientSecret;
const isSecure = req => !!(process.env.VERCEL || req.socket.encrypted);
const activeUsers = new Map();
async function verifyUser(identity) {
  const key = identity.username + '\0' + identity.station;
  const hit = activeUsers.get(key);
  if (hit && Date.now() - hit.at < 15000) return true;
  const user = await bc.validateSignpadUser(identity.username, identity.station);
  if (!user || !user.matched || user.active !== true || String(user.stationCode).toUpperCase() !== identity.station) return false;
  if (activeUsers.size > 1000) activeUsers.clear();
  activeUsers.set(key, { at: Date.now() });
  return true;
}

// ---- Signing sessions keyed by station ----
const sessions = new Map();

function mapTransaction(rec) {
  return {
    transactionType: rec.transactionType,
    documentNo: rec.documentNo,
    documentType: rec.documentType,
    accountNo: rec.accountNo,
    accountType: rec.accountType,
    balAccountNo: rec.balAccountNo,
    currencyCode: rec.currencyCode,
    postingDate: rec.postingDate,
    amount: rec.amount,
    amountLCY: rec.amountLCY,
    currencyFactor: rec.currencyFactor,
    vendorName: rec.vendorName,
    customerName: rec.customerName,
    primaryContactCode: rec.primaryContactCode,
    vendorReport: rec.vendorReport || null,
    documentAttached: rec.documentAttached,
    lines: (rec.treasuryTransactionLines || []).map(function (l) {
      return {
        lineNo: l.lineNo,
        postingDate: l.postingDate,
        accountNo: l.accountNo,
        description: l.description,
        accountType: l.accountType,
        balAccountNo: l.balAccountNo,
        currencyCode: l.currencyCode,
        treasuryTransactionType: l.treasuryTransactionType,
        expectedUSD: l.expectedUSD,
        actualUSD: l.actualUSD,
        fxDifference: l.fxDifference
      };
    })
  };
}

function sessionPublic(sesh) {
  return {
    id: sesh.id,
    status: sesh.status,
    record: sesh.record,
    strokes: sesh.strokes.length,
    savedAt: sesh.savedAt,
    error: sesh.error
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

function serveStatic(req, res, urlPath) {
  let p = urlPath;
  if (p === '/' || p === '') p = '/login.html';
  if (p === '/login' || p === '/login/') p = '/login.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT + path.sep)) {
    res.writeHead(403); res.end(); return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found'); return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': ['/sign.html', '/monitor.html'].includes(urlPath) ? 'no-store' : 'no-cache'
    });
    res.end(data);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 5e6) { reject(new Error('body too large')); req.destroy(); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const lastDispatchCheck = new Map();
const txCache = new Map();
const signedDispatches = new Map();

async function checkDispatchQueue(station, force) {
  const now = Date.now();
  const last = lastDispatchCheck.get(station) || 0;
  if (!force && now - last < 700) return undefined;
  lastDispatchCheck.set(station, now);
  return await bc.getOpenDispatch(station);
}

async function cachedTransaction(tt, dn) {
  const key = tt + '\u0000' + dn;
  const hit = txCache.get(key);
  if (hit && Date.now() - hit.at < 120000) return hit.record;
  const rec = await bc.getTreasuryTransaction(tt, dn);
  txCache.set(key, { at: Date.now(), record: rec });
  return rec;
}

function requestIdentity(station, tt, dn, assignedOn, requestId) {
  return crypto.createHash('sha256').update(JSON.stringify([station, tt, dn, requestId || assignedOn || ''])).digest('hex').slice(0, 32);
}

function makeSession(station, tt, dn, record, assignedOn, requestId) {
  const sesh = {
    // Stable across serverless instances, bound to this persisted dispatch generation.
    id: requestIdentity(station, tt, dn, assignedOn, requestId),
    requestId: requestId || null,
    station,
    transactionType: tt,
    documentNo: dn,
    status: 'waiting',
    record: mapTransaction(record),
    strokes: [],
    currentStroke: null,
    subscribers: new Set(),
    savedAt: null,
    error: null
  };
  sessions.set(station, sesh);
  return sesh;
}

async function ensureActiveSession(station) {
  const cur = sessions.get(station);
  if (cur?.status === 'blocked' && Date.now() - cur.blockedAt < 5000) return cur;
  // When idle (no session yet), query immediately so a newly dispatched document
  // appears on the very next poll (~1s). When a session is active, throttle.
  const dispatch = await checkDispatchQueue(station, !cur || cur.status === 'signed');
  if (dispatch === undefined) return cur || null;
  if (!dispatch) {
    if (cur && ['saving', 'skipping'].includes(cur.status)) return cur;
    if (cur) sendEvent(cur, 'cancelled', {});
    sessions.delete(station);
    return null;
  }

  // Prevent re-appearance: a submitted document will never re-appear unless
  // re-dispatched via "Take Vendor Signature" with a newer timestamp in BC.
  const dispatchId = requestIdentity(station, dispatch.transactionType, dispatch.documentNo, dispatch.assignedOn, dispatch.requestId);
  if (signedDispatches.has(dispatchId)) {
    return cur && cur.id === dispatchId ? cur : null;
  }

  // Same dispatch as the current session -> keep it (do not reset the canvas).
  if (cur && cur.status !== 'signed' && cur.status !== 'blocked' &&
      cur.transactionType === dispatch.transactionType &&
      cur.documentNo === dispatch.documentNo && cur.id === dispatchId) {
    return cur;
  }
  // A confirmed recapture invalidates the previous request, including its drawing.
  if (cur && cur.id !== dispatchId) sendEvent(cur, 'cancelled', {});
  txCache.delete(dispatch.transactionType + '\u0000' + dispatch.documentNo);
  try {
    const record = await cachedTransaction(dispatch.transactionType, dispatch.documentNo);
    if (Number(record.vendorReportVersion) >= 1) {
      try {
        record.vendorReport = await bc.getVendorReport(dispatch.transactionType, dispatch.documentNo, dispatch.requestId);
      } catch (error) {
        const blocked = makeSession(station, dispatch.transactionType, dispatch.documentNo, record, dispatch.assignedOn, dispatch.requestId);
        blocked.id += '-blocked';
        blocked.status = 'blocked';
        blocked.blockedAt = Date.now();
        blocked.error = 'Unable to load applied vendor entries: ' + String(error.message || error);
        return blocked;
      }
    }
    return makeSession(station, dispatch.transactionType, dispatch.documentNo, record, dispatch.assignedOn, dispatch.requestId);
  } catch (err) {
    console.error('[server] cachedTransaction failed for', dispatch, err.message);
    throw new Error('Unable to load the signing document: ' + String(err.message || err));
  }
}

function sendEvent(sesh, name, data) {
  for (const push of sesh.subscribers) {
    try { push(name, data); } catch (e) {}
  }
}

const handler = async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (p.startsWith('/api/') || /^\/(s|m)\//.test(p)) res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !auth.sameOrigin(req)) {
    return sendJson(res, 403, { error: 'This request must come from the signing portal.' });
  }

  try {
    // Authentication: accepts JSON ({username,password,redirect?}) or a browser
    // form POST (application/x-www-form-urlencoded, same fields). On success sets
    // the session cookie and returns JSON (for fetch) or a 302 redirect (for a
    // native form submission) to the user's station kiosk page.
    if (p === '/api/login' && req.method === 'POST') {
      const raw = (await readBody(req)) || '';
      let u = '', pw = '', dest = '', stationCode = '';
      const ctype = String(req.headers['content-type'] || '');
      if (ctype.indexOf('application/json') >= 0) {
        const body = JSON.parse(raw || '{}');
        u = String(body.username || '').trim();
        pw = String(body.password || '');
        dest = String(body.redirect || '');
        stationCode = String(body.stationCode || '').trim();
      } else {
        const params = new URLSearchParams(raw);
        u = String(params.get('username') || '').trim();
        pw = String(params.get('password') || '');
        dest = String(params.get('redirect') || '');
        stationCode = String(params.get('stationCode') || '').trim();
      }
      const wantJson = ctype.indexOf('application/json') >= 0;
      if (!u || !stationCode) {
        const errMsg = 'Enter your Business Central user ID and assigned station code.';
        if (wantJson) return sendJson(res, 400, { error: errMsg });
        return redirectTo(res, '/login?error=1&error_msg=' + encodeURIComponent(errMsg));
      }

      // Query Business Central Signpad User Setup API
      const bcCheck = await bc.validateSignpadUser(u, stationCode);
      if (bcCheck && bcCheck.apiError) return sendJson(res, 503, { error: 'Business Central could not verify your station. Contact your administrator.' });
      
      // Strictly reject any user or station not registered in Business Central
      if (!bcCheck || !bcCheck.matched) {
        const invalidId = [u, stationCode].filter(Boolean).join(' / ');
        const errMsg = 'Access denied: "' + invalidId + '" is not registered in Business Central Signpad User Setup.';
        if (wantJson) return sendJson(res, 403, { error: errMsg });
        return redirectTo(res, '/login?error=1&error_msg=' + encodeURIComponent(errMsg));
      }

      // Check if user is set to INACTIVE in Business Central
      if (bcCheck.active === false) {
        const errMsg = 'Access denied: User signature setup is set to INACTIVE in Business Central.';
        if (wantJson) return sendJson(res, 403, { error: errMsg });
        return redirectTo(res, '/login?error=1&error_msg=' + encodeURIComponent(errMsg));
      }

      const targetStation = (bcCheck.stationCode || stationCode || bcCheck.userId).toUpperCase();
      const loggedUser = bcCheck.userId || bcCheck.wacomUserName || u;

      const token = auth.issue(loggedUser, targetStation, AUTH_SECRET);
      res.setHeader('Set-Cookie', auth.cookie(token, isSecure(req), targetStation));
      res.setHeader('Cache-Control', 'no-store');
      
      if (wantJson) {
        return sendJson(res, 200, { ok: true, station: targetStation, username: loggedUser });
      }
      return redirectTo(res, '/s/' + encodeURIComponent(targetStation));
    }

    if (p === '/api/logout' && req.method === 'POST') {
      const identity = auth.read(req, AUTH_SECRET, url.searchParams.get('station') || req.headers['x-station']);
      if (!identity) return sendJson(res, 401, { error: 'Select the station you want to sign out of.' });
      const cookies = [auth.cookie('', isSecure(req), identity.station)];
      const legacy = auth.readLegacy(req, AUTH_SECRET);
      if (legacy && legacy.station === identity.station) cookies.push(auth.cookie('', isSecure(req)));
      res.setHeader('Set-Cookie', cookies);
      activeUsers.delete(identity.username + '\0' + identity.station);
      return sendJson(res, 200, { ok: true });
    }

    // Station-scoped pages serve the kiosk (sign.html) or monitor (monitor.html) directly
    const pageMatch = p.match(/^\/(s|m)\/([A-Za-z0-9_-]+)\/?$/);
    if (pageMatch) {
      const identity = auth.read(req, AUTH_SECRET, pageMatch[2]);
      if (!identity || !(await verifyUser(identity))) return redirectTo(res, '/');
      if (pageMatch[2].toUpperCase() !== identity.station) return redirectTo(res, '/s/' + identity.station);
      const page = pageMatch[1] === 's' ? '/sign.html' : '/monitor.html';
      return serveStatic(req, res, page);
    }

    if (p.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');

      if (p === '/api/ping' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true });
      }

      // All business-data routes require the cookie session. Station parameters cannot grant access.
      if (p === '/api/debug') return sendJson(res, 404, { error: 'Not found' });
      const identity = auth.read(req, AUTH_SECRET, url.searchParams.get('station') || req.headers['x-station']);
      if (!identity || !(await verifyUser(identity))) return sendJson(res, 401, { error: 'Your session has ended. Please sign in again.' });
      const station = identity.station;
      for (const requested of [url.searchParams.get('station'), req.headers['x-station']]) {
        if (requested && String(requested).toUpperCase() !== station) return sendJson(res, 403, { error: 'This station is not assigned to your session.' });
      }
      if (p === '/api/status' && req.method === 'GET') return sendJson(res, 200, { ok: true, station, username: identity.username });

      if (p === '/api/session' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        if (body.transactionType || body.documentNo) return sendJson(res, 400, { error: 'Documents must be sent from Business Central.' });
        const s = await ensureActiveSession(station);
        if (s) return sendJson(res, 200, sessionPublic(s));
        return sendJson(res, 404, { error: 'No pending document for this station. Dispatch one from Business Central using "Take Vendor Signature".' });
      }

      if (p === '/api/session/current' && req.method === 'GET') {
        await ensureActiveSession(station);
        const sesh = sessions.get(station);
        if (!sesh) return sendJson(res, 404, { error: 'no active session' });
        return sendJson(res, 200, sessionPublic(sesh));
      }

      const sesh = sessions.get(station) || await ensureActiveSession(station);
      if (!sesh) return sendJson(res, 404, { error: 'no active session' });

      if (p === '/api/session/stroke' && req.method === 'POST') {
        if (['saving', 'skipping', 'signed', 'blocked'].includes(sesh.status)) return sendJson(res, 409, { error: 'This request is not ready for signature input.' });
        const body = JSON.parse((await readBody(req)) || '{}');
        if (!Array.isArray(body.points) || body.points.length === 0) return sendJson(res, 400, { error: 'points required' });
        if (sesh.status !== 'signed') sesh.status = 'signing';
        sesh.strokes.push(body.points);
        sendEvent(sesh, 'stroke', { index: sesh.strokes.length - 1, points: body.points });
        return sendJson(res, 200, { ok: true });
      }

      if (p === '/api/session/events' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        res.write('retry: 1000\n');
        const push = (name, data) => {
          res.write('event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n');
        };
        push('snapshot', { status: sesh.status, strokes: sesh.strokes, savedAt: sesh.savedAt, error: sesh.error });
        sesh.subscribers.add(push);
        req.on('close', () => sesh.subscribers.delete(push));
        return;
      }

      if (p === '/api/session/save' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        if (body.sessionId !== sesh.id) return sendJson(res, 409, { error: 'The station request changed. Refresh before submitting.' });
        if (sesh.status === 'blocked') return sendJson(res, 409, { error: sesh.error });
        if (['saving', 'skipping'].includes(sesh.status)) return sendJson(res, 409, { error: 'This request is already being processed.' });
        if (sesh.status === 'signed') return sendJson(res, 200, { ok: true, pdfUploaded: true, fileName: sesh.pdfFileName, savedAt: sesh.savedAt });
        if (!body.base64) return sendJson(res, 400, { error: 'base64 required' });
        sesh.status = 'saving';
        sendEvent(sesh, 'status', { status: 'saving' });
        try {
          const pending = await bc.getOpenDispatch(station);
          if (!pending || requestIdentity(station, pending.transactionType, pending.documentNo, pending.assignedOn, pending.requestId) !== sesh.id) {
            if (sessions.get(station)?.id === sesh.id) sessions.delete(station);
            return sendJson(res, 409, { error: 'This request is no longer pending. Refresh to load the next document.' });
          }
          await bc.saveSignature(sesh.transactionType, sesh.documentNo, body.base64, sesh.requestId);
          // Keep the exact generated PDF for retry if the upload response is lost.
          const imageHash = crypto.createHash('sha256').update(body.base64).digest('hex');
          if (sesh.imageHash && sesh.imageHash !== imageHash) throw new Error('Retry with the original signature. A different signature has already been received.');
          sesh.imageHash = imageHash;
          if (!sesh.pdfBase64) sesh.pdfBase64 = await buildSignedPdf(sesh.record, body.base64);
          if (!sesh.pdfFileName) sesh.pdfFileName = makeFileName();
          await bc.uploadDocument(sesh.transactionType, sesh.documentNo, sesh.pdfFileName, sesh.pdfBase64, sesh.requestId);
          const pdfResult = { fileName: sesh.pdfFileName, pdfUploaded: true, pdfError: null };
          sesh.status = 'signed';
          sesh.error = null;
          sesh.savedAt = new Date().toISOString();
          signedDispatches.set(sesh.id, Date.now());
          sendEvent(sesh, 'pdfSaved', { fileName: pdfResult.fileName });
          // UploadDocumentByKey already marks the AL dispatch Signed atomically.
          sendEvent(sesh, 'saved', { savedAt: sesh.savedAt });

          // Reset station session after kiosk displays confirmation
          setTimeout(() => {
            const s = sessions.get(station);
            if (s && s.id === sesh.id) {
              sessions.delete(station);
            }
          }, 3500);

          return sendJson(res, 200, {
            ok: true, savedAt: sesh.savedAt,
            fileName: pdfResult.fileName, pdfUploaded: pdfResult.pdfUploaded, pdfError: pdfResult.pdfError
          });
        } catch (err) {
          sesh.status = 'signing';
          sesh.error = /A different signature has already been received for this dispatch/i.test(String(err.message || err))
            ? 'Business Central already holds a signature for this request. Use Skip document to release the station. Any saved signature and PDF will be kept.'
            : String(err.message || err);
          sendEvent(sesh, 'error', { message: sesh.error });
          return sendJson(res, 500, { error: sesh.error });
        }
      }

      if (p === '/api/session/skip' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        if (body.sessionId !== sesh.id) return sendJson(res, 409, { error: 'The station request changed. Refresh before skipping.' });
        if (['saving', 'skipping'].includes(sesh.status)) return sendJson(res, 409, { error: 'This request is already being processed.' });
        const previousStatus = sesh.status;
        sesh.status = 'skipping';
        try {
          await bc.skipDispatch(sesh.transactionType, sesh.documentNo, station, identity.username, sesh.requestId);
          sendEvent(sesh, 'cancelled', {});
          if (sessions.get(station)?.id === sesh.id) sessions.delete(station);
          lastDispatchCheck.delete(station);
          txCache.delete(sesh.transactionType + '\u0000' + sesh.documentNo);
          return sendJson(res, 200, { ok: true });
        } catch (err) {
          sesh.status = previousStatus;
          const message = String(err.message || err);
          return sendJson(res, 502, { error: /404|Resource not found/.test(message)
            ? 'Publish DigitalSignature 1.0.0.2 in Business Central to enable skipping requests.' : message });
        }
      }

      return sendJson(res, 404, { error: 'unknown api path' });
    }

    if (['/sign.html', '/monitor.html'].includes(p.toLowerCase())) return redirectTo(res, '/');
    serveStatic(req, res, p);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: String(err.message || err) });
    }
  }
};

function redirectTo(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

function redirectLogin(res, dest) {
  res.writeHead(302, { Location: '/login' + (dest ? '?redirect=' + encodeURIComponent(dest) : '') });
  res.end();
}

// Generate an attachment file name, always *.pdf (e.g. treasuredoc-20260827-a1b2c3.pdf).
function makeFileName() {
  const ts = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rnd = crypto.randomBytes(3).toString('hex');
  return 'treasuredoc-' + ts + '-' + rnd + '.pdf';
}

const server = http.createServer(handler);

if (!process.env.VERCEL) {
  server.listen(config.port, '0.0.0.0', () => {
    console.log('Signing server running on port ' + config.port);
    console.log('  Login:  /login');
    console.log('  Monitor: /m/<STATION>');
    console.log('  Kiosk:   /s/<STATION>');
  });
} else {
  console.log('Signing portal running on Vercel');
}

// Export handler for Vercel serverless - must be a function (req,res)
module.exports = handler;
module.exports.default = handler;
module.exports.server = server;
