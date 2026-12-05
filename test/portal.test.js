'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
process.env.VERCEL = '1';
process.env.AUTH_SECRET = 'test-only-session-key-not-a-deployment-secret';
const calls = [];
let pdfFails = false;
let signatureFails = false;
let skipFails = false;
let hasPending = true;
let requestId = null;
let reportFails = false;
const sample = { transactionType: 'TEST TYPE', documentNo: 'TEST-001', primaryContactCode: 'CONTACT-1', vendorName: 'Demo beneficiary', treasuryTransactionLines: [] };
const assignedOn = new Date(Date.now() - 10000).toISOString();
const adapter = {
  validateSignpadUser: async (u, s) => u === 'OPERATOR' && s === 'KIN002' ? { matched:true, active:true, userId:u, stationCode:s } : { notFound:true },
  getOpenDispatch: async s => s === 'KIN002' && hasPending ? { transactionType:sample.transactionType, documentNo:sample.documentNo, assignedOn, requestId } : null,
  getTreasuryTransaction: async () => sample,
  getVendorReport: async (...args) => { calls.push(['report',...args]); if(reportFails) throw new Error('Applied entries changed after dispatch'); return {version:1,contactName:'Selected contact name',localCurrencyCode:'CDF',applications:[{entryNo:1,externalDocumentNo:'123456',currencyCode:'USD',amountToApply:'-300',remainingAmount:'-1000',leftoverAmount:'700'}]}; },
  saveSignature: async (...args) => { calls.push(['signature', ...args]); if(signatureFails) throw new Error('A different signature has already been received for this dispatch.'); },
  skipDispatch: async (...args) => { calls.push(['skip', ...args]); if(skipFails) throw new Error('Simulated BC skip failure'); hasPending=false; return {value:'Skipped'}; },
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
  for(const path of ['/api/session','/api/session/save','/api/session/stroke','/api/session/skip']) assert.equal((await request(path+'?station=KIN002',post({},null))).status,401,path);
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
  const other=await request('/s/KIN001',{headers:{Cookie:cookie}}); assert.equal(other.status,302); assert.equal(other.headers.get('location'),'/');
  for (const path of ['/api/session/current?station=KIN001','/api/session/events?station=KIN001']) assert.equal((await request(path,{headers:{Cookie:cookie}})).status,401);
  assert.equal((await request('/api/session/current',{headers:{Cookie:cookie,'x-station':'KIN001'}})).status,401);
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
test('signature conflict can be skipped durably; failed skips preserve the session', async () => {
  const session=await (await request('/api/session',post())).json();
  const before=calls.filter(c=>c[0]==='skip').length;
  assert.equal((await request('/api/session/skip',post({sessionId:'stale'}))).status,409);
  assert.equal((await request('/api/session/skip?station=KIN001',post({sessionId:session.id}))).status,401);
  assert.equal(calls.filter(c=>c[0]==='skip').length,before);
  signatureFails=true;
  const conflict=await request('/api/session/save',post({sessionId:session.id,base64:'DIFFERENT_SIGNATURE'}));
  assert.equal(conflict.status,500);
  assert.match((await conflict.json()).error,/Use Skip document/);
  signatureFails=false;
  skipFails=true;
  assert.equal((await request('/api/session/skip',post({sessionId:session.id}))).status,502);
  assert.equal((await (await request('/api/session/current',{headers:{Cookie:cookie}})).json()).id,session.id);
  skipFails=false;
  assert.equal((await request('/api/session/skip',post({sessionId:session.id}))).status,200);
  assert.deepEqual(calls.filter(c=>c[0]==='skip').at(-1),['skip','TEST TYPE','TEST-001','KIN002','OPERATOR',null]);
  assert.equal((await request('/api/session/current',{headers:{Cookie:cookie}})).status,404);
  assert.equal((await request('/api/session',post())).status,404);
  hasPending=true; sample.documentNo='TEST-002';
});
test('stale sessions cannot save a request that is no longer pending in BC', async () => {
  const session=await (await request('/api/session',post())).json();
  const before=calls.filter(c=>c[0]==='signature').length;
  hasPending=false;
  const response=await request('/api/session/save',post({sessionId:session.id,base64:'STALE_SIGNATURE'}));
  assert.equal(response.status,409);
  assert.equal(calls.filter(c=>c[0]==='signature').length,before);
  assert.equal((await request('/api/session/current',{headers:{Cookie:cookie}})).status,404);
  hasPending=true;
});
test('PDF failure stays retryable; completion occurs only after both uploads', async () => {
  assert.equal((await request('/api/session',post())).status,200);
  const session=await (await request('/api/session/current',{headers:{Cookie:cookie}})).json();
  pdfFails=true;
  const failed=await request('/api/session/save',post({base64:'TEST_SIGNATURE',sessionId:session.id})); assert.equal(failed.status,500);
  assert.match((await failed.json()).error,/PDF upload failure/);
  const state=await (await request('/api/session/current',{headers:{Cookie:cookie}})).json(); assert.equal(state.status,'signing');
  assert.equal(calls.filter(c=>c[0]==='complete').length,0);
  pdfFails=false;
  const done=await request('/api/session/save',post({base64:'TEST_SIGNATURE',sessionId:session.id})); assert.equal(done.status,200); assert.equal((await done.json()).pdfUploaded,true);
  const uploads=calls.filter(c=>c[0]==='pdf'); assert.equal(uploads.length,2); assert.equal(uploads[0][3],uploads[1][3]); assert.equal(uploads[0][4],uploads[1][4]);
  assert.equal(calls.filter(c=>c[0]==='build').length,1);
  assert.equal((await (await request('/api/session/current',{headers:{Cookie:cookie}})).json()).status,'signed');
});
test('recapture of the same document uses a fresh generation and rejects the old drawing', async () => {
  requestId='11111111-1111-4111-8111-111111111111';
  const first=await (await request('/api/session/current',{headers:{Cookie:cookie}})).json();
  await request('/api/session/stroke',post({points:[{x:0.1,y:0.2}]}));
  requestId='22222222-2222-4222-8222-222222222222';
  sample.vendorName='Updated beneficiary for recapture';
  // Same document and Assigned On; the persisted request ID must invalidate the canvas.
  await new Promise(resolve=>setTimeout(resolve,750));
  const next=await (await request('/api/session/current',{headers:{Cookie:cookie}})).json();
  assert.notEqual(next.id,first.id);
  assert.equal(next.strokes,0);
  assert.equal(next.record.vendorName,sample.vendorName);
  const before=calls.filter(c=>c[0]==='signature').length;
  assert.equal((await request('/api/session/save',post({sessionId:first.id,base64:'OLD_DRAWING'}))).status,409);
  assert.equal((await request('/api/session/skip',post({sessionId:first.id}))).status,409);
  assert.equal(calls.filter(c=>c[0]==='signature').length,before);
  const saved=await request('/api/session/save',post({sessionId:next.id,base64:'NEW_SIGNATURE'}));
  assert.equal(saved.status,200);
  assert.equal(calls.filter(c=>c[0]==='signature').at(-1)[4],requestId);
  assert.equal(calls.filter(c=>c[0]==='pdf').at(-1)[5],requestId);
});
test('new report data is loaded for its request and failures remain skippable without allowing a signature', async () => {
  requestId='33333333-3333-4333-8333-333333333333';
  sample.vendorReportVersion=1;
  const session=await (await request('/api/session/current',{headers:{Cookie:cookie}})).json();
  assert.equal(session.record.vendorReport.contactName,'Selected contact name');
  assert.equal(session.record.vendorReport.applications[0].externalDocumentNo,'123456');
  assert.equal(calls.filter(c=>c[0]==='report').at(-1)[3],requestId);
  hasPending=false;
  await request('/api/session/save',post({sessionId:session.id,base64:'STALE'}));
  hasPending=true; reportFails=true;
  const blocked=await (await request('/api/session/current',{headers:{Cookie:cookie}})).json();
  assert.equal(blocked.status,'blocked');
  assert.match(blocked.error,/Applied entries changed/);
  assert.equal((await request('/api/session/save',post({sessionId:blocked.id,base64:'DO_NOT_SAVE'}))).status,409);
  assert.equal((await request('/api/session/skip',post({sessionId:blocked.id}))).status,200);
  reportFails=false;
});
test('logout expires the cookie', async () => {
  const response=await request('/api/logout',post()); assert.equal(response.status,200); assert.match(response.headers.get('set-cookie'),/Max-Age=0/);
  assert.equal((await request('/s/KIN002')).status,302);
});
