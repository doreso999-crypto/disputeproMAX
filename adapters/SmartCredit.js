/* Sana Accurate — SmartCredit three-bureau adapter */
(() => {
'use strict';
const PAGE=typeof unsafeWindow!=='undefined'?unsafeWindow:window;
const HOST=PAGE.location.hostname==='smartcredit.com'||PAGE.location.hostname.endsWith('.smartcredit.com');
const BUREAU={TUC:'TU',TU:'TU',TRANSUNION:'TU',EXP:'EXP',EXPERIAN:'EXP',EQF:'EFX',EFX:'EFX',EQUIFAX:'EFX'};
const txt=v=>v==null?'':String(v).trim();
const field=v=>txt(v?.description||v?.abbreviation||v?.symbol||v?.value||v);
const arr=v=>Array.isArray(v)?v:v==null?[]:[v];
const dateOnly=v=>{const s=txt(v);const m=s.match(/^(\d{4}-\d{2}-\d{2})/);return m?m[1]:s;};
const normalizeName=v=>txt(v).toUpperCase().replace(/[^A-Z0-9]/g,'');
const make=()=>({accountName:{},accountNumber:{},balanceAmount:{},dateOpened:{},dateClosed:{},accountOpen:{},accountCondition:{},accountStatus:{},isNegative:{},comments:{},highBalance:{},monthlyPayment:{},creditLimit:{}});
const getRoot=payload=>{
 const d=payload?.data||payload?.result||payload;
 const components=d?.BundleComponents?.BundleComponent;
 if(!Array.isArray(components))return null;
 const merged=components.find(x=>x?.Type==='MergeCreditReports')?.TrueLinkCreditReportType;
 return merged||components.map(x=>x?.TrueLinkCreditReportType).find(x=>x?.TradeLinePartition)||null;
};
const bureauCode=t=>{
 const raw=txt(t?.bureau||t?.Source?.Bureau?.symbol||t?.Source?.Bureau?.description).toUpperCase();
 return BUREAU[raw]||BUREAU[raw.slice(0,3)]||'';
};
const compatible=(group,row)=>{
 if(group[row.bureau])return false;
 const prior=Object.values(group).find(Boolean);
 if(!prior)return true;
 if(prior.opened&&row.opened&&prior.opened!==row.opened)return false;
 const a=prior.number.replace(/[^A-Z0-9]/g,''),b=row.number.replace(/[^A-Z0-9]/g,'');
 if(a&&b&&(a===b||(Math.min(a.length,b.length)>=8&&(a.includes(b)||b.includes(a)))))return true;
 const na=normalizeName(prior.name),nb=normalizeName(row.name);
 const common=Math.min(na.length,nb.length);
 const sameCreditor=common>=7&&(na.startsWith(nb)||nb.startsWith(na));
 const sameBalance=prior.balance!==''&&row.balance!==''&&prior.balance===row.balance;
 return !!(sameCreditor&&sameBalance&&prior.opened&&row.opened&&prior.opened===row.opened);
};
const normalize=payload=>{
 const root=getRoot(payload);
 if(!root)return null;
 const groups=[];
 const partitions=arr(root.TradeLinePartition);
 for(const partition of partitions){
  for(const t of arr(partition?.Tradeline)){
   if(!t||typeof t!=='object')continue;
   const bureau=bureauCode(t);
   if(!bureau)continue;
   const gt=t.GrantedTrade||{},history=arr(gt.PayStatusHistory?.MonthlyPayStatus);
   const number=txt(t.accountNumber),opened=dateOnly(t.dateOpened),name=txt(t.creditorName)||'Unnamed account';
   const row={bureau,number,opened,name,balance:txt(t.currentBalance),trade:t};
   let group=groups.find(g=>compatible(g,row));
   if(!group){group={};groups.push(group);}
   group[bureau]=row;
  }
 }
 const accounts=groups.map(group=>{
  const a=make();
  for(const [bureau,row] of Object.entries(group)){
   const t=row.trade,gt=t.GrantedTrade||{},history=arr(gt.PayStatusHistory?.MonthlyPayStatus);
   const status=field(t.PayStatus)||'Unknown';
   const openText=field(t.OpenClosed)||field(t.AccountCondition);
   const open=/OPEN/i.test(openText)?'OPEN':/CLOSED/i.test(openText)?'CLOSED':'';
   const lateCounts=['late30Count','late60Count','late90Count','@late30Count','@late60Count','@late90Count'].map(k=>Number(gt[k]||0));
   const historyItems=history.map(item=>({date:dateOnly(item?.date),code:txt(item?.status)})).filter(x=>/^[1-9]$/.test(x.code));
   const comments=[];
   const labels={'1':'30 days','2':'60 days','3':'90 days','4':'120 days','5':'150 days','6':'180 days','7':'210 days','8':'240 days','9':'Collection/charge-off'};
   for(const item of historyItems)comments.push('Historical status: '+labels[item.code]+(item.date?' ('+item.date+')':''));
   if(lateCounts.some(n=>Number.isFinite(n)&&n>0)){
    const counts=[['30',Number(gt.late30Count||gt['@late30Count']||0)],['60',Number(gt.late60Count||gt['@late60Count']||0)],['90',Number(gt.late90Count||gt['@late90Count']||0)]];
    for(const [days,count] of counts)if(count>0)comments.push('Historical late payment: '+days+' days ('+count+' occurrence'+(count===1?'':'s')+')');
   }
   const condition=field(t.AccountCondition);
   const remarks=arr(t.Remark).map(x=>field(x?.RemarkCode)||field(x)).filter(Boolean);
   comments.push(...remarks);
   const statusText=[status,condition,...remarks].join(' ').toUpperCase();
   const late=/LATE|PAST DUE|DELINQUEN|WAS .* DAYS PAST DUE/.test(statusText)||historyItems.some(x=>Number(x.code)>=1&&Number(x.code)<=8)||lateCounts.some(n=>Number.isFinite(n)&&n>0);
   const derogatory=/COLLECTION|CHARGE.?OFF|CHARGED OFF|REPOSSESSION|BANKRUPTCY|BANKRUPT|FORECLOSURE/.test(statusText)||historyItems.some(x=>x.code==='9');
   const negative=late||derogatory;
   a.accountName[bureau]=row.name;
   a.accountNumber[bureau]=row.number;
   if(row.balance!=='')a.balanceAmount[bureau]={amount:row.balance,currency:'USD'};
   a.dateOpened[bureau]=row.opened;
   a.dateClosed[bureau]=dateOnly(t.dateClosed);
   a.accountOpen[bureau]=open;
   a.accountCondition[bureau]=condition||open;
   a.accountStatus[bureau]=status;
   a.isNegative[bureau]=negative?'negative':'positive';
   a.highBalance[bureau]=txt(t.highBalance);
   a.monthlyPayment[bureau]=txt(gt.monthlyPayment||t.monthlyPayment);
   a.creditLimit[bureau]=txt(field(gt.CreditLimit)||t.creditLimit);
   a.comments[bureau]=[...new Set(comments)].map(description=>({description}));
  }
  return a;
 });
 const negative=accounts.filter(a=>Object.values(a.isNegative).includes('negative'));
 const positiveOpen=accounts.filter(a=>Object.values(a.isNegative).every(v=>v!=='negative')&&Object.values(a.accountOpen).includes('OPEN'));
 const negativeOpen=negative.filter(a=>Object.values(a.accountOpen).includes('OPEN'));
 const negativeClosed=negative.filter(a=>Object.values(a.accountOpen).includes('CLOSED'));
 const negativeMixed=negative.filter(a=>Object.values(a.accountOpen).includes('OPEN')&&Object.values(a.accountOpen).includes('CLOSED'));
 const publicRecords=arr(root.PulblicRecordPartition).flatMap(p=>arr(p?.PublicRecord)).filter(Boolean);
 const publicRecordGroups=[];
 for(const p of publicRecords){
  const bureau=bureauCode(p)||BUREAU[txt(p.bureau).toUpperCase()];
  if(!bureau)continue;
  const type=field(p.Type)||'Public record';
  const chapter=(type.match(/CHAPTER\s*(\d+[A-Z]?)/i)||[])[1]||'';
  const disposition=/DISCHARGED/i.test(type)?'Discharged':/DISMISSED/i.test(type)?'Dismissed':'';
  const description=[type,chapter?'Chapter '+chapter:'',disposition].filter(Boolean).join(' · ');
  const number=txt(p.referenceNumber),filed=dateOnly(p.dateFiled),court=txt(p.courtName)||type;
  let group=publicRecordGroups.find(g=>{
   if(g[bureau])return false;
   const prior=Object.values(g).find(Boolean);
   if(!prior)return false;
   const sameDate=prior.dateOpened?.[Object.keys(prior.dateOpened)[0]]===filed;
   const sameType=normalizeName(Object.values(prior.accountStatus||{})[0])===normalizeName(description);
   const priorNumber=txt(Object.values(prior.accountNumber||{})[0]).replace(/[^A-Z0-9]/g,'');
   const nextNumber=number.replace(/[^A-Z0-9]/g,'');
   return !!((priorNumber&&nextNumber&&priorNumber===nextNumber)||(sameDate&&sameType));
  });
  if(!group){group={};publicRecordGroups.push(group);}
  const a=group[bureau]||make();
  a.accountName[bureau]=court;
  a.accountNumber[bureau]=number;
  const liability=txt(p.Bankruptcy?.liabilityAmount||p.LegalItem?.balance);
  if(liability&&liability!=='-1')a.balanceAmount[bureau]={amount:liability,currency:'USD'};
  a.dateOpened[bureau]=filed;
  a.dateClosed[bureau]=dateOnly(p.Bankruptcy?.dateResolved);
  a.accountOpen[bureau]='CLOSED';
  a.accountCondition[bureau]='CLOSED';
  a.accountStatus[bureau]=description;
  a.isNegative[bureau]='negative';
  a.comments[bureau]=[{description}];
  group[bureau]=a;
 }
 const normalizedPublicRecords=publicRecordGroups.map(group=>{
  const combined=make();
  for(const record of Object.values(group))for(const key of Object.keys(combined))Object.assign(combined[key],record[key]||{});
  return combined;
 });
 const borrowerNames=arr(root.Borrower?.BorrowerName);
 const primary=borrowerNames.find(x=>field(x?.NameType)==='Primary'||txt(x?.NameType?.symbol)==='1')||borrowerNames[0]||{};
 const name=primary.Name||{};
 const inquiries=arr(root.InquiryPartition).flatMap(p=>arr(p?.Inquiry)).filter(Boolean).map(x=>({
  provider:bureauCode(x)||BUREAU[txt(x.bureau).toUpperCase()]||'',
  reportedDate:dateOnly(x.inquiryDate),
  type:/HARD/i.test(field(x.inquiryType))?'HARD':field(x.inquiryType),
  contactInformation:{contactName:txt(x.subscriberName)},
  bureauName:txt(x.bureau)
 }));
 const payloadData=payload?.data||payload?.result||payload;
 const scoreDates=arr(payloadData?.BundleComponents?.BundleComponent)
  .map(x=>txt(x?.CreditScoreType?.Source?.InquiryDate))
  .filter(x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(x)))
  .sort();
 const sourceDates=arr(root.Sources?.Source).map(x=>txt(x.InquiryDate)).filter(x=>/^\d{4}-\d{2}-\d{2}/.test(x)).sort();
 const reportDate=scoreDates[scoreDates.length-1]||sourceDates[sourceDates.length-1]||'';
 const allNegative=[...negativeOpen.filter(a=>!negativeMixed.includes(a)),...negativeClosed.filter(a=>!negativeMixed.includes(a)),...negativeMixed,...normalizedPublicRecords];
 return {
  finalAccountDetails:{negative:{open:negativeOpen.filter(a=>!negativeMixed.includes(a)),closed:[...negativeClosed.filter(a=>!negativeMixed.includes(a)),...normalizedPublicRecords],mixed:negativeMixed},positive:{open:positiveOpen}},
  allInquiries:inquiries,
  consumerName:[name.first,name.middle,name.last].map(txt).filter(Boolean).join(' '),
  ReportDate:reportDate,
  creditReportId:txt((payload?.url||payload?.requestUrl||'').match?.(/\/3bs\/([^/?]+)/)?.[1])||null,
  borrower:root.Borrower||{},
  smartCreditMetadata:{source:'SmartCredit',reportType:'Three-bureau',tradelineCount:groups.length,negativeTradelineCount:negative.length,publicRecordCount:normalizedPublicRecords.length,inquiryCount:inquiries.length,bureauCounts:{EFX:groups.filter(g=>!!g.EFX).length,EXP:groups.filter(g=>!!g.EXP).length,TU:groups.filter(g=>!!g.TU).length},hasBureauSpecificData:true}
 };
};
const isUrl=v=>{
 try{const u=new URL(String(v?.url||v||''),PAGE.location.href);return u.hostname==='api.smartcredit.com'&&/^\/v1\/credit\/3bs\/[^/]+\/?$/.test(u.pathname);}
 catch(_){return /api\.smartcredit\.com\/v1\/credit\/3bs\/[^/?]+/.test(String(v?.url||v||''));}
};
const install=cb=>{
 if(!HOST||typeof cb!=='function'||PAGE.__SANA_SMARTCREDIT_CAPTURE_INSTALLED__)return;
 PAGE.__SANA_SMARTCREDIT_CAPTURE_INSTALLED__=true;
 const stats=PAGE.__SANA_SMARTCREDIT_CAPTURE_STATUS__={host:PAGE.location.hostname,installedAt:Date.now(),fetchHooked:false,xhrHooked:false,matchedRequests:0,capturedReports:0,lastError:null};
 const receive=(payload,url)=>{
  try{const n=normalize(payload);if(!n)return; n.creditReportId=n.creditReportId||((String(url||'').match(/\/3bs\/([^/?]+)/)||[])[1]||null);stats.capturedReports++;stats.lastCaptureAt=Date.now();stats.tradeCount=n.smartCreditMetadata.tradelineCount;stats.negativeTradeCount=n.smartCreditMetadata.negativeTradelineCount;stats.publicRecordCount=n.smartCreditMetadata.publicRecordCount;cb(n);}
  catch(e){stats.lastError=String(e?.message||e);}
 };
 const fetch0=PAGE.fetch;
 if(typeof fetch0==='function'){
  PAGE.fetch=function(...args){const url=args[0]?.url||args[0]||'',match=isUrl(args[0]);if(match)stats.matchedRequests++;return fetch0.apply(this,args).then(r=>{if(match&&r.ok){try{r.clone().json().then(p=>receive(p,url)).catch(e=>{stats.lastError=String(e?.message||e);});}catch(e){stats.lastError=String(e?.message||e);}}return r;});};
  stats.fetchHooked=true;
 }
 const XHR=PAGE.XMLHttpRequest;
 if(XHR?.prototype){
  const open0=XHR.prototype.open,send0=XHR.prototype.send;
  XHR.prototype.open=function(m,u,...rest){this.__sanaSmartCreditUrl=String(u||'');return open0.call(this,m,u,...rest);};
  XHR.prototype.send=function(body){const url=this.__sanaSmartCreditUrl;if(isUrl(url)){stats.matchedRequests++;this.addEventListener('load',()=>{if(this.status>=200&&this.status<300){try{receive(this.responseType==='json'?this.response:JSON.parse(this.responseText),url);}catch(e){stats.lastError=String(e?.message||e);}}});}return send0.call(this,body);};
  stats.xhrHooked=true;
 }
};
PAGE.SanaAccurateSmartCreditAdapter={install,normalize};
})();