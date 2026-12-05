const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const realFetch=global.fetch;
const makeBC=require('../bc.js');
after(()=>{global.fetch=realFetch;});
test('vendor report reads the selected request and preserves invariant ledger decimal strings',async()=>{
  const report={version:1,contactName:'Contact Name',localCurrencyCode:'CDF',applications:[{externalDocumentNo:'123456',currencyCode:'USD',amountToApply:'-300.00',remainingAmount:'-1000.00',leftoverAmount:'700.00'}]};
  global.fetch=async(url,options)=>{
    if(String(url).includes('/token')) return new Response(JSON.stringify({access_token:'mock-token',expires_in:3600}),{status:200});
    assert.match(String(url),/TreasureSignature_GetVendorReportData/);
    assert.equal(JSON.parse(options.body).requestId,'00000000-0000-0000-0000-000000000000');
    return new Response(JSON.stringify({value:JSON.stringify(report)}),{status:200});
  };
  const bc=makeBC({tenantId:'demo',environment:'sandbox',company:'Demo',clientId:'mock',clientSecret:'mock'});
  assert.deepEqual(await bc.getVendorReport('TEST','DOC-1',null),report);
});
test('recapture adapter carries the persisted request ID through all writes without unsafe fallback',async()=>{
  const requestId='11111111-1111-4111-8111-111111111111';
  const actions=[];
  global.fetch=async(url,options)=>{
    if(String(url).includes('/token')) return new Response(JSON.stringify({access_token:'mock-token',expires_in:3600}),{status:200});
    if(String(url).includes('signpadUsers')) return new Response('{"value":[]}',{status:200});
    if(String(url).includes('signpadDispatches')) return new Response(JSON.stringify({value:[{Transaction_Type:'TEST',Document_No:'DOC-1',Station_Code:'KIN002',Request_ID:requestId,Assigned_On:'2026-12-01T00:00:00Z'}]}),{status:200});
    actions.push(String(url));
    assert.equal(JSON.parse(options.body).requestId,requestId);
    if(String(url).includes('UploadDocumentForRequest')) return new Response('{"error":{"message":"request replaced"}}',{status:400});
    return new Response('{"value":"OK"}',{status:200});
  };
  const bc=makeBC({tenantId:'demo',environment:'sandbox',company:'Demo',clientId:'mock',clientSecret:'mock'});
  assert.equal((await bc.getOpenDispatch('KIN002')).requestId,requestId);
  await bc.saveSignature('TEST','DOC-1','PNG',requestId);
  await bc.skipDispatch('TEST','DOC-1','KIN002','OPERATOR',requestId);
  await assert.rejects(()=>bc.uploadDocument('TEST','DOC-1','signed.pdf','PDF',requestId),/request replaced/);
  assert.equal(actions.length,3);
  assert.match(actions[0],/TreasureSignature_UploadSignatureForRequest/);
  assert.match(actions[1],/TreasureSignature_SkipRequestByKey/);
  assert.match(actions[2],/TreasureSignature_UploadDocumentForRequest/);
});
test('skip calls the existing signature service with station and operator context',async()=>{
  global.fetch=async(url,options)=>{
    if(String(url).includes('/token')) return new Response(JSON.stringify({access_token:'mock-token',expires_in:3600}),{status:200});
    assert.match(String(url),/\/ODataV4\/TreasureSignature_SkipDispatchByKey\?company=Demo$/);
    assert.equal(options.method,'POST');
    assert.deepEqual(JSON.parse(options.body),{transactionType:'TEST',documentNo:'DOC-1',stationCode:'KIN002',requestedBy:'OPERATOR'});
    return new Response(JSON.stringify({value:'Skipped'}),{status:200});
  };
  const bc=makeBC({tenantId:'demo',environment:'sandbox',company:'Demo',clientId:'mock',clientSecret:'mock'});
  assert.equal((await bc.skipDispatch('TEST','DOC-1','KIN002','OPERATOR')).value,'Skipped');
});
test('BC setup requires both a user identity and its actual station',async()=>{
  global.fetch=async url=>new Response(JSON.stringify(String(url).includes('/token')?{access_token:'mock-token',expires_in:3600}:{value:[{User_ID:'OPERATOR',Wacom_User_Name:'alias',Station_Code:'KIN002',Active:true}]}),{status:200});
  const bc=makeBC({tenantId:'demo',environment:'sandbox',company:'Demo',clientId:'mock',clientSecret:'mock'});
  assert.equal((await bc.validateSignpadUser('operator','kin002')).matched,true);
  assert.equal((await bc.validateSignpadUser('alias','KIN002')).matched,true);
  for(const [u,s] of [['KIN002','KIN002'],['','KIN002'],['OPERATOR',''],['OPERATOR','OPERATOR'],['OPERATOR','KIN001']]) assert.equal((await bc.validateSignpadUser(u,s)).notFound,true);
});
test('a 401 retry uses the refreshed OAuth token',async()=>{
  let issued=0,requested=0;
  global.fetch=async(url,options)=>{
    if(String(url).includes('/token')) return new Response(JSON.stringify({access_token:'mock-'+(++issued),expires_in:3600}),{status:200});
    requested++;
    assert.equal(options.headers.Authorization,'Bearer mock-'+requested);
    if(requested===1) return new Response('{}',{status:401});
    return new Response(JSON.stringify({value:[{documentNo:'DEMO-1'}]}),{status:200});
  };
  const bc=makeBC({tenantId:'demo',environment:'sandbox',company:'Demo',clientId:'mock',clientSecret:'mock'});
  assert.equal((await bc.getTreasuryTransaction('DEMO','DEMO-1')).documentNo,'DEMO-1');
  assert.equal(issued,2);
});
