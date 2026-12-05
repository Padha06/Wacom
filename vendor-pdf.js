'use strict';
const {PDFDocument, StandardFonts, rgb} = require('pdf-lib');
const fs = require('node:fs');
const path = require('node:path');
const Report = require('./public/report-data.js');
const WIDTH=595.28, HEIGHT=841.89, MARGIN=36, CONTENT=WIDTH-2*MARGIN;
const navy=rgb(.07,.13,.23), blue=rgb(.14,.30,.56), gray=rgb(.36,.42,.51), border=rgb(.84,.88,.92), light=rgb(.96,.97,.98), white=rgb(1,1,1);
const safe=value=>String(value==null?'':value).replace(/[\u202f\u00a0]/g,' ').replace(/[\u2018\u2019]/g,"'").replace(/[\u201c\u201d]/g,'"');
const date=value=>String(value||'').slice(0,10).split('-').reverse().join('/');

async function buildVendorPdf(record, signature) {
  const model=Report.build(record.vendorReport), doc=await PDFDocument.create();
  const normal=await doc.embedFont(StandardFonts.Helvetica), bold=await doc.embedFont(StandardFonts.HelveticaBold);
  let logo;
  const logoPath=path.join(__dirname,'public','logo.png');
  if(fs.existsSync(logoPath)) logo=await doc.embedPng(fs.readFileSync(logoPath));
  const raw=String(signature||'').replace(/^data:[^,]*,/, '');
  if(!raw) throw new Error('A captured signature image is required for the PDF.');
  const image=await doc.embedPng(raw);
  let page, y;
  function text(value,x,at,size=9,font=normal,color=navy) {page.drawText(safe(value),{x,y:at,size,font,color});}
  function wrap(value,width,size=9,font=normal) {
    const lines=[]; let line='';
    for(const word of safe(value||'—').split(/\s+/)) {
      if(font.widthOfTextAtSize((line?line+' ':'')+word,size)<=width) {line+=(line?' ':'')+word; continue;}
      if(line) {lines.push(line); line='';}
      for(const char of word) {
        if(font.widthOfTextAtSize(line+char,size)>width && line) {lines.push(line); line='';}
        line+=char;
      }
    }
    if(line) lines.push(line);
    return lines.length?lines:['—'];
  }
  function newPage(continuation=false) {
    page=doc.addPage([WIDTH,HEIGHT]);
    page.drawRectangle({x:MARGIN,y:HEIGHT-27,width:CONTENT,height:3,color:blue});
    if(logo) {const size=logo.scaleToFit(55,42); page.drawImage(logo,{x:MARGIN,y:HEIGHT-83,width:size.width,height:size.height});}
    const x=MARGIN+(logo?66:0);
    text('S&K SUPERMARCHE RDC',x,HEIGHT-50,14,bold);
    text('Lubumbashi  |  Gombe  |  Kolwezi',x,HEIGHT-64,8,normal,gray);
    text('DIRECTION FINANCIÈRE - TRÉSORERIE',x,HEIGHT-77,7,bold,blue);
    page.drawLine({start:{x:MARGIN,y:HEIGHT-94},end:{x:WIDTH-MARGIN,y:HEIGHT-94},thickness:1,color:border});
    text('BON DE PAIEMENT'+(continuation?' / SUITE':''),MARGIN,HEIGHT-114,11,bold);
    const label='DOC: '+record.documentNo;
    text(label,WIDTH-MARGIN-bold.widthOfTextAtSize(safe(label),9),HEIGHT-113,9,bold,blue);
    y=HEIGHT-134;
  }
  function space(height) {if(y-height<55){newPage(true);return true;}return false;}
  function card(fields) {
    const width=CONTENT/fields.length;
    const wrapped=fields.map(field=>wrap(field[1],width-20,9,bold));
    const height=Math.max(...wrapped.map(lines=>lines.length))*12+28;
    space(height+10);
    page.drawRectangle({x:MARGIN,y:y-height,width:CONTENT,height,color:light,borderColor:border,borderWidth:.6});
    fields.forEach((field,index)=>{
      const x=MARGIN+index*width+10;
      text(field[0],x,y-13,7,bold,gray);
      wrapped[index].forEach((line,i)=>text(line,x,y-29-i*12,9,bold));
    });
    y-=height+12;
  }
  function tableHeader() {
    page.drawRectangle({x:MARGIN,y:y-24,width:CONTENT,height:24,color:navy});
    ['External Document No.','Amount to Apply','Remaining Amount to Apply','Leftover Amount'].forEach((label,index)=>{
      const x=MARGIN+index*CONTENT/4+7;
      wrap(label,CONTENT/4-14,7,bold).forEach((line,i)=>text(line,x,y-10-i*8,7,bold,white));
    });
    y-=24;
  }
  function amounts(entry,total=false) {
    const references=wrap(total?'TOTAL | '+entry.currencyCode:entry.externalDocumentNo||'—',CONTENT/4-14,8,total?bold:normal);
    const height=Math.max(25,references.length*10+12);
    page.drawRectangle({x:MARGIN,y:y-height,width:CONTENT,height,color:total?light:white,borderColor:border,borderWidth:.5});
    references.forEach((line,i)=>text(line,MARGIN+7,y-15-i*10,8,total?bold:normal));
    ['amountToApply','remainingAmount','leftoverAmount'].forEach((key,index)=>{
      const label=safe(Report.format(entry[key])), font=total?bold:normal;
      let size=9;
      while(font.widthOfTextAtSize(label,size)>CONTENT/4-18 && size>6) size-=.25;
      text(label,MARGIN+(index+2)*CONTENT/4-9-font.widthOfTextAtSize(label,size),y-16,size,font);
    });
    y-=height;
  }
  newPage();
  card([['N° DOCUMENT',record.documentNo],['TYPE DE DOCUMENT',record.documentType||'Payment'],['DATE DE COMPTABILISATION',date(record.postingDate)]]);
  card([['BÉNÉFICIAIRE / VENDOR',record.vendorName||'—'],['CONTACT PRINCIPAL / CONTACT NAME',model.contactName||'—']]);
  const references=model.externalDocumentNos.length<=3 ? model.externalDocumentNos.join(' | ') : model.entries.length+' applied entries - full references below';
  card([['EXTERNAL DOCUMENT NO. / RÉFÉRENCE EXTERNE',references||'—']]);
  const currency=record.currencyCode||model.localCurrencyCode;
  card([['DEVISE / CURRENCY',currency],['MONTANT / AMOUNT',Report.format(record.amount||0)+' '+currency],['MONTANT (LCY)',Report.format(record.amountLCY||0)+' '+model.localCurrencyCode]]);
  space(70); tableHeader();
  if(!model.entries.length) {text('No applied vendor entries / Aucune écriture fournisseur appliquée.',MARGIN+9,y-20,8,normal,gray);y-=38;}
  for(const entry of model.entries) {
    const reference=entry.currencyCode+(entry.documentNo?'  |  Document: '+entry.documentNo:'');
    const lines=wrap(reference,CONTENT-18,8), height=lines.length*11+12;
    const amountHeight=Math.max(25,wrap(entry.externalDocumentNo||'—',CONTENT/4-14,8).length*10+12);
    if(space(height+amountHeight)) tableHeader();
    page.drawRectangle({x:MARGIN,y:y-height,width:CONTENT,height,color:light,borderColor:border,borderWidth:.5});
    lines.forEach((line,index)=>text(line,MARGIN+9,y-14-index*11,8,normal,gray));
    y-=height; amounts(entry);
  }
  if(model.totals.length) {
    // Keep the final currency summary beside the signature when it fits on a page.
    if(space(Math.min(12+24+46*model.totals.length+30+183,HEIGHT-200))) tableHeader();
    y-=12; page.drawRectangle({x:MARGIN,y:y-24,width:CONTENT,height:24,color:navy});
    text('END SUMMARY / RÉCAPITULATIF',MARGIN+9,y-16,9,bold,white); y-=24;
    for(const total of model.totals) {
      if(space(46)) tableHeader();
      amounts(total,true);
    }
  }
  space(30); y-=18;
  text('Leftover Amount = Amount to Apply - Remaining Amount to Apply',MARGIN,y,8,normal,gray);
  space(183); y-=26;
  const notice=wrap('Par la présente, le bénéficiaire soussigné confirme la réception exacte du montant indiqué ci-dessus de S&K Supermarche RDC.',CONTENT,8);
  notice.forEach(line=>{text(line,MARGIN,y,8,normal,gray);y-=11;});
  y-=14;
  const boxWidth=260, boxHeight=116, x=WIDTH-MARGIN-boxWidth, bottom=y-boxHeight;
  page.drawRectangle({x,y:bottom,width:boxWidth,height:boxHeight,color:light,borderColor:blue,borderWidth:1});
  text('SIGNATURE MANUSCRITE DU BÉNÉFICIAIRE',x+10,y-16,8,bold,blue);
  page.drawRectangle({x:x+9,y:bottom+13,width:boxWidth-18,height:77,color:white});
  const scaled=image.scaleToFit(boxWidth-30,65);
  page.drawImage(image,{x:x+(boxWidth-scaled.width)/2,y:bottom+19+(65-scaled.height)/2,width:scaled.width,height:scaled.height});
  const pages=doc.getPages();
  pages.forEach((item,index)=>{
    item.drawLine({start:{x:MARGIN,y:38},end:{x:WIDTH-MARGIN,y:38},thickness:.5,color:border});
    item.drawText('S&K SUPERMARCHE - TREASURY OPERATIONS',{x:MARGIN,y:25,size:7,font:normal,color:gray});
    const label='Page '+(index+1)+' / '+pages.length;
    item.drawText(label,{x:WIDTH-MARGIN-normal.widthOfTextAtSize(label,7),y:25,size:7,font:normal,color:gray});
  });
  doc.setTitle('Treasury voucher '+record.documentNo);
  return Buffer.from(await doc.save()).toString('base64');
}
module.exports={buildVendorPdf};
