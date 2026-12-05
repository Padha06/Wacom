const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PDFDocument}=require('pdf-lib');
const Report=require('../public/report-data.js');
const {buildSignedPdf}=require('../pdf.js');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const report={version:1,contactName:'Élodie Test Contact',localCurrencyCode:'CDF',applications:[
  {entryNo:1,documentNo:'INV-1',externalDocumentNo:'123456',currencyCode:'USD',amountToApply:'-300.00',remainingAmount:'-1000.00',leftoverAmount:'700'},
  {entryNo:2,documentNo:'INV-2',externalDocumentNo:'REF-2',currencyCode:'USD',amountToApply:'0.10',remainingAmount:'0.20',leftoverAmount:'-0.10'},
  {entryNo:3,documentNo:'INV-3',externalDocumentNo:'REF-3',currencyCode:'CDF',amountToApply:'45',remainingAmount:'20',leftoverAmount:'25'}
]};
test('literal ledger signs and exact decimal arithmetic are preserved; totals remain per currency',()=>{
  const result=Report.build(report);
  assert.equal(result.contactName,report.contactName);
  assert.equal(result.entries[0].amountToApply,'-300');
  assert.equal(result.entries[0].remainingAmount,'-1000');
  assert.equal(result.entries[0].leftoverAmount,'700');
  assert.equal(result.entries[1].leftoverAmount,'-0.1');
  assert.deepEqual(result.totals,[{currencyCode:'USD',amountToApply:'-299.9',remainingAmount:'-999.8',leftoverAmount:'699.9'},{currencyCode:'CDF',amountToApply:'45',remainingAmount:'20',leftoverAmount:'25'}]);
  assert.equal(Report.subtract('9007199254740993.01','9007199254740992.99'),'0.02');
  assert.equal(Report.format('-1000.00001'),'-1\u202f000,00001');
  assert.equal(Report.format('0'),'0,00');
});
test('duplicate ledger entries are counted once and missing or inconsistent amounts fail explicitly',()=>{
  assert.equal(Report.build({...report,applications:[report.applications[0],report.applications[0]]}).entries.length,1);
  assert.throws(()=>Report.build({...report,applications:[{...report.applications[0],amountToApply:undefined}]}),/Invalid/);
  assert.throws(()=>Report.build({...report,applications:[{...report.applications[0],leftoverAmount:'123'}]}),/do not match/);
  assert.deepEqual(Report.build({...report,applications:[]}).totals,[]);
});
test('vendor PDF paginates long entry lists and rejects a missing signature image',async()=>{
  const record={documentNo:'DEMO-REPORT',documentType:'Payment',postingDate:'2026-12-05',vendorName:'Demonstration supplier',currencyCode:'USD',amount:300,amountLCY:690000,vendorReport:report};
  const short=await PDFDocument.load(Buffer.from(await buildSignedPdf({...record,vendorReport:{...report,applications:[report.applications[0]]}},png),'base64'));
  assert.equal(short.getPageCount(),1);
  const entries=Array.from({length:45},(_,i)=>({...report.applications[0],entryNo:i+1,externalDocumentNo:'EXTERNAL-DOCUMENT-REFERENCE-'+String(i+1).padStart(3,'0')}));
  const long=await PDFDocument.load(Buffer.from(await buildSignedPdf({...record,vendorReport:{...report,applications:entries}},png),'base64'));
  assert.ok(long.getPageCount()>1);
  assert.ok(long.getPageCount()<8);
  await assert.rejects(()=>buildSignedPdf(record,''),/signature image is required/);
});
