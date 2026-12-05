(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VendorReport = factory();
})(typeof window === 'object' ? window : this, function () {
  'use strict';
  function decimal(value) {
    var match = String(value).trim().match(/^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/);
    if (!match) throw new Error('Invalid Business Central report amount.');
    var fraction = match[3] || '', scale = fraction.length - Number(match[4] || 0);
    if (Math.abs(scale) > 40) throw new Error('Report amount precision is unsupported.');
    var units = BigInt(match[2] + fraction) * (match[1] === '-' ? -1n : 1n);
    if (scale < 0) { units *= 10n ** BigInt(-scale); scale = 0; }
    return {units:units, scale:scale};
  }
  function combine(a, b, subtract) {
    var left = decimal(a), right = decimal(b), scale = Math.max(left.scale, right.scale);
    var units = left.units * 10n ** BigInt(scale-left.scale) + (subtract ? -1n : 1n) * right.units * 10n ** BigInt(scale-right.scale);
    return stringify({units:units, scale:scale});
  }
  function stringify(value) {
    var negative = value.units < 0n, digits = (negative ? -value.units : value.units).toString().padStart(value.scale+1,'0');
    var integer = value.scale ? digits.slice(0,-value.scale) : digits;
    var fraction = value.scale ? digits.slice(-value.scale).replace(/0+$/,'') : '';
    return (negative ? '-' : '') + integer + (fraction ? '.'+fraction : '');
  }
  function format(value) {
    var text = stringify(decimal(value)), parts = text.split('.');
    return parts[0].replace(/\B(?=(\d{3})+(?!\d))/g,'\u202f') + ',' + (parts[1] || '').padEnd(2,'0');
  }
  function build(report) {
    if (!report || report.version !== 1 || !Array.isArray(report.applications)) throw new Error('Vendor application report is unavailable.');
    var groups = new Map(), seen = new Map(), references = new Set(), entries = [];
    report.applications.forEach(function (source) {
      var amount = stringify(decimal(source.amountToApply)), remaining = stringify(decimal(source.remainingAmount));
      var leftover = combine(amount,remaining,true);
      if (source.leftoverAmount != null && combine(leftover,source.leftoverAmount,true) !== '0') throw new Error('Business Central report amounts do not match.');
      var entry = {entryNo:source.entryNo, documentNo:String(source.documentNo || ''), externalDocumentNo:String(source.externalDocumentNo || ''),
        currencyCode:String(source.currencyCode || report.localCurrencyCode || ''), amountToApply:amount, remainingAmount:remaining, leftoverAmount:leftover};
      if (!entry.currencyCode) throw new Error('Vendor application currency is missing.');
      if (entry.entryNo != null && seen.has(entry.entryNo)) {
        if (seen.get(entry.entryNo) !== JSON.stringify(entry)) throw new Error('Conflicting vendor application entries.');
        return;
      }
      if (entry.entryNo != null) seen.set(entry.entryNo,JSON.stringify(entry));
      entries.push(entry);
      if (entry.externalDocumentNo) references.add(entry.externalDocumentNo);
      var total = groups.get(entry.currencyCode) || {currencyCode:entry.currencyCode, amountToApply:'0', remainingAmount:'0', leftoverAmount:'0'};
      ['amountToApply','remainingAmount','leftoverAmount'].forEach(function (key) { total[key] = combine(total[key],entry[key],false); });
      groups.set(entry.currencyCode,total);
    });
    return {contactName:String(report.contactName || ''), localCurrencyCode:String(report.localCurrencyCode || ''),
      entries:entries, totals:Array.from(groups.values()), externalDocumentNos:Array.from(references)};
  }
  return {build:build, format:format, subtract:function(a,b){return combine(a,b,true);}};
});
