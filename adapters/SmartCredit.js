/* Sana Accurate — SmartCredit adapter */
(() => {
'use strict';
const PAGE=typeof unsafeWindow!=='undefined'?unsafeWindow:window;
const HOST=PAGE.location.hostname==='smartcredit.com'||PAGE.location.hostname.endsWith('.smartcredit.com');
const isUrl=v=>{try{const u=new URL(String(v?.url||v||''),PAGE.location.href);return u.hostname==='api.smartcredit.com'&&u.pathname==='/v1/credit/report';}catch(_){return String(v?.url||v||'').includes('api.smartcredit.com/v1/credit/report');}};
const txt=v=>v==null?'':String(v).trim();
const normalize=payload=>{
 const d=payload?.data||payload?.result||payload;if(!d||!Array.isArray(d.trades))return null;
 const make=()=>({accountName:{},accountNumber:{},balanceAmount:{},dateOpened:{},dateClosed:{},accountOpen:{},accountCondition:{},accountStatus:{},isNegative:{},comments:{},highBalance:{},monthlyPayment:{},creditLimit:{}});
 const negative=[],positiveOpen=[];
 for(const t of d.trades){
  const c=t.creditor||{},name=txt(c.name||c.bureauName)||'Unnamed account',number=txt(t.accountNumber);
  const a=make(),code=String(t.accountStatus?.code||'').toUpperCase(),open=code==='OPEN'?'OPEN':code==='CLOSED'?'CLOSED':'';
  const status=txt(t.paymentStatus?.display||t.paymentStatus?.code)||'Unknown';
  const counts=[['30',Number(t.thirtyDaysLate||0)],['60',Number(t.sixtyDaysLate||0)],['90',Number(t.ninetyDaysLate||0)]];
  const comments=counts.filter(x=>x[1]>0).map(x=>'Historical late payment: '+x[0]+' days ('+x[1]+' occurrence'+(x[1]===1?'':'s')+')');
  const neg=t.isNegative===true||counts.some(x=>x[1]>0);
  if(t.isNegative===true&&!comments.length)comments.push('Provider marked this account as negative');
  if(txt(t.paymentPattern?.paymentPattern)&&/[2-9]/.test(txt(t.paymentPattern.paymentPattern)))comments.push('Payment pattern contains non-current status codes');
  a.accountName.SC=name;a.accountNumber.SC=number;a.balanceAmount.SC={amount:t.currentBalanceAmount??0,currency:'USD'};
  a.dateOpened.SC=txt(t.openDate);a.dateClosed.SC=txt(t.closedDate);a.accountOpen.SC=open;a.accountCondition.SC=open;
  a.accountStatus.SC=status;a.isNegative.SC=neg?'negative':'positive';a.highBalance.SC=t.highBalance??'';
  a.monthlyPayment.SC=t.paymentAmount??'';a.creditLimit.SC=t.creditLimitAmount??'';a.comments.SC=comments.map(description=>({description}));
  if(neg)negative.push(a);else if(open==='OPEN')positiveOpen.push(a);
 }
 const negOpen=negative.filter(a=>a.accountOpen.SC==='OPEN'),negClosed=negative.filter(a=>a.accountOpen.SC!=='OPEN');
 const records=Array.isArray(d.publicRecords)?d.publicRecords:[];
 for(const p of records){const type=txt(p.publicRecordType)||'Public record',a=make();a.accountName.SC=txt(p.creditor?.bureauName)||type;a.accountNumber.SC=txt(p.docketNumber);a.balanceAmount.SC={amount:p.liabilities??0,currency:'USD'};a.dateOpened.SC=txt(p.filedDate);a.accountOpen.SC='CLOSED';a.accountCondition.SC='CLOSED';a.accountStatus.SC=type;a.isNegative.SC='negative';a.comments.SC=[{description:type}];negClosed.push(a);}
 const names=Array.isArray(d.borrower?.names)?d.borrower.names:[],n=names.find(x=>String(x?.nameType)==='1')||names[0]||{};
 return {finalAccountDetails:{negative:{open:negOpen,closed:negClosed,mixed:[]},positive:{open:positiveOpen}},allInquiries:Array.isArray(d.inquiries)?d.inquiries:[],consumerName:[n.firstName,n.middleName,n.lastName].map(txt).filter(Boolean).join(' '),ReportDate:txt(d.creditReportDate),creditReportId:d.creditReportId??null,borrower:d.borrower||{},smartCreditMetadata:{source:'SmartCredit',summaryNegativeItems:d.creditSummary?.negativeItems??null,summaryTotalItems:d.creditSummary?.totalItems??null,tradeCount:d.trades.length,normalizedNegativeTrades:negative.length,publicRecordCount:records.length,reportId:d.creditReportId??null}};
};
const install=cb=>{
 if(!HOST||typeof cb!=='function'||PAGE.__SANA_SMARTCREDIT_CAPTURE_INSTALLED__)return;
 PAGE.__SANA_SMARTCREDIT_CAPTURE_INSTALLED__=true;
 const stats=PAGE.__SANA_SMARTCREDIT_CAPTURE_STATUS__={host:PAGE.location.hostname,installedAt:Date.now(),fetchHooked:false,xhrHooked:false,matchedRequests:0,capturedReports:0,lastError:null};
 const receive=p=>{try{const n=normalize(p);if(!n)return;stats.capturedReports++;stats.lastCaptureAt=Date.now();stats.tradeCount=p?.trades?.length??p?.data?.trades?.length??0;cb(n);}catch(e){stats.lastError=String(e?.message||e);}};
 const fetch0=PAGE.fetch;
 if(typeof fetch0==='function'){PAGE.fetch=function(...args){const match=isUrl(args[0]);if(match)stats.matchedRequests++;return fetch0.apply(this,args).then(r=>{if(match&&r.ok){try{r.clone().json().then(receive).catch(e=>{stats.lastError=String(e?.message||e);});}catch(e){stats.lastError=String(e?.message||e);}}return r;});};stats.fetchHooked=true;}
 const XHR=PAGE.XMLHttpRequest;
 if(XHR?.prototype){const open0=XHR.prototype.open,send0=XHR.prototype.send;XHR.prototype.open=function(m,u,...rest){this.__sanaSmartCreditUrl=String(u||'');return open0.call(this,m,u,...rest);};XHR.prototype.send=function(body){if(isUrl(this.__sanaSmartCreditUrl)){stats.matchedRequests++;this.addEventListener('load',()=>{if(this.status>=200&&this.status<300){try{receive(this.responseType==='json'?this.response:JSON.parse(this.responseText));}catch(e){stats.lastError=String(e?.message||e);}}});}return send0.call(this,body);};stats.xhrHooked=true;}
};
PAGE.SanaAccurateSmartCreditAdapter={install,normalize};
})();