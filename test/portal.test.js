'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
process.env.VERCEL = '1';
process.env.AUTH_SECRET = 'test-only-session-key-not-a-deployment-secret';
const calls = [];
let pdfFails = false;
const sample = { transactionType: 'TEST TYPE', documentNo: 'TEST-001', primaryContactCode: 'CONTACT-1', vendorName: 'Demo beneficiary', treasuryTransactionLines: [] };
const assignedOn = new Date(Date.now() - 10000).toISOString();
const adapter = {
  validateSignpadUser: async (u, s) => u === 'OPERATOR' && s === 'KIN002' ? { matched:true, active:true, userId:u, stationCode:s } : { notFound:true },
  getOpenDispatch: async s => s === 'KIN002' ? { transactionType:sample.transactionType, documentNo:sample.documentNo, assignedOn } : null,
  getTreasuryTransaction: async () => sample,
  saveSignature: async (...args) => { calls.push(['signature', ...args]); },
  uploadDocument: async (...args) => { calls.push(['pdf', ...args]); if(pdfFails) throw new Error('Simulated PDF upload failure'); },
  completeDispatch: async () => { calls.push(['complete']); }
};
require.cache[require.resolve('../bc.js')] = { exports: () => adapter };
require.cache[require.resolve('../pdf.js')] = { exports: { buildSignedPdf: async () => { calls.push(['build']); return 'TEST_PDF'; } } };
const handler = require('../server.js');
const auth = require('../auth.js');
let server, base, cookie;
before(async () => {
  server = http.createServer(handler);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { server.closeAllConnections(); await new Promise(r=>server.close(r)); });
async function request(path, options={}) {
  return fetch(base+path, { redirect:'manual', ...options, headers: { ...(options.method ? { Origin:base.replace('http:', 'https:') } : {}), ...options.headers } });
}
function post(body={}, session=cookie) { return { method:'POST',headers:{'Content-Type':'application/json', ...(session ? {Cookie:session} : {})},body:JSON.stringify(body) }; }
test('unsigned routes and every document API reject station-only access', async () => {
  for (const path of ['/s/KIN002','/m/KIN002','/sign.html','/monitor.html']) {
    const r = await request(path); assert.equal(r.status,302,path); assert.equal(r.headers.get('location'),'/');
  }
  for(const path of ['/api/status','/api/session/current','/api/session/events']) assert.equal((await request(path+'?station=KIN002')).status,401,path);
  for(const path of ['/api/session','/api/session/save','/api/session/stroke']) assert.equal((await request(path+'?station=KIN002',post({},null))).status,401,path);
  assert.equal((await request('/api/debug')).status,404);
  assert.equal(calls.length,0);
});
test('sign-in requires both identifiers and exact BC assignment', async () => {
  assert.equal((await request('/api/login',post({username:'OPERATOR'},null))).status,400);
  assert.equal((await request('/api/login',post({username:'KIN002',stationCode:'KIN002'},null))).status,403);
  assert.equal((await request('/api/login',post({username:'OPERATOR',stationCode:'KIN001'},null))).status,403);
  const r=await request('/api/login',post({username:'OPERATOR',stationCode:'KIN002'},null));
  assert.equal(r.status,200); const json=await r.json(); assert.equal(json.station,'KIN002'); assert.equal(json.token,undefined);
  cookie=r.headers.get('set-cookie').split(';')[0];
  assert.match(r.headers.get('set-cookie'),/HttpOnly/); assert.match(r.headers.get('set-cookie'),/SameSite=Strict/); assert.match(r.headers.get('set-cookie'),/Secure/);
});
test('session is bound to its station and cannot be passed in the URL', async () => {
  assert.equal((await request('/s/KIN002',{headers:{Cookie:cookie}})).status,200);
  const other=await request('/s/KIN001',{headers:{Cookie:cookie}}); assert.equal(other.status,302); assert.equal(other.headers.get('location'),'/s/KIN002');
  for (const path of ['/api/session/current?station=KIN001','/api/session/events?station=KIN001']) assert.equal((await request(path,{headers:{Cookie:cookie}})).status,403);
  assert.equal((await request('/api/session/current',{headers:{Cookie:cookie,'x-station':'KIN001'}})).status,403);
  assert.equal((await request('/api/status?token='+cookie.split('=')[1])).status,401);
  const bad=cookie.slice(0,-2)+'ZZ'; assert.equal((await request('/api/status',{headers:{Cookie:bad}})).status,401);
});
test('expired and malformed signed cookies are rejected', () => {
  for(const exp of [undefined,'later',0,Date.now()-10]) {
    const payload=Buffer.from(JSON.stringify({u:'OPERATOR',s:'KIN002',exp})).toString('base64url');
    const mac=crypto.createHmac('sha256',process.env.AUTH_SECRET).update(payload).digest('base64url');
    assert.equal(auth.read({headers:{cookie:'ws_token='+payload+'.'+mac}},process.env.AUTH_SECRET),null);
  }
});
test('cross-origin changes and arbitrary document selection are blocked', async () => {
  const cross=post({username:'OPERATOR',stationCode:'KIN002'},null); cross.headers.Origin='https://untrusted.example';
  assert.equal((await request('/api/login',cross)).status,403);
  const r=await request('/api/session',post({transactionType:'ANOTHER',documentNo:'OTHER'})); assert.equal(r.status,400);
  assert.equal(calls.length,0);
});
test('monitor events preserve their SSE event names and payloads', async () => {
  assert.equal((await request('/api/session',post())).status,200);
  const response=await request('/api/session/events',{headers:{Cookie:cookie}});
  assert.equal(response.status,200);
  const reader=response.body.getReader();
  const initial=new TextDecoder().decode((await reader.read()).value);
  assert.match(initial,/event: snapshot/);
  await request('/api/session/stroke',post({points:[{x:0.1,y:0.2},{x:0.3,y:0.4}]}));
  const next=new TextDecoder().decode((await reader.read()).value);
  assert.match(next,/event: stroke\ndata: \{"index":0,"points":/);
  await reader.cancel();
});
test('PDF failure stays retryable; completion occurs only after both uploads', async () => {
  assert.equal((await request('/api/session',post())).status,200);
  pdfFails=true;
  const failed=await request('/api/session/save',post({base64:'TEST_SIGNATURE'})); assert.equal(failed.status,500);
  assert.match((await failed.json()).error,/PDF upload failure/);
  const state=await (await request('/api/session/current',{headers:{Cookie:cookie}})).json(); assert.equal(state.status,'signing');
  assert.equal(calls.filter(c=>c[0]==='complete').length,0);
  pdfFails=false;
  const done=await request('/api/session/save',post({base64:'TEST_SIGNATURE'})); assert.equal(done.status,200); assert.equal((await done.json()).pdfUploaded,true);
  const uploads=calls.filter(c=>c[0]==='pdf'); assert.equal(uploads.length,2); assert.equal(uploads[0][3],uploads[1][3]); assert.equal(uploads[0][4],uploads[1][4]);
  assert.equal(calls.filter(c=>c[0]==='build').length,1);
  assert.equal((await (await request('/api/session/current',{headers:{Cookie:cookie}})).json()).status,'signed');
});
test('logout expires the cookie', async () => {
  const response=await request('/api/logout',post()); assert.equal(response.status,200); assert.match(response.headers.get('set-cookie'),/Max-Age=0/);
  assert.equal((await request('/s/KIN002')).status,302);
});
