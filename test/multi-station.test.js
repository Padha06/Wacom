'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
process.env.VERCEL = '1';
process.env.AUTH_SECRET = 'multi-station-test-secret';
const auth = require('../auth.js');
const stations = Array.from({length:8}, (_,i) => 'KIN' + String(i+1).padStart(3,'0'));
const fixtures = new Map(stations.map((station,i) => [station, {
  station, username:'OPERATOR'+(i+1), transactionType:'TEST', documentNo:'DOC-'+station,
  assignedOn:'2026-12-01T00:00:00Z', requestId:String(i+1).padStart(8,'0')+'-1111-4111-8111-111111111111'
}]));
const signatures = [], pdfs = [];
const adapter = {
  validateSignpadUser: async (user, station) => {
    const entry=fixtures.get(station);
    return entry && entry.username===user ? {matched:true, active:true, userId:user, stationCode:station} : {notFound:true};
  },
  getOpenDispatch: async station => fixtures.get(station),
  getTreasuryTransaction: async (tt,dn) => ({transactionType:tt, documentNo:dn, vendorName:dn+' beneficiary', treasuryTransactionLines:[]}),
  saveSignature: async (...args) => { signatures.push(args); },
  uploadDocument: async (...args) => { pdfs.push(args); }
};
require.cache[require.resolve('../bc.js')]={exports:()=>adapter};
require.cache[require.resolve('../pdf.js')]={exports:{buildSignedPdf:async(record,image)=>Buffer.from(record.documentNo+':'+image).toString('base64')}};
const handler=require('../server.js');
let server, base;
const jar=new Map();
const cookieHeader=cookies=>[...cookies].map(([name,value])=>name+'='+value).join('; ');
before(async()=>{
  server=http.createServer(handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));});
async function request(path, body, cookies=jar) {
  const response=await fetch(base+path,{redirect:'manual', method:body===undefined?'GET':'POST',
    headers:{Cookie:cookieHeader(cookies), ...(body===undefined?{}:{Origin:base.replace('http:','https:'),'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  for(const value of response.headers.getSetCookie()) {
    const pair=value.split(';')[0]; const split=pair.indexOf('=');
    if(/Max-Age=0(?:;|$)/.test(value)) cookies.delete(pair.slice(0,split));
    else cookies.set(pair.slice(0,split),pair.slice(split+1));
  }
  return response;
}
test('eight simultaneous logins share one browser without replacing station cookies',async()=>{
  const replies=await Promise.all(stations.map(station=>request('/api/login',{username:fixtures.get(station).username,stationCode:station})));
  for(const response of replies) {
    assert.equal(response.status,200);
    assert.match(response.headers.get('set-cookie'),/HttpOnly; SameSite=Strict; Secure/);
  }
  assert.equal(jar.size,8);
  for(const station of stations) {
    assert.ok(jar.has('ws_station_'+station));
    assert.equal((await request('/s/'+station)).status,200);
    assert.equal((await request('/m/'+station)).status,200);
    const status=await (await request('/api/status?station='+station)).json();
    assert.equal(status.station,station);
    assert.equal(status.username,fixtures.get(station).username);
  }
});
test('station selection still needs its own valid signed cookie',async()=>{
  assert.equal((await request('/api/status')).status,401,'ambiguous requests must not pick an arbitrary station');
  assert.equal((await request('/api/status?station=KIN009')).status,401);
  const renamed=new Map([['ws_station_KIN009',jar.get('ws_station_KIN001')]]);
  assert.equal((await request('/api/status?station=KIN009',undefined,renamed)).status,401);
  const single=new Map([['ws_station_KIN001',jar.get('ws_station_KIN001')]]);
  assert.equal((await request('/api/status?station=KIN002',undefined,single)).status,401);
  assert.equal((await request('/api/status?station=KIN001',undefined,single)).status,200);
  const mismatch=await fetch(base+'/api/status?station=KIN001',{headers:{Cookie:cookieHeader(jar),'x-station':'KIN002'}});
  assert.equal(mismatch.status,403);
});
test('logout and relogin affect only the selected station',async()=>{
  const previous=new Map(jar);
  assert.equal((await request('/api/logout?station=KIN002',{})).status,200);
  assert.equal(jar.has('ws_station_KIN002'),false);
  assert.equal((await request('/api/status?station=KIN002')).status,401);
  for(const station of stations.filter(s=>s!=='KIN002')) {
    assert.equal(jar.get('ws_station_'+station),previous.get('ws_station_'+station));
    assert.equal((await request('/api/status?station='+station)).status,200);
  }
  assert.equal((await request('/api/login',{username:'OPERATOR2',stationCode:'KIN002'})).status,200);
  for(const station of stations) assert.equal((await request('/api/status?station='+station)).status,200);
});
test('eight concurrent documents and saves stay isolated by station',async()=>{
  const sessions=await Promise.all(stations.map(async station=>{
    const response=await request('/api/session?station='+station,{});
    assert.equal(response.status,200);
    const session=await response.json();
    assert.equal(session.record.documentNo,'DOC-'+station);
    return session;
  }));
  assert.equal(new Set(sessions.map(s=>s.id)).size,8);
  assert.equal((await request('/api/session/save?station=KIN002',{sessionId:sessions[0].id,base64:'WRONG_STATION'})).status,409);
  assert.equal(signatures.length,0);
  const replies=await Promise.all(stations.map((station,i)=>request('/api/session/save?station='+station,{sessionId:sessions[i].id,base64:'PNG-'+station})));
  for(const response of replies) { assert.equal(response.status,200); assert.equal((await response.json()).pdfUploaded,true); }
  assert.equal(signatures.length,8); assert.equal(pdfs.length,8);
  for(const station of stations) {
    const signature=signatures.find(args=>args[1]==='DOC-'+station);
    assert.equal(signature[2],'PNG-'+station);
    assert.equal(signature[3],fixtures.get(station).requestId);
    const pdf=pdfs.find(args=>args[1]==='DOC-'+station);
    assert.equal(Buffer.from(pdf[3],'base64').toString(),'DOC-'+station+':PNG-'+station);
    assert.equal(pdf[4],fixtures.get(station).requestId);
    assert.equal((await request('/api/status?station='+station)).status,200);
  }
});
test('legacy login survives another station login and signs out only its station',async()=>{
  const cookies=new Map([['ws_token',auth.issue('OPERATOR1','KIN001',process.env.AUTH_SECRET)]]);
  assert.equal((await request('/api/login',{username:'OPERATOR2',stationCode:'KIN002'},cookies)).status,200);
  assert.equal((await request('/api/status?station=KIN001',undefined,cookies)).status,200);
  assert.equal((await request('/api/status?station=KIN002',undefined,cookies)).status,200);
  assert.equal((await request('/api/logout?station=KIN001',{},cookies)).status,200);
  assert.equal(cookies.has('ws_token'),false);
  assert.equal((await request('/api/status?station=KIN001',undefined,cookies)).status,401);
  assert.equal((await request('/api/status?station=KIN002',undefined,cookies)).status,200);
});
