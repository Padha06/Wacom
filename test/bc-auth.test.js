const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const realFetch=global.fetch;
const makeBC=require('../bc.js');
after(()=>{global.fetch=realFetch;});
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
