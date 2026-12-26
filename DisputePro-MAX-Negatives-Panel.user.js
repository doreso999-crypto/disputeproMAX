// ==UserScript==
// @name         Catapult — Credit Report Assistant
// @namespace    doreso999-crypto
// @version      2.0.123
// @description  Displays authenticated SmartCredit, MyFreeScoreNow, and IdentityIQ credit reports.
// @match        https://*.myfreescorenow.com/*
// @match        https://myfreescorenow.com/*
// @match        https://*.identityiq.com/*
// @match        https://identityiq.com/*
// @match        https://*.smartcredit.com/*
// @match        https://smartcredit.com/*
// @match        https://*.myscoreiq.com/*
// @match        https://myscoreiq.com/*
// @run-at       document-start
// @inject-into  page
// @resource     collectionAgencyDB https://raw.githubusercontent.com/doreso999-crypto/disputeproMAX/main/data/collection-agencies.json
// @grant        GM_getResourceText
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        unsafeWindow
// ==/UserScript==

/* Bundled adapters: inline execution avoids external @require loading failures. */
/* Sana Accurate — MyFreeScoreNow adapter
 * Captures the authenticated report response from the active MFSN session.
 * No account IDs or session credentials are hardcoded.
 */
(() => {
  'use strict';
  const HOST = location.hostname === 'myfreescorenow.com' || location.hostname.endsWith('.myfreescorenow.com');
  const isReportUrl = value => {
    const url = String(value || '');
    return url.includes('api.myfreescorenow.com') && url.includes('/api/member/equifax/credit-report');
  };
  const valid = data => !!data?.finalAccountDetails && Array.isArray(data.allInquiries);
  const withConsumerName = data => {
    const primary = data?.BorrowerName?.Primary || data?.borrowerName?.Primary || {};
    const name = [primary.EFX, primary.EXP, primary.TU].find(value => typeof value === 'string' && value.trim());
    return name ? { ...data, consumerName: name.trim() } : data;
  };
  const install = onReport => {
    if (!HOST || typeof onReport !== 'function' || window.__SANA_MFSN_CAPTURE_INSTALLED__) return;
    window.__SANA_MFSN_CAPTURE_INSTALLED__ = true;
    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') window.fetch = function(...args) {
      const url = args[0]?.url || args[0] || '';
      return originalFetch.apply(this, args).then(response => {
        if (isReportUrl(url) && response.ok) {
          try { response.clone().json().then(parsed => { const data = parsed?.data || parsed; if (valid(data)) onReport(withConsumerName(data), parsed); }).catch(() => {}); } catch (_) {}
        }
        return response;
      });
    };
    const originalOpen = XMLHttpRequest.prototype.open, originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
      this.__sanaMfsnUrl = String(url || '');
      return originalOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function(body) {
      if (isReportUrl(this.__sanaMfsnUrl)) this.addEventListener('load', () => {
        if (this.status >= 200 && this.status < 300) {
          try {
            const payload = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
            const data = payload?.data || payload;
            if (valid(data)) onReport(withConsumerName(data), payload);
          } catch (_) {}
        }
      });
      return originalSend.call(this, body);
    };
  };
  window.SanaAccurateMFSNAdapter = { install, valid };
})();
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
 const publicRecords=arr(root.PublicRecordPartition||root.PulblicRecordPartition).flatMap(p=>arr(p?.PublicRecord)).filter(Boolean);
 const publicRecordGroups=[];
 for(const p of publicRecords){
  const bureau=bureauCode(p)||BUREAU[txt(p.bureau).toUpperCase()];
  if(!bureau)continue;
  const type=field(p.Type)||'Public record';
  const chapter=(type.match(/CHAPTER\s*(\d+[A-Z]?)/i)||[])[1]||'';
  const status=field(p.Status)||'';
  const disposition=/DISCHARGED/i.test(status)?'Discharged':/DISMISSED/i.test(status)?'Dismissed':status;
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
  a.accountStatus[bureau]=status||'Status not provided';
  a.isNegative[bureau]='negative';
  a.comments[bureau]=[{description}];
  group[bureau]=a;
 }
 const normalizedPublicRecords=publicRecordGroups.map(group=>{
  const combined=make();
  for(const record of Object.values(group))for(const key of Object.keys(combined))Object.assign(combined[key],record[key]||{});
  combined.isPublicRecord=true;
  combined.publicRecordType='Public Record';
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
 const reportDate=scoreDates[scoreDates.length-1]||'';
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
  try{const n=normalize(payload);if(!n)return; n.creditReportId=n.creditReportId||((String(url||'').match(/\/3bs\/([^/?]+)/)||[])[1]||null);stats.capturedReports++;stats.lastCaptureAt=Date.now();stats.tradeCount=n.smartCreditMetadata.tradelineCount;stats.negativeTradeCount=n.smartCreditMetadata.negativeTradelineCount;stats.publicRecordCount=n.smartCreditMetadata.publicRecordCount;cb(n,payload,url);}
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
/* Sana Accurate — MyScoreIQ adapter
 * Captures the authenticated CSID report JSONP response and normalizes its single-bureau data.
 */
(() => {
  'use strict';
  const PAGE=typeof unsafeWindow!=='undefined'?unsafeWindow:window;
  const HOST=PAGE.location.hostname==='myscoreiq.com'||PAGE.location.hostname.endsWith('.myscoreiq.com');
  const BUREAU={TU:'TU',TUC:'TU',TRANSUNION:'TU',EXP:'EXP',EXPERIAN:'EXP',EQF:'EFX',EFX:'EFX',EQUIFAX:'EFX'};
  const txt=v=>v==null?'':String(v).trim();
  const arr=v=>Array.isArray(v)?v:v==null?[]:[v];
  const dateOnly=v=>{const m=txt(v).match(/^(\d{4}-\d{2}-\d{2})/);return m?m[1]:txt(v);};
  const make=()=>({accountName:{},accountNumber:{},balanceAmount:{},dateOpened:{},dateClosed:{},accountOpen:{},accountCondition:{},accountStatus:{},isNegative:{},comments:{},highBalance:{},monthlyPayment:{},creditLimit:{}});
  const normalize=payload=>{
    let candidates=arr(payload);
    if(payload&&typeof payload==='object'&&!Array.isArray(payload))candidates=[payload];
    const root=candidates.map(x=>x?.data?.[0]||x?.data||x?.result?.data?.[0]||x?.result||x).find(x=>x&&Array.isArray(x.accounts));
    if(!root)return null;
    const bureauRaw=txt(root.bureau).toUpperCase(),bureau=BUREAU[bureauRaw]||BUREAU[bureauRaw.slice(0,3)];
    if(!bureau)return null;
    const accounts=arr(root.accounts).filter(a=>a&&a.type_definition_flags?.is_trade!==false);
    const normalized=accounts.map(raw=>{
      const a=make(),flags=raw.type_definition_flags||{},status=txt(raw.payment_status)||'Unknown';
      const statusClass=txt(raw.payment_status_class).toUpperCase();
      const comments=arr(raw.comments).map(x=>txt(x?.comment_text||x?.description||x)).filter(Boolean);
      const history=arr(raw.payment_histories).flatMap(year=>{
        const y=txt(year?.calendar_year);
        return Object.entries(year||{}).filter(([k,v])=>k!=='calendar_year'&&txt(v)).map(([month,v])=>({month,year:y,code:txt(v)}));
      });
      const lateHistory=history.filter(x=>/LATE|DELINQUENT|COLLECTION|CHARGE.?OFF|REPO|FORECLOSURE/i.test(x.code));
      const negative=txt(flags.historical_derogatory).toLowerCase()==='negative'||/DELINQUENT|LATE|COLLECTION|CHARGE.?OFF|CHARGED OFF|DEROGATORY|REPOSSESSION|BANKRUPTCY|FORECLOSURE|PAST DUE/i.test(status+' '+comments.join(' '))||lateHistory.length>0||Number(raw.past_due_amount)>0;
      const openClosed=txt(flags.account_status||raw.account_status).toUpperCase();
      a.accountName[bureau]=txt(raw.name)||'Unnamed account';
      a.accountNumber[bureau]=txt(raw.number);
      if(raw.balance!=null&&txt(raw.balance)!=='')a.balanceAmount[bureau]={amount:txt(raw.balance),currency:'USD'};
      a.dateOpened[bureau]=dateOnly(raw.date_opened);
      a.dateClosed[bureau]=dateOnly(raw.date_closed);
      a.accountOpen[bureau]=/OPEN/.test(openClosed)?'OPEN':/CLOSED/.test(openClosed)?'CLOSED':'';
      a.accountCondition[bureau]=txt(raw.classification)||txt(raw.type);
      a.accountStatus[bureau]=status;
      a.isNegative[bureau]=negative?'negative':'positive';
      a.highBalance[bureau]=txt(raw.high_balance);
      a.monthlyPayment[bureau]=txt(raw.monthly_payment);
      a.creditLimit[bureau]=txt(raw.limit);
      const historyComments=lateHistory.map(x=>'Historical payment status: '+x.code+' ('+x.month+' '+x.year+')');
      a.comments[bureau]=[...new Set([...comments,...historyComments])].map(description=>({description}));
      return a;
    });
    const negative=normalized.filter(a=>Object.values(a.isNegative).includes('negative'));
    const positiveOpen=normalized.filter(a=>Object.values(a.isNegative).every(v=>v!=='negative')&&Object.values(a.accountOpen).includes('OPEN'));
    const negativeOpen=negative.filter(a=>Object.values(a.accountOpen).includes('OPEN'));
    const negativeClosed=negative.filter(a=>Object.values(a.accountOpen).includes('CLOSED'));
    const negativeMixed=negative.filter(a=>Object.values(a.accountOpen).includes('OPEN')&&Object.values(a.accountOpen).includes('CLOSED'));
    const inquiries=arr(root.inquiries).map(x=>({
      provider:bureau,reportedDate:dateOnly(x?.date_of_inquiry),
      type:/HARD|CREDIT/i.test(txt(x?.company_type))?'HARD':'',
      contactInformation:{contactName:txt(x?.company_name)||'Unknown inquiry'},
      bureauName:txt(root.bureau),subscriberNumber:'',industry:txt(x?.company_type)
    })).filter(x=>x.reportedDate);
    const publicRecords=arr(root.public_records).map(p=>{
      const a=make(),type=txt(p?.record_type||p?.type)||'Public record';
      a.isPublicRecord=true;
      a.publicRecordType=type;
      const status=txt(p?.status||p?.disposition||p?.result||p?.status_description);
      const description=[type].filter(Boolean).join(' · ');
      a.accountName[bureau]=txt(p?.court)||type;
      a.accountNumber[bureau]=txt(p?.reference_number);
      a.dateOpened[bureau]=dateOnly(p?.filed_date);
      a.dateClosed[bureau]=dateOnly(p?.status_date);
      a.accountOpen[bureau]='CLOSED';a.accountCondition[bureau]='CLOSED';
      a.accountStatus[bureau]=status||'Status not provided';a.isNegative[bureau]='negative';
      a.comments[bureau]=[{description}];
      return a;
    });
    const name=arr(root.names).find(x=>/PRIMARY/i.test(txt(x?.type||x?.name_type)))||arr(root.names)[0]||{};
    const consumerName=[name.first_name,name.middle_name,name.last_name].map(txt).filter(Boolean).join(' ');
    return {
      finalAccountDetails:{negative:{open:negativeOpen.filter(a=>!negativeMixed.includes(a)),closed:[...negativeClosed.filter(a=>!negativeMixed.includes(a)),...publicRecords],mixed:negativeMixed},positive:{open:positiveOpen}},
      allInquiries:inquiries,consumerName,ReportDate:dateOnly(root.report_date),
      myScoreIQMetadata:{source:'MyScoreIQ',bureau,tradelineCount:normalized.length,negativeTradelineCount:negative.length,publicRecordCount:publicRecords.length,inquiryCount:inquiries.length}
    };
  };
  const isReportScript=node=>{
    if(!node||node.nodeType!==1||String(node.tagName).toUpperCase()!=='SCRIPT')return false;
    const src=String(node.src||node.getAttribute?.('src')||'');
    // CSID has used more than one report host/path. Match the report JSONP
    // endpoint broadly; the callback query parameter is validated separately.
    return /csid\.co/i.test(src)&&/report-raw/i.test(src);
  };
  const install=cb=>{
    if(!HOST||typeof cb!=='function'||PAGE.__SANA_MYSCOREIQ_CAPTURE_INSTALLED__)return;
    PAGE.__SANA_MYSCOREIQ_CAPTURE_INSTALLED__=true;
    let capturedCount=0,callbackWrapped=false,lastCaptureAt=null;
    const receive=payload=>{try{const n=normalize(payload);if(n){capturedCount++;lastCaptureAt=Date.now();PAGE.__SANA_MYSCOREIQ_LAST_CAPTURE_AT__=lastCaptureAt;cb(n,payload);return true;}}catch(e){PAGE.__SANA_MYSCOREIQ_LAST_ERROR__=String(e?.message||e);}return false;};
    const wrapFunction=fn=>{
      if(typeof fn!=='function'||fn.__sanaMyScoreIQWrapped)return fn;
      const wrapper=function(payload){receive(payload);return fn.apply(this,arguments);};
      try{Object.defineProperty(wrapper,'__sanaMyScoreIQWrapped',{value:true});}catch(_){}
      return wrapper;
    };
    const wrapKnownCallback=()=>{
      const integration=PAGE.IMC?.TUI?.Integration;
      if(!integration)return false;
      const current=integration._callback;
      if(typeof current==='function'){
        if(current.__sanaMyScoreIQWrapped){callbackWrapped=true;return true;}
        try{integration._callback=wrapFunction(current);callbackWrapped=integration._callback?.__sanaMyScoreIQWrapped===true;return callbackWrapped;}catch(_){}
      }
      try{
        const descriptor=Object.getOwnPropertyDescriptor(integration,'_callback');
        if(!descriptor||descriptor.configurable){
          let value=current;
          Object.defineProperty(integration,'_callback',{configurable:true,enumerable:descriptor?.enumerable??true,get(){return value;},set(next){value=wrapFunction(next);callbackWrapped=!!value?.__sanaMyScoreIQWrapped;}});
          callbackWrapped=true;return true;
        }
      }catch(_){}
      return false;
    };
    const callbackRetry=PAGE.setInterval(()=>{if(wrapKnownCallback())PAGE.clearInterval(callbackRetry);},25);
    PAGE.addEventListener('load',wrapKnownCallback,{once:true});
    const wrap=node=>{
      const src=String(node?.src||node?.getAttribute?.('src')||'');
      let callback='';try{callback=new URL(src,PAGE.location.href).searchParams.get('callback')||'';}catch(_){}
      if(!callback)return;
      const parts=callback.split('.').filter(Boolean);
      let owner=PAGE;
      for(const part of parts.slice(0,-1))owner=owner?.[part];
      const key=parts[parts.length-1];
      if(!owner||!key)return false;
      const wrapFunction=fn=>{
        if(typeof fn!=='function'||fn.__sanaMyScoreIQWrapped)return fn;
        const wrapper=function(payload){receive(payload);return fn.apply(this,arguments);};
        try{Object.defineProperty(wrapper,'__sanaMyScoreIQWrapped',{value:true});}catch(_){}
        return wrapper;
      };
      const current=owner[key];
      if(typeof current==='function'){
        if(current.__sanaMyScoreIQWrapped)return true;
        try{owner[key]=wrapFunction(current);return owner[key]?.__sanaMyScoreIQWrapped===true;}catch(_){}
      }
      try{
        const descriptor=Object.getOwnPropertyDescriptor(owner,key);
        if(!descriptor||descriptor.configurable){
          let value=current;
          Object.defineProperty(owner,key,{
            configurable:true,enumerable:descriptor?.enumerable??true,
            get(){return value;},
            set(next){value=wrapFunction(next);}
          });
          return true;
        }
      }catch(_){}
      return false;
    };
    const watchScript=node=>{
      if(!isReportScript(node)||node.__sanaMyScoreIQWatch)return;
      try{Object.defineProperty(node,'__sanaMyScoreIQWatch',{value:true});}catch(_){}
      let attempts=0;
      const timer=PAGE.setInterval(()=>{
        attempts++;
        if(wrap(node)||attempts>=10000)PAGE.clearInterval(timer);
      },1);
      wrap(node);
    };
    for(const method of ['appendChild','insertBefore','replaceChild']){
      const original=PAGE.Node.prototype[method];
      if(typeof original!=='function'||original.__sanaMyScoreIQPatched)continue;
      const patched=function(node,...args){watchScript(node);return original.call(this,node,...args);};
      try{Object.defineProperty(patched,'__sanaMyScoreIQPatched',{value:true});}catch(_){}
      PAGE.Node.prototype[method]=patched;
    }
    try{
      const observer=new PAGE.MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(node=>{
        if(isReportScript(node))watchScript(node);
        node.querySelectorAll?.('script').forEach(watchScript);
      })));
      observer.observe(PAGE.document.documentElement,{childList:true,subtree:true});
    }catch(_){}
  };
  PAGE.__SANA_MYSCOREIQ_ADAPTER_STATUS__=()=>({callbackWrapped,capturedCount,lastCaptureAt,lastError:PAGE.__SANA_MYSCOREIQ_LAST_ERROR__||null});
  PAGE.SanaAccurateMyScoreIQAdapter={install,normalize};
})();
/* Sana Accurate — IdentityIQ adapter
 * Captures the live JSONP report callback on member.identityiq.com.
 * Does not use sample report values, pdt IDs, cookies, or session tokens.
 */
(() => {
  'use strict';
  const PAGE = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const HOST = PAGE.location.hostname === 'identityiq.com' || PAGE.location.hostname.endsWith('.identityiq.com');
  const BUREAU = { TU: 'TU', TUC: 'TU', TRANSUNION: 'TU', EQ: 'EFX', EQU: 'EFX', EFX: 'EFX', EQUIFAX: 'EFX', EXP: 'EXP', EX: 'EXP', EXPERIAN: 'EXP' };
  const text = value => {
    if (value == null) return '';
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.map(text).filter(Boolean).join(' ');
    if (typeof value === 'object') return text(value.$ ?? value['#text'] ?? value.value ?? value['@description'] ?? value['@abbreviation'] ?? value.Description ?? value.description ?? '');
    return '';
  };
  const get = (obj, key) => obj && obj[key] != null ? obj[key] : '';
  const readReportHistory = () => {
    try {
      const field = PAGE.document?.getElementById('crReportHistory');
      const entries = JSON.parse(field?.value || field?.getAttribute('value') || '[]');
      if (!Array.isArray(entries)) return [];
      return entries.map(item => {
        const rawDate = String(item?.Date || '').trim();
        const match = rawDate.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
        if (!match) return null;
        const date = match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0');
        return { id: String(item?.Id || ''), report_generate_date: date + ' 00:00:00' };
      }).filter(Boolean);
    } catch (_) { return []; }
  };
  const extractConsumerName = root => {
    const seen = new Set(), stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      const name = node.Name, type = node.NameType;
      if (name && typeof name === 'object' && (!type || /PRIMARY/i.test(text(type['@description'] || type['@abbreviation'] || type['@symbol'])))) {
        const first = text(name['@first'] || name.First);
        const middle = text(name['@middle'] || name.Middle);
        const last = text(name['@last'] || name.Last);
        if (first && last) return [first,middle,last].filter(Boolean).join(' ');
      }
      for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
    }
    return '';
  };
  const asArray = value => value == null ? [] : Array.isArray(value) ? value : [value];
  const normalize = payload => {
    let root = payload;
    if (typeof root === 'string') {
      const raw = root.trim()
        .replace(/^[\w$.]+\s*\(/, '')
        .replace(/\)\s*;?\s*$/, '');
      try { root = JSON.parse(raw); } catch (_) { return null; }
    }
    root = root?.data || root?.result || root;
    const components = asArray(root?.BundleComponents?.BundleComponent);
    if (!components.length) return null;
    const reports = components.map(item => item?.TrueLinkCreditReportType).filter(Boolean);
    const partitions = reports.flatMap(report => asArray(report.TradeLinePartition));
    let rawTradeCount = 0;
    for (const partition of partitions) {
      const trades = asArray(partition?.Tradeline);
      rawTradeCount += trades.length;
    }
    if (!partitions.length && !reports.some(report => report?.PublicRecordPartition || report?.PulblicRecordPartition)) return null;

    const grouped = new Map();
    for (const partition of partitions) {
      const partitionBureau = text(partition?.['@bureau'] || partition?.Bureau);
      const trades = Array.isArray(partition?.Tradeline) ? partition.Tradeline : partition?.Tradeline ? [partition.Tradeline] : [];
      for (const trade of trades) {
        const rawBureau = text(trade?.['@bureau'] || partitionBureau).toUpperCase();
        const bureau = BUREAU[rawBureau] || BUREAU[rawBureau.slice(0, 3)];
        if (!bureau) continue;
        const name = text(trade?.['@creditorName']) || 'Unnamed account';
        const number = text(trade?.['@accountNumber']);
        const opened = text(trade?.['@dateOpened']);
        const type = text(trade?.GrantedTrade?.AccountType);
        const identity = number ? number.replace(/\W/g, '') : [name, opened, type].join('|').toUpperCase();
        if (!grouped.has(identity)) grouped.set(identity, {
          accountName:{}, accountNumber:{}, balanceAmount:{}, dateOpened:{}, accountOpen:{}, accountCondition:{},
          accountStatus:{}, isNegative:{}, comments:{}, dateClosed:{}, highBalance:{}, monthlyPayment:{}, creditLimit:{}
        });
        const account = grouped.get(identity);
        const payStatus = text(trade?.PayStatus) || 'Unknown';
        const condition = text(trade?.AccountCondition);
        const openClosed = text(trade?.OpenClosed);
        const granted = trade?.GrantedTrade || {};
        const worstPayStatus = text(granted.WorstPayStatus);
        const paymentHistory = granted.PayStatusHistory || {};
        const monthlyStatuses = paymentHistory.MonthlyPayStatus;
        const history = Array.isArray(monthlyStatuses) ? monthlyStatuses : monthlyStatuses ? [monthlyStatuses] : [];
        const lateCounts = ['@late30Count', '@late60Count', '@late90Count'].map(key => Number(granted[key] || 0));
        const hasLateCount = lateCounts.some(count => Number.isFinite(count) && count > 0);
        const lateCodeLabels = { '1': '30 days', '2': '60 days', '3': '90 days', '4': '120 days', '5': '150 days', '6': '180 days', '7': '210 days', '8': '240 days', '9': 'Collection/charge-off' };
        let lateHistory = history.map(item => ({ date: text(item && item['@date']), code: text(item && item['@status']).trim() })).filter(item => Object.prototype.hasOwnProperty.call(lateCodeLabels, item.code));
        // Some IdentityIQ responses include only the compact PayStatusHistory.@status
        // string instead of MonthlyPayStatus entries. Preserve those delinquencies too.
        const compactHistory = text(paymentHistory['@status']).replace(/\s+/g, '');
        if (!lateHistory.length && compactHistory) {
          const startDate = text(paymentHistory['@startDate']);
          const start = /^\d{4}-\d{2}-\d{2}$/.test(startDate) ? new Date(startDate + 'T12:00:00Z') : null;
          lateHistory = [...compactHistory].map((code, index) => {
            if (!Object.prototype.hasOwnProperty.call(lateCodeLabels, code)) return null;
            let date = '';
            if (start && !Number.isNaN(start.getTime())) {
              const d = new Date(start);
              d.setUTCMonth(d.getUTCMonth() - index);
              date = d.toISOString().slice(0, 10);
            }
            return { date, code };
          }).filter(Boolean);
        }
        const remarksRaw = trade && trade.Remark != null ? (Array.isArray(trade.Remark) ? trade.Remark : [trade.Remark]) : [];
        const remarks = remarksRaw.map(item => { const code = item && (item.RemarkCode || item.remarkCode) || item; return text(code && (code['@description'] || code['@abbreviation'] || code['@code']) || item && (item['@customRemark'] || item['@description'] || item['$'])); }).filter(Boolean);
        const statusSource = [payStatus, condition, worstPayStatus, ...remarks].join(' ').toUpperCase();
        const negative = /DELINQUENT|LATE|COLLECTION|CHARGE.?OFF|DEROGATORY|REPOSSESSION|BANKRUPTCY|PAST DUE/.test(statusSource) || hasLateCount || lateHistory.length > 0;
        const historyComments = [...new Set(lateHistory.map(item => 'Historical late payment: ' + lateCodeLabels[item.code] + (item.date ? ' (' + item.date + ')' : '')))];
        const negativeComments = [payStatus, condition, worstPayStatus ? 'Worst payment status: ' + worstPayStatus : '', ...remarks, ...historyComments].filter(Boolean);
        const balance = text(trade?.['@currentBalance']);
        account.accountName[bureau] = name;
        account.accountNumber[bureau] = number;
        if (balance !== '') account.balanceAmount[bureau] = { amount: balance, currency: 'USD' };
        account.dateOpened[bureau] = opened;
        account.dateClosed[bureau] = text(trade?.['@dateClosed']);
        account.accountOpen[bureau] = /OPEN/i.test(openClosed) ? 'OPEN' : /CLOSED/i.test(openClosed) ? 'CLOSED' : '';
        account.accountCondition[bureau] = condition;
        account.accountStatus[bureau] = payStatus;
        account.isNegative[bureau] = negative ? 'negative' : 'positive';
        account.highBalance[bureau] = text(trade?.['@highBalance']);
        account.monthlyPayment[bureau] = text(trade?.GrantedTrade?.['@monthlyPayment']);
        account.creditLimit[bureau] = text(trade?.GrantedTrade?.CreditLimit);
        account.comments[bureau] = [...new Set(negativeComments)].map(description => ({ description }));
      }
    }
    const accounts = [...grouped.values()];
    const negative = accounts.filter(a => Object.values(a.isNegative).includes('negative'));
    const positiveOpen = accounts.filter(a => Object.values(a.isNegative).every(v => v !== 'negative') && Object.values(a.accountOpen).includes('OPEN'));
    const negativeOpen = negative.filter(a => Object.values(a.accountOpen).includes('OPEN'));
    const negativeClosed = negative.filter(a => Object.values(a.accountOpen).includes('CLOSED'));
    const negativeMixed = negative.filter(a => Object.values(a.accountOpen).includes('OPEN') && Object.values(a.accountOpen).includes('CLOSED'));
    const inquiryPartitions = reports.flatMap(report => {
      return asArray(report?.InquiryPartition);
    });
    const inquiries = inquiryPartitions.flatMap(partition => {
      const value = partition?.Inquiry;
      return asArray(value).filter(Boolean).map(item => {
        const sourceBureau = item?.Source?.Bureau || {};
        const rawBureau = text(item?.['@bureau'] || sourceBureau['@symbol'] || sourceBureau['@description'] || sourceBureau['@abbreviation']).toUpperCase();
        const provider = BUREAU[rawBureau] || BUREAU[rawBureau.slice(0, 3)] || '';
        const inquiryType = text(item?.['@inquiryType']);
        return {
          provider,
          reportedDate: text(item?.['@inquiryDate']) || text(item?.Source?.InquiryDate?.$),
          type: /HARD|^I$/i.test(inquiryType) ? 'HARD' : inquiryType,
          contactInformation: { contactName: text(item?.['@subscriberName']) || 'Unknown inquiry' },
          bureauName: text(item?.['@bureau']) || text(sourceBureau['@description']),
          subscriberNumber: text(item?.['@subscriberNumber']),
          industry: text(item?.IndustryCode?.['@description'] || item?.IndustryCode?.['@abbreviation'])
        };
      });
    }).filter(item => item.provider && item.reportedDate);
    // IdentityIQ exposes actual public records under PublicRecordPartition.
    // Normalize bankruptcy entries into the same account shape used by the panel.
    const publicRecords = reports.flatMap(report => {
      const rawPartitions = report?.PublicRecordPartition ?? report?.PulblicRecordPartition;
      const partitions = asArray(rawPartitions);
      return partitions.flatMap(partition => {
        const rawRecords = partition?.PublicRecord;
        const records = asArray(rawRecords);
        return records.map(record => {
          const sourceBureau = record?.Source?.Bureau || {};
          const rawBureau = text(record?.['@bureau'] || sourceBureau['@symbol'] || sourceBureau['@description'] || sourceBureau['@abbreviation']).toUpperCase();
          const bureau = BUREAU[rawBureau] || BUREAU[rawBureau.slice(0, 3)];
          if (!bureau) return null;
          const type = text(record?.Type);
          const recordClass = text(record?.Classification);
          if (!/BANKRUPT|CHAPTER\s*\d/i.test(type + ' ' + recordClass)) return null;
          const status = text(record?.Status);
          const chapter = (type.match(/CHAPTER\s*(\d+[A-Z]?)/i) || [])[1] || '';
          const chapterLabel = chapter ? 'Chapter ' + chapter + ' Bankruptcy' : (type || 'Bankruptcy');
          const court = text(record?.['@courtName']) || 'Bankruptcy';
          const account = {
            accountName:{}, accountNumber:{}, balanceAmount:{}, dateOpened:{}, accountOpen:{},
            accountCondition:{}, accountStatus:{}, isNegative:{}, comments:{}, dateClosed:{},
            highBalance:{}, monthlyPayment:{}, creditLimit:{}, isPublicRecord:true,
            publicRecordType:'Bankruptcy'
          };
          account.accountName[bureau] = court;
          account.accountNumber[bureau] = text(record?.['@referenceNumber']);
          account.dateOpened[bureau] = text(record?.['@dateFiled']);
          account.dateClosed[bureau] = text(record?.Bankruptcy?.['@dateResolved']);
          account.accountOpen[bureau] = 'CLOSED';
          account.accountCondition[bureau] = 'CLOSED';
          account.accountStatus[bureau] = status || 'Status not provided';
          account.isNegative[bureau] = 'negative';
          account.comments[bureau] = [{description:chapterLabel + (recordClass ? ' · ' + recordClass : '')}];
          return account;
        }).filter(Boolean);
      });
    });
    const reportHistory = readReportHistory();
    return {
      finalAccountDetails: {
        negative: { open: negativeOpen.filter(a => !negativeMixed.includes(a)), closed: [...negativeClosed.filter(a => !negativeMixed.includes(a)), ...publicRecords], mixed: negativeMixed },
        positive: { open: positiveOpen }
      },
      allInquiries: inquiries,
      consumerName: extractConsumerName(root),
      pullHistroy: reportHistory,
      idiqMetadata: { source: 'IdentityIQ', inquiryDetailsAvailable: inquiries.length > 0, publicRecordsAvailable: publicRecords.length > 0, publicRecordCount: publicRecords.length,
        captureDiagnostics: { componentCount: components.length, reportComponentCount: reports.length, partitionCount: partitions.length, publicRecordCount: publicRecords.length, inquiryPartitionCount: inquiryPartitions.length, inquiryCount: inquiries.length,
          rawTradeCount, normalizedAccountGroups: accounts.length, negativeAccountGroups: negative.length,
          reportHistoryCount: reportHistory.length, hasPreviousReport: reportHistory.length > 1,
          negativeBureauRows: negative.reduce((sum, account) => sum + Object.values(account.isNegative).filter(value => value === 'negative').length, 0) } }
    };
  };
  const install = onReport => {
    if (!HOST || typeof onReport !== 'function' || PAGE.__SANA_IDIQ_CAPTURE_INSTALLED__) return;
    PAGE.__SANA_IDIQ_CAPTURE_INSTALLED__ = true;
    let wrappedCallback = null;
    let capturedCount = 0;
    let lastCaptureSummary = null;

    const receive = payload => {
      try {
        const normalized = normalize(payload);
        if (normalized) {
          capturedCount++;
          lastCaptureSummary = normalized.idiqMetadata?.captureDiagnostics || null;
          PAGE.__SANA_IDIQ_LAST_CAPTURE_AT__ = Date.now();
          onReport(normalized,payload);
          return true;
        }
      } catch (_) {}
      return false;
    };

    // Wrap the page's real JSONP callback after IdentityIQ defines it.
    // This avoids replacing the site's callback or relying on a fixed sample account.
    const wrapCallback = () => {
      const current = PAGE.JSON_CALLBACK;
      if (typeof current !== 'function' || current.__sanaIdiqWrapped) return false;
      const wrapper = function(payload) {
        receive(payload);
        return current.apply(this, arguments);
      };
      try { Object.defineProperty(wrapper, '__sanaIdiqWrapped', { value: true }); } catch (_) { wrapper.__sanaIdiqWrapped = true; }
      try {
        PAGE.JSON_CALLBACK = wrapper;
        wrappedCallback = wrapper;
        return PAGE.JSON_CALLBACK === wrapper;
      } catch (_) { return false; }
    };

    // The report is requested as a cross-origin script. Wrap the callback
    // immediately before that script is inserted, so its response is caught.
    const isReportScript = node => {
      if (!node || node.nodeType !== 1 || String(node.tagName).toUpperCase() !== 'SCRIPT') return false;
      const src = String(node.src || node.getAttribute?.('src') || '');
      return /consumerconnect\.tui\.transunion\.com\/dsply\.aspx/i.test(src) &&
        /CC2IDENTITYIQ_GENERIC_JSON/i.test(src);
    };
    const patchInsertion = (method) => {
      const original = PAGE.Node.prototype[method];
      if (typeof original !== 'function' || original.__sanaIdiqPatched) return;
      const patched = function(node, ...args) {
        if (isReportScript(node)) wrapCallback();
        return original.call(this, node, ...args);
      };
      try { Object.defineProperty(patched, '__sanaIdiqPatched', { value: true }); } catch (_) {}
      PAGE.Node.prototype[method] = patched;
    };
    patchInsertion('appendChild');
    patchInsertion('insertBefore');
    patchInsertion('replaceChild');

    // Some page builds define the JSONP callback after document-start.
    // Retry briefly until it exists; script-insertion hooks handle later refreshes.
    const retry = PAGE.setInterval(() => {
      if (wrapCallback()) PAGE.clearInterval(retry);
    }, 25);
    PAGE.addEventListener('load', wrapCallback, { once: true });

    PAGE.__SANA_IDIQ_ADAPTER_STATUS__ = () => ({
      callbackWrapped: !!wrappedCallback,
      capturedCount,
      lastCaptureAt: PAGE.__SANA_IDIQ_LAST_CAPTURE_AT__ || null,
      lastCaptureSummary
    });
  };
  PAGE.SanaAccurateIDIQAdapter = { install, normalize };
})();
(() => {
  'use strict';
  if (window.__SANA_ACCURATE_PANEL__) return;
  window.__SANA_ACCURATE_PANEL__ = true;

  const IS_MFSN_HOST=location.hostname==='myfreescorenow.com'||location.hostname.endsWith('.myfreescorenow.com');
  const IS_IDIQ_HOST=location.hostname==='identityiq.com'||location.hostname.endsWith('.identityiq.com');
  const IS_SMARTCREDIT_HOST=location.hostname==='smartcredit.com'||location.hostname.endsWith('.smartcredit.com');
  const IS_MYSCOREIQ_HOST=location.hostname==='myscoreiq.com'||location.hostname.endsWith('.myscoreiq.com');
  const BRIDGE_KEYS={mfsn:'sana_accurate_mfsn_report_v1',idiq:'sana_accurate_idiq_report_v1',smartcredit:'sana_accurate_smartcredit_report_v2',myscoreiq:'sana_accurate_myscoreiq_report_v1'};
  const reportSubscribers=new Set();
  function saveReport(source,data,rawPayload){
    try{
      const valid=!!data?.finalAccountDetails&&Array.isArray(data.allInquiries);
      if(!valid)return;
      {
        const details=data.finalAccountDetails;
        const groups=[
          ...(details.positive?.open||[]),
          ...(details.positive?.closed||[]),
          ...(details.positive?.mixed||[]),
          ...(details.negative?.open||[]),
          ...(details.negative?.closed||[]),
          ...(details.negative?.mixed||[])
        ];
        const seen=new Set();
        const isExplicitNegativeComment=value=>{
          const comment=String(value?.description||value?.comment_text||value?.code||value||'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
          return /\bINCLUDED IN (?:OR )?DISCHARGED THROUGH BANKRUPTCY\b|\bDEBT INCLUDED IN (?:OR )?DISCHARGED THROUGH BANKRUPTCY\b|\bINCLUDED IN BANKRUPTCY\b|\bDISCHARGED THROUGH BANKRUPTCY\b|\bCHAPTER\s*[7-9]\s+BANKRUPTCY\b/.test(comment);
        };
        for(const account of groups){
          if(!account||seen.has(account))continue;
          seen.add(account);
          for(const bureau of ['EFX','EXP','TU']){
            const comments=Array.isArray(account.comments?.[bureau])?account.comments[bureau]:[];
            const historyValues=[];
            const collectHistory=value=>{
              if(value==null)return;
              if(typeof value==='string'||typeof value==='number'){historyValues.push(String(value));return;}
              if(Array.isArray(value)){value.forEach(collectHistory);return;}
              if(typeof value==='object')Object.values(value).forEach(collectHistory);
            };
            collectHistory(account.paymentHistory?.[bureau]);
            const negativeEvidence=[...comments.map(item=>String(item?.description||item?.code||item||'')),...historyValues].join(' ').toUpperCase().replace(/[_-]+/g,' ');
            const hasLastDelinquency=source==='mfsn'&&comments.some(item=>/LAST\s+REPORTED\s+DELINQUENC(?:Y|IES)/i.test(String(item?.description||item?.code||item||'')));
            const hasDerogatoryEvidence=/COLLECTION|CHARGE.?OFF|CHARGED OFF|REPOSSESSION|BANKRUPTCY|BANKRUPT|FORECLOSURE|UNPAID BALANCE REPORTED AS A LOSS BY CREDIT GRANTOR|REPORTED AS A LOSS BY CREDIT GRANTOR/.test(negativeEvidence);
            if(hasLastDelinquency||hasDerogatoryEvidence||comments.some(isExplicitNegativeComment)){
              account.isNegative=account.isNegative||{};
              account.isNegative[bureau]='negative';
            }
          }
        }
        const all=[...seen];
        const negative=all.filter(account=>Object.values(account.isNegative||{}).some(value=>String(value).toLowerCase()==='negative'));
        const positive=all.filter(account=>!Object.values(account.isNegative||{}).some(value=>String(value).toLowerCase()==='negative'));
        const open=account=>Object.values(account.accountOpen||{}).map(value=>String(value).toUpperCase());
        details.negative={
          open:negative.filter(account=>open(account).includes('OPEN')&&!open(account).includes('CLOSED')),
          closed:negative.filter(account=>open(account).includes('CLOSED')&&!open(account).includes('OPEN')),
          mixed:negative.filter(account=>open(account).includes('OPEN')&&open(account).includes('CLOSED'))
        };
        details.positive={...(details.positive||{}),open:positive.filter(account=>open(account).includes('OPEN')&&!open(account).includes('CLOSED')),closed:positive.filter(account=>open(account).includes('CLOSED')&&!open(account).includes('OPEN')),mixed:positive.filter(account=>open(account).includes('OPEN')&&open(account).includes('CLOSED'))};
      }
      const capturedAt=Date.now();
      if(rawPayload!==undefined){
        window.__SANA_ACCURATE_RAW_RESPONSES__=window.__SANA_ACCURATE_RAW_RESPONSES__||{};
        const rawRecord={source,payload:rawPayload,capturedAt,expiresAt:capturedAt+(30*60*1000)};
        window.__SANA_ACCURATE_RAW_RESPONSES__[source]=rawRecord;
        try{Promise.resolve(GM_setValue('sana_accurate_raw_report_'+source+'_v1',rawRecord)).catch(()=>{});Promise.resolve(GM_setValue('sana_accurate_raw_report_v1',rawRecord)).catch(()=>{});}catch(_){}
      }
      const snapshot={source,data,capturedAt};
      window.__SANA_ACCURATE_LATEST_REPORTS__=window.__SANA_ACCURATE_LATEST_REPORTS__||{};
      window.__SANA_ACCURATE_LATEST_REPORTS__[source]=snapshot;
      const key=BRIDGE_KEYS[source];
      try{Promise.resolve(GM_setValue(key,snapshot)).catch(()=>{});}catch(_){}
      reportSubscribers.forEach(fn=>{try{fn(snapshot);}catch(_){}});
    }catch(_){}
  }
  window.SanaAccurateMFSNAdapter?.install((data,raw)=>saveReport('mfsn',data,raw));
  (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window).SanaAccurateSmartCreditAdapter?.install((data,raw)=>saveReport('smartcredit',data,raw));
  (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window).SanaAccurateIDIQAdapter?.install((data,raw)=>saveReport('idiq',data,raw));
  (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window).SanaAccurateMyScoreIQAdapter?.install((data,raw)=>saveReport('myscoreiq',data,raw));
  function boot(){
  /* Create launcher before any other UI initialization so later errors cannot prevent it from appearing. */
  const launcher=document.createElement('button');
  launcher.id='dpmax-launcher';launcher.type='button';
  launcher.setAttribute('aria-label','Open DisputeProMAX');
  launcher.style.cssText='all:initial!important;position:fixed!important;right:22px!important;bottom:22px!important;z-index:2147483647!important;display:flex!important;align-items:center!important;justify-content:center!important;width:112px!important;height:112px!important;min-width:112px!important;min-height:112px!important;box-sizing:border-box!important;padding:8px!important;border:2px solid #8ba6bd!important;border-radius:62.5%!important;background:#202832!important;color:#f1f5f9!important;box-shadow:0 5px 18px #0008!important;cursor:pointer!important;pointer-events:auto!important;opacity:1!important;visibility:visible!important;font:800 14px/1.2 system-ui,sans-serif!important;letter-spacing:.04em!important;text-align:center!important;';
  (document.body||document.documentElement).appendChild(launcher);
  const BUREAUS=['EFX','EXP','TU'];
  const BUREAU_LABEL={EFX:'Equifax',EXP:'Experian',TU:'TransUnion'};
  const MONTHS=['january','february','march','april','may','june','july','august','september','october','november','december'];
  const esc=value=>String(value??'—').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const asText=value=>value===null||value===undefined||value===''?'—':String(value);
  const reportDisplayDate=value=>{
    if(value===null||value===undefined||value==='')return 'Unavailable';
    const raw=String(value).trim();
    const numeric=Number(raw);
    if(raw&&Number.isFinite(numeric)&&/^\d{10,13}$/.test(raw)){
      const stamp=numeric<100000000000?numeric*1000:numeric;
      const parsed=new Date(stamp);
      if(!Number.isNaN(parsed.getTime()))return new Intl.DateTimeFormat('en-US',{month:'2-digit',day:'2-digit',year:'numeric'}).format(parsed);
    }
    const match=raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if(match)return match[2]+'/'+match[3]+'/'+match[1];
    const us=raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if(us)return us[1].padStart(2,'0')+'/'+us[2].padStart(2,'0')+'/'+us[3];
    return raw;
  };
  const reportConsumerName=data=>{
    const primary=data?.BorrowerName?.Primary||data?.borrowerName?.Primary||{};
    const bureauName=[primary.EFX,primary.EXP,primary.TU].find(value=>typeof value==='string'&&value.trim());
    const candidates=[data?.consumerName,bureauName,data?.personalInfo?.fullName,data?.personalInformation?.fullName,
      data?.consumer?.fullName,data?.borrower?.fullName,data?.personalInfo?.name];
    const name=candidates.find(value=>typeof value==='string'&&value.trim());
    return name?name.trim():'Name unavailable';
  };
  const sortedReportHistory=data=>(Array.isArray(data?.pullHistroy)?data.pullHistroy:[]).map(item=>({item,stamp:inquiryTimestamp(item?.report_generate_date)})).filter(entry=>Number.isFinite(entry.stamp)).sort((a,b)=>b.stamp-a.stamp).map(entry=>entry.item);
  const reportDateValue=data=>data?.ReportDate||data?.reportDate||data?.creditReportDate||sortedReportHistory(data)[0]?.report_generate_date||'';
  const date=value=>{
    if(value===null||value===undefined||value===''||value===0)return '—';
    const n=Number(value);
    const d=new Date(Number.isFinite(n)?n:value);
    return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat('en-US',{month:'short',day:'2-digit',year:'numeric'}).format(d);
  };
  const money=value=>{
    if(value===null||value===undefined)return '—';
    if(typeof value==='object'){
      if(value.amount===null||value.amount===undefined)return '—';
      const currency=value.currency||'USD';
      const amount=Number(value.amount);
      return Number.isFinite(amount)?new Intl.NumberFormat('en-US',{style:'currency',currency}).format(amount):String(value.amount);
    }
    const n=Number(value);
    return Number.isFinite(n)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n):String(value);
  };
  const field=(label,value)=>'<div class="dpmax-field"><span class="dpmax-field-key">'+esc(label)+'</span><span class="dpmax-field-value">'+esc(value)+'</span></div>';
  const primaryMoney=value=>{
    if(value===null||value===undefined)return '—';
    const amount=typeof value==='object'?value.amount:value;
    if(amount===null||amount===undefined||amount==='')return '—';
    const currency=typeof value==='object'?(value.currency||'USD'):'USD';
    const n=Number(amount);
    return Number.isFinite(n)?new Intl.NumberFormat('en-US',{style:'currency',currency,maximumFractionDigits:0}).format(n):String(amount);
  };
  const css=`
    #dpmax-launcher{position:fixed;right:22px;bottom:22px;z-index:2147483646;width:112px;height:112px;min-height:112px;padding:8px;display:flex;align-items:center;justify-content:center;overflow:visible;border:2px solid #526779;border-radius:62.5%;background:#202832;color:#e7edf4;cursor:pointer;box-shadow:0 5px 18px #0008;text-shadow:none;font:700 14px/1.2 system-ui;transform:none;transition:background .18s,border-color .18s}
    #dpmax-launcher img{display:block;flex:0 0 100px;width:100px;height:100px;object-fit:contain;pointer-events:none}
    #dpmax-launcher:hover{background:#2b3947;border-color:#8ba6bd}
    @media(prefers-reduced-motion:reduce){#dpmax-launcher{transition:none}}
    #dpmax-backdrop{position:fixed;inset:0;z-index:2147483645;background:#080c1299;backdrop-filter:blur(5px);opacity:0;visibility:hidden;transition:.18s}
    #dpmax-backdrop.dp-visible{opacity:1;visibility:visible}
    #dpmax-panel{position:fixed;z-index:2147483647;left:50%;top:50%;transform:translate(-50%,-50%);display:none;grid-template-columns:190px minmax(0,1fr);grid-template-rows:auto auto auto auto minmax(0,1fr);width:min(1040px,calc(100vw - 32px));height:min(760px,90vh);overflow:hidden;background:#171d25;color:#e7edf4;border:1px solid #394653;border-radius:17.5px;box-shadow:0 12px 38px #0006;font:13px/1.5 system-ui}
    #dpmax-panel.dp-open{display:grid}
    #dpmax-head{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;padding:16px 20px;background:#202832;border-bottom:1px solid #35414c}
    #dpmax-head strong{display:flex;align-items:center;gap:9px;font-size:15px}
    #dpmax-head .dpmax-header-left{display:grid;gap:3px;min-width:0}#dpmax-report-meta{font-size:11px;line-height:1.4;color:#aebbc8;overflow-wrap:anywhere}#dpmax-report-meta strong{display:inline;font-size:11px;color:#e7edf4;font-weight:700}
    
    .dpmax-brand-name{font-weight:800;letter-spacing:.06em}.dpmax-version{font-size:10px;color:#91a0af;font-weight:500}
    #dpmax-head button{border:0;background:transparent;color:#dce5ee;cursor:pointer}
    #dpmax-close{font-size:23px}#dpmax-settings-button{font-size:18px}
    #dpmax-tools{grid-column:2;grid-row:2;display:flex;gap:10px;align-items:center;padding:16px 20px 10px}
    #dpmax-search{flex:1;min-width:0;padding:10px 12px;border:1px solid #3b4856;border-radius:10px;background:#101720;color:#e7edf4;font:inherit}
    #dpmax-copy-table,#dpmax-api-table{padding:10px 13px;border:0;border-radius:10px;background:#315fba;color:white;font-weight:650;cursor:pointer}
    #dpmax-api-table{background:#286b58}
    .dpmax-sort-wrap{display:flex;align-items:center;gap:7px}.dpmax-sort-label{font-size:10px;color:#aebbc8;white-space:nowrap}
    #dpmax-inquiry-sort{max-width:155px;padding:9px 10px;border:1px solid #465565;border-radius:10px;background:#101720;color:#e7edf4;font:11px system-ui}
    #dpmax-full-table-wrap{max-height:min(72vh,680px);overflow:auto;margin-top:12px;border:1px solid #35414c;border-radius:11.25px}
    #dpmax-full-table{width:100%;border-collapse:collapse;min-width:760px;font-size:11px}#dpmax-full-table th{position:sticky;top:0;background:#263443;color:#c9d9e8;text-align:left;font-size:10px;text-transform:uppercase}
    #dpmax-full-table th,#dpmax-full-table td{padding:10px 11px;border-bottom:1px solid #35414c;vertical-align:top}#dpmax-full-table tbody tr:nth-child(even){background:#1b2530}#dpmax-full-table td{color:#dce5ee;overflow-wrap:anywhere}
    #dpmax-api-modal{width:min(1100px,calc(100vw - 28px));max-height:90vh;overflow:hidden;padding:20px}
    #dpmax-api-modal header{padding-bottom:12px;border-bottom:1px solid #35414c}
    #dpmax-counts{grid-column:2;grid-row:3;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;padding:6px 20px 14px}
    .dpmax-count-card{min-width:0;padding:13px 15px;border:1px solid #35414c;border-radius:11.25px;background:#202832}
    .dpmax-count-value{display:block;font-size:26px;font-weight:750}.dpmax-count-label{font-size:10px;color:#9eacb9;text-transform:uppercase;letter-spacing:.05em}
    #dpmax-tabs{grid-column:1;grid-row:2/6;display:flex;flex-direction:column;gap:7px;padding:16px 10px;background:#141a21;border-right:1px solid #35414c}
    .dpmax-tab{display:flex;align-items:center;gap:10px;width:100%;padding:14px 12px;border:1px solid transparent;border-radius:10px;background:transparent;color:#aebbc8;text-align:left;font:600 12px system-ui;cursor:pointer}
    .dpmax-tab::before{content:"";width:7px;height:7px;border-radius:62.5%;background:currentColor;opacity:.65}
    .dpmax-tab:hover{background:#222d38;color:#e7edf4}.dpmax-tab.dp-active{background:#263b53;border-color:#3c5d80;color:#fff}
    #dpmax-summary{grid-column:2;grid-row:4;padding:0 20px 10px;color:#9eacb9;font-size:11px}
    #dpmax-list{grid-column:2;grid-row:5;min-height:0;overflow:auto;padding:0 20px 20px}
    .dpmax-empty{display:grid;place-items:center;min-height:180px;padding:25px;text-align:center;color:#9eacb9;background:#202832;border:1px solid #35414c;border-radius:12.5px}
    .dpmax-loading-state{gap:14px;align-content:center}
    .dpmax-loader{display:block;width:30px;height:30px;border:3px solid #526171;border-top-color:#8fb8e8;border-radius:50%;animation:dpmax-spin .8s linear infinite}
    @keyframes dpmax-spin{to{transform:rotate(360deg)}}
    @media(prefers-reduced-motion:reduce){.dpmax-loader{animation:none;border-top-color:#8fb8e8}}
    
    .dpmax-card{margin:0 0 11px;padding:13px 14px;background:#202832;border:1px solid #35414c;border-radius:12.5px}
    .dpmax-account-card.dpmax-open-negative{background:#352326;border-color:#8e454b}
    .dpmax-account-card.dpmax-open-negative .dpmax-card-title{color:#ffb4b4}
    .dpmax-account-card.dpmax-open-positive{background:#20342d;border-color:#39745b}
    .dpmax-account-card.dpmax-open-positive .dpmax-card-title{color:#a4e2c3}
    .dpmax-account-card.dpmax-open-neutral{background:#30313a;border-color:#81734d}
    .dpmax-account-card.dpmax-open-neutral .dpmax-card-title{color:#e5d4a5}
    .dpmax-account-primary{display:grid;gap:4px}
    .dpmax-account-primary .dpmax-card-title{font-size:14px;letter-spacing:.01em}
    .dpmax-primary-line{white-space:pre-line;overflow-wrap:anywhere;font-size:12px;line-height:1.55;color:#dce5ee}
    .dpmax-account-number{font-family:ui-monospace,Consolas,monospace;color:#cbd8e5}
    .dpmax-account-balance{font-size:13px;font-weight:700;color:#f3f6fa}
    /* v2.0.110: compact horizontal account accordion rows. */
    #dpmax-panel #dpmax-list .dpmax-account-card{padding:0!important;margin:0 0 8px!important;border:0!important;background:transparent!important}
    #dpmax-panel .dpmax-account-row{display:grid!important;grid-template-columns:minmax(0,30ch) minmax(0,30ch) minmax(7ch,max-content) minmax(18px,1fr) 18px!important;align-items:center!important;column-gap:18px!important;width:100%!important;min-width:0!important;min-height:48px!important;padding:10px 14px!important;border:1px solid #35414c!important;border-radius:10px!important;background:#202832!important;color:#f3f6fa!important;text-align:left!important;font:inherit!important;cursor:pointer!important;box-sizing:border-box!important}
    #dpmax-panel .dpmax-account-row:hover{background:#252f3a!important;border-color:#526477!important}
    #dpmax-panel .dpmax-account-name,#dpmax-panel .dpmax-account-number{display:block!important;min-width:0!important;max-width:30ch!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}
    #dpmax-panel .dpmax-account-name{font-size:14px!important;font-weight:750!important}
    #dpmax-panel .dpmax-account-number{font:12px/1.4 ui-monospace,Consolas,monospace!important;color:#cbd8e5!important}
    #dpmax-panel .dpmax-account-balance{display:block!important;min-width:7ch!important;text-align:right!important;white-space:nowrap!important;font-size:13px!important;font-weight:750!important;font-variant-numeric:tabular-nums!important}
    #dpmax-panel .dpmax-account-bureaus{display:flex!important;align-items:center!important;justify-content:flex-end!important;gap:11px!important}
    #dpmax-panel .dpmax-bureau-dot{display:inline-block!important;width:10px!important;height:10px!important;flex:0 0 10px!important;border-radius:50%!important;background:#737B86!important}
    #dpmax-panel .dpmax-bureau-dot-negative{background:#EF5350!important}
    #dpmax-panel .dpmax-bureau-dot-reported{background:#4CAF80!important}
    #dpmax-panel .dpmax-bureau-dot-none{background:#737B86!important}
    #dpmax-panel .dpmax-account-chevron{display:block!important;color:#9eacb9!important;font-size:18px!important;line-height:1!important;transition:transform .15s ease!important}
    #dpmax-panel .dpmax-account-card.dpmax-expanded .dpmax-account-chevron{transform:rotate(180deg)!important}
    #dpmax-panel .dpmax-account-expanded{padding:14px!important;margin-top:6px!important;border:1px solid #35414c!important;border-radius:10px!important;background:#171e26!important}
    #dpmax-panel .dpmax-account-expanded-grid{display:grid!important;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))!important;gap:12px!important}
    #dpmax-panel .dpmax-accordion-bureau{min-width:0!important;padding:10px!important;border:1px solid #35414c!important;border-radius:8px!important;background:#1d2630!important}
    #dpmax-panel .dpmax-accordion-bureau-title{margin-bottom:8px!important;color:#dce5ee!important;font-size:13px!important;font-weight:750!important}
    #dpmax-panel .dpmax-accordion-fields{display:grid!important;gap:5px!important}
    #dpmax-panel .dpmax-accordion-field{display:flex!important;justify-content:space-between!important;gap:10px!important;font-size:11px!important}
    #dpmax-panel .dpmax-accordion-field span{color:#9eacb9!important}
    #dpmax-panel .dpmax-accordion-field strong{min-width:0!important;color:#e1e8ef!important;text-align:right!important;overflow-wrap:anywhere!important;font-weight:600!important}
    #dpmax-panel .dpmax-accordion-comments{margin-top:9px!important}
    #dpmax-panel .dpmax-accordion-comments .dpmax-section-label{margin:8px 0 5px!important}
    #dpmax-panel .dpmax-account-row:focus-visible{outline:2px solid #5b9ce5!important;outline-offset:2px!important}
    /* v2.0.113: remove only the outer account-card spacing; preserve inner accordion spacing. */
    #dpmax-panel #dpmax-list .dpmax-account-card{margin:0!important;padding:0!important}
    @media(max-width:900px){
      #dpmax-panel .dpmax-account-row{grid-template-columns:minmax(0,30ch) minmax(0,30ch) minmax(7ch,max-content) minmax(18px,1fr) 18px!important;column-gap:10px!important;overflow-x:auto!important}
    }
    @media(max-width:650px){
      #dpmax-panel .dpmax-account-row{grid-template-columns:minmax(0,30ch) minmax(0,30ch) minmax(7ch,max-content) minmax(18px,1fr) 18px!important;min-width:640px!important}
      #dpmax-panel .dpmax-account-card{overflow-x:auto!important}
    }
    .dpmax-opened span{color:#9eacb9}
    .dpmax-account-status{margin-top:2px;color:#a9c3dd;font-size:11px;font-weight:700}\n    .dpmax-historical-notice{margin-top:7px;padding:8px 10px;border-left:3px solid #9b8350;border-radius:6.25px;background:#2b2a25;color:#d9c99e;font-size:11px;line-height:1.5}
    .dpmax-card-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
    .dpmax-card-title{font-size:14px;font-weight:750;color:#f3f6fa;overflow-wrap:anywhere}
    .dpmax-card-sub{margin-top:3px;color:#9eacb9;font:11px/1.5 ui-monospace,Consolas,monospace}
    .dpmax-pill{flex:none;padding:4px 8px;border-radius:1248.75px;font-size:10px;font-weight:750}
    .dpmax-negative{background:#4a2529;color:#ffb4b4}.dpmax-positive{background:#1d4034;color:#a4e2c3}.dpmax-neutral{background:#303b48;color:#c1cedb}
    .dpmax-bureau-list{display:grid;gap:7px;margin-top:11px}
    .dpmax-bureau-row{display:grid;grid-template-columns:95px minmax(0,1fr);gap:10px;padding:9px 10px;border-radius:10px;background:#18212b;border:1px solid #2f3c49}
    .dpmax-bureau-name{font-size:11px;font-weight:750;color:#b7cbe0}
    .dpmax-bureau-values{display:flex;flex-wrap:wrap;gap:5px 13px;color:#dce5ee;font-size:11px}
    .dpmax-bureau-values span{white-space:normal;overflow-wrap:anywhere}
    .dpmax-details{margin-top:10px;border-top:1px solid #35414c;padding-top:8px}
    .dpmax-details summary{color:#9fc2e7;cursor:pointer;font-size:11px;font-weight:650}
    .dpmax-details-content{padding-top:9px}
    .dpmax-section-label{margin:12px 0 6px;color:#9fb4c9;font-size:10px;font-weight:750;text-transform:uppercase;letter-spacing:.06em}
    .dpmax-fields{display:grid;grid-template-columns:1fr 1fr;gap:0 14px}
    .dpmax-field{display:grid;grid-template-columns:minmax(85px,.7fr) minmax(0,1.3fr);gap:8px;padding:5px 0;border-bottom:1px solid #2d3946;min-width:0}
    .dpmax-field-key{font-size:10px;color:#91a4b8}.dpmax-field-value{font-size:11px;color:#e1e8ef;overflow-wrap:anywhere}
    .dpmax-comment{padding:7px 9px;margin:5px 0;background:#18212b;border-radius:7.5px;color:#cbd6e0;font-size:11px}
    .dpmax-history-wrap{overflow-x:auto}
    .dpmax-history{border-collapse:collapse;width:100%;min-width:470px;font-size:10px}
    .dpmax-history th,.dpmax-history td{padding:6px 7px;text-align:center;border-bottom:1px solid #34414d;white-space:nowrap}
    .dpmax-history th{color:#9fb4c9;font-weight:650}.dpmax-history td:first-child,.dpmax-history th:first-child{text-align:left}
    .dpmax-history .dp-hist-negative{color:#ffaaaa;background:#48272b}.dpmax-history .dp-hist-positive{color:#a6dfc1}
    .dpmax-inquiry-meta{display:flex;flex-wrap:wrap;gap:6px 15px;margin-top:8px;color:#c5d0db;font-size:11px}
    .dpmax-inquiry-tools{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin:0 0 14px;padding:13px 14px;background:#202832;border:1px solid #35414c;border-radius:12.5px}
    .dpmax-inquiry-tools label{font-size:11px;font-weight:700;color:#c5d0db}
    .dpmax-date-wrap{display:flex;align-items:center;gap:6px}
    .dpmax-date-input{width:142px;padding:9px 10px;border:1px solid #465565;border-radius:8.75px;background:#101720;color:#f3f6fa;font:600 12px ui-monospace,Consolas,monospace}
    .dpmax-date-input:focus{outline:2px solid #5b9ce5;outline-offset:1px}
    .dpmax-date-input.dp-invalid{border-color:#f16b72;color:#ffb4b4}
    .dpmax-calendar-button{width:36px;height:36px;border:1px solid #465565;border-radius:8.75px;background:#303d4b;color:#e7edf4;font-size:17px;cursor:pointer}
    .dpmax-native-date{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
    .dpmax-date-hint{flex-basis:100%;font-size:10px;color:#91a4b8}
    .dpmax-inquiry-status{display:inline-flex;align-items:center;gap:6px;margin-top:9px;padding:5px 9px;border-radius:7.5px;font-size:10px;font-weight:800}
    .dpmax-inquiry-status:before{content:"";width:7px;height:7px;border-radius:62.5%;background:currentColor}
    .dpmax-connected{border-color:#28664d;background:#183d30}
    .dpmax-connected .dpmax-inquiry-status{background:#174b36;color:#a9e9c6}
    .dpmax-unconnected{border-color:#713a40;background:#3b2228}
    .dpmax-unconnected .dpmax-inquiry-status{background:#592a31;color:#ffb5ba}
    .dpmax-section-heading{margin:16px 0 8px;padding:8px 10px;border-bottom:1px solid #3a4857;color:#b9cce0;font-size:11px;font-weight:800;letter-spacing:.08em}
    .dpmax-card[hidden]{display:none!important}
    #dpmax-panel button:focus-visible{outline:2px solid #78afea;outline-offset:2px}
    #dpmax-list{overscroll-behavior:contain;scrollbar-gutter:stable}
    .dpmax-tab{min-height:44px;font-size:13px}
    @media(max-width:650px){#dpmax-panel{grid-template-columns:112px minmax(0,1fr);height:96vh}#dpmax-head{padding:12px}#dpmax-tools{padding:10px;gap:6px}#dpmax-search{flex-basis:100%}#dpmax-tabs{padding:12px 7px}.dpmax-tab{padding:10px 7px;font-size:11px}#dpmax-summary{padding:0 10px 9px}#dpmax-list{padding:0 10px 12px}}
    @media(max-width:420px){#dpmax-panel{grid-template-columns:94px minmax(0,1fr)}.dpmax-tab{font-size:10px}.dpmax-count-value{font-size:18px}.dpmax-count-label{font-size:8px}}
    #dpmax-settings-popover{display:none;position:absolute;z-index:5;right:52px;top:54px;padding:14px;background:#202832;border:1px solid #465565;border-radius:12.5px}
    #dpmax-settings-popover.dp-visible{display:block}.dpmax-settings-section{display:grid;gap:10px}
    #dpmax-view-raw-json,#dpmax-raw-copy{padding:8px 11px;border:1px solid #536171;border-radius:8.75px;background:#263747;color:#e7edf4;font:inherit;font-size:12px;cursor:pointer}
    #dpmax-raw-modal{display:none;position:fixed;z-index:2147483649;left:50%;top:50%;transform:translate(-50%,-50%);width:min(1100px,calc(100vw - 32px));height:min(82vh,850px);overflow:hidden;background:#171d25;color:#e7edf4;border:1px solid #465565;border-radius:15px;box-shadow:0 14px 44px #0009;font:13px/1.5 system-ui}
    #dpmax-raw-modal.dp-visible{display:flex;flex-direction:column}
    #dpmax-raw-modal header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;background:#202832;border-bottom:1px solid #35414c}
    #dpmax-raw-modal header>div{display:flex;gap:8px;align-items:center}
    #dpmax-raw-close{width:34px;height:34px;border:0;border-radius:8.75px;background:transparent;color:#e7edf4;font-size:23px;cursor:pointer}
    #dpmax-raw-meta{padding:9px 16px;color:#aebbc8;font-size:11px;border-bottom:1px solid #35414c;overflow-wrap:anywhere}
    #dpmax-raw-content{flex:1;min-height:0;overflow:auto;margin:0;padding:16px;background:#101720;color:#dce5ee;white-space:pre;font:11px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;tab-size:2}
    @media(max-width:650px){#dpmax-raw-modal{width:calc(100vw - 18px);height:90vh}#dpmax-raw-modal header{padding:10px}}
    .dpmax-settings-label{font-size:11px;color:#aebbc8}.dpmax-button-color-choice{display:flex;gap:7px;flex-wrap:wrap;max-width:190px}
    .dpmax-display-mode-choice{display:grid;grid-template-columns:1fr 1fr;gap:7px}
    .dpmax-display-mode-choice button{padding:8px 11px;border:1px solid #536171;border-radius:8.75px;background:#171d25;color:#dce5ee;font:inherit;font-size:12px;cursor:pointer}
    .dpmax-display-mode-choice button[aria-pressed="true"]{background:#34465a;border-color:#8ba4bf;color:#fff;font-weight:750}
    .dpmax-button-color-choice button{width:23px;height:23px;padding:3px;border:1px solid #718096;border-radius:62.5%;cursor:pointer}
    .dpmax-button-color-choice i{display:block;width:100%;height:100%;border-radius:62.5%;background:var(--swatch)}
    [data-button-color-choice="blue"]{--swatch:#2563eb}[data-button-color-choice="gray"]{--swatch:#64748b}
    [data-button-color-choice="violet"]{--swatch:#7c3aed}[data-button-color-choice="teal"]{--swatch:#0f766e}
    [data-button-color-choice="rose"]{--swatch:#be5670}[data-button-color-choice="amber"]{--swatch:#b7791f}
    [data-button-color-choice="emerald"]{--swatch:#27805e}[data-button-color-choice="indigo"]{--swatch:#5968bd}
    [data-button-color-choice="sky"]{--swatch:#287da5}[data-button-color-choice="orange"]{--swatch:#c46d3d}
    #dpmax-api-modal{display:none;position:fixed;z-index:2147483648;left:50%;top:50%;transform:translate(-50%,-50%);width:auto;max-width:calc(100vw - 32px);max-height:100vh;overflow:visible;padding:0;background:transparent!important;border:0!important;border-radius:0!important;box-shadow:none!important;color:inherit}
    #dpmax-api-modal.dp-visible{display:block}
    #dpmax-api-modal img{display:block;width:auto!important;height:auto!important;max-width:calc(100vw - 48px)!important;max-height:calc(100vh - 48px)!important;object-fit:contain;background:transparent!important;border:0!important;border-radius:0!important;box-shadow:none!important}
    #dpmax-api-close{position:fixed;top:-18px;right:-18px;z-index:1;display:grid;place-items:center;width:42px;height:42px;padding:0;border:0;border-radius:62.5%;background:#111;color:#fff;font-size:30px;font-weight:500;line-height:1;cursor:pointer;box-shadow:0 2px 10px #0009}
    #dpmax-api-close:hover{background:#333}#dpmax-api-close:focus-visible{outline:3px solid #fff;outline-offset:3px}
    #dpmax-backdrop.dp-modal-dim{z-index:2147483647;opacity:1;visibility:visible;background:#000b;backdrop-filter:blur(3px)}
    @media(max-width:650px){#dpmax-panel{grid-template-columns:125px minmax(0,1fr);grid-template-rows:auto auto auto auto minmax(0,1fr);width:calc(100vw - 16px);height:94vh}#dpmax-tools{flex-wrap:wrap}#dpmax-counts{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;padding:6px 10px 10px}.dpmax-count-card{padding:9px}.dpmax-count-value{font-size:22px}.dpmax-count-label{font-size:8px}.dpmax-fields{grid-template-columns:1fr}.dpmax-bureau-row{grid-template-columns:75px minmax(0,1fr)}}
     /* Consistent warm-neutral interface system */
     #dpmax-panel{--ui-bg:#1b1f24;--ui-surface:#252a30;--ui-field:#151a20;--ui-border:#3a424c;--ui-border-strong:#56616e;--ui-text:#e5eaf0;--ui-muted:#a4afbc;--ui-focus:#78a9e6;background:var(--ui-bg);color:var(--ui-text);border:1px solid var(--ui-border);border-radius:17.5px;box-shadow:0 10px 30px #0005;font-family:Inter,ui-sans-serif,system-ui,sans-serif;letter-spacing:0}
     #dpmax-head{background:#242b33;border-color:var(--ui-border);padding:16px 20px}
     #dpmax-head strong{font-size:15px;letter-spacing:.01em}#dpmax-report-meta{color:var(--ui-muted)}
     #dpmax-tools{gap:9px;padding:14px 20px 10px}#dpmax-counts{gap:9px}
     .dpmax-count-card{min-width:0;padding:12px 14px;background:var(--ui-surface);border:1px solid var(--ui-border);border-radius:12.5px}
     .dpmax-count-value{font-size:25px;color:var(--ui-text)}.dpmax-count-label{color:var(--ui-muted);letter-spacing:.055em}
     #dpmax-tabs{gap:7px;padding:15px 10px;background:#151b22;border-color:var(--ui-border)}
     .dpmax-tab{min-height:46px;padding:12px 13px;border:1px solid transparent;border-radius:11.25px;background:transparent;color:#b9c4d0;font-size:12px;transition:background .15s,border-color .15s,color .15s}
     .dpmax-tab:hover{background:#2b333d;color:var(--ui-text)}.dpmax-tab.dp-active{background:#303943;border-color:#536171;color:#f4f7fb}
     .dpmax-tab::before{width:6px;height:6px;opacity:.7}
     #dpmax-summary{padding-bottom:10px;color:var(--ui-muted)}
     #dpmax-list{padding-bottom:20px;scrollbar-width:thin;scrollbar-color:#526173 #151b22}
     #dpmax-panel *{scrollbar-width:thin;scrollbar-color:#526173 #151b22}
     #dpmax-panel *::-webkit-scrollbar{width:10px;height:10px}
     #dpmax-panel *::-webkit-scrollbar-track{background:#151b22;border-radius:10px}
     #dpmax-panel *::-webkit-scrollbar-thumb{background:#526173;border:2px solid #151b22;border-radius:10px}
     #dpmax-panel *::-webkit-scrollbar-thumb:hover{background:#71839a}
     .dpmax-card{margin:0 0 10px;padding:13px 14px;background:var(--ui-surface);border:1px solid var(--ui-border);border-radius:12.5px;transition:border-color .15s,background .15s}
     .dpmax-card:hover{border-color:var(--ui-border-strong)}
     .dpmax-account-card.dpmax-open-negative{background:#352326;border-color:#8e454b}
     .dpmax-account-card.dpmax-open-negative .dpmax-card-title{color:#ffb4b4}
     .dpmax-account-card.dpmax-open-positive{background:#20342d;border-color:#39745b}
     .dpmax-account-card.dpmax-open-positive .dpmax-card-title{color:#a4e2c3}
    .dpmax-account-card.dpmax-open-neutral{background:#30313a;border-color:#81734d}
    .dpmax-account-card.dpmax-open-neutral .dpmax-card-title{color:#e5d4a5}
     .dpmax-card-title{color:var(--ui-text);font-size:14px}.dpmax-card-sub{color:var(--ui-muted)}
     .dpmax-bureau-row,.dpmax-comment{background:#1a2129;border:1px solid #343e49;border-radius:10px}
     .dpmax-bureau-name,.dpmax-section-heading{color:#c4d0dd}
     .dpmax-section-heading{margin:15px 0 8px;padding:9px 11px;background:#242b33;border:1px solid var(--ui-border);border-radius:10px;font-size:11px;letter-spacing:.055em}
     .dpmax-field{border-color:#383c41}.dpmax-field-key{color:var(--ui-muted)}.dpmax-field-value,.dpmax-primary-line{color:#dce4ed}
     .dpmax-inquiry-tools{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 13px;padding:13px 14px;background:var(--ui-surface);border:1px solid var(--ui-border);border-radius:12.5px}
     .dpmax-inquiry-tools label{color:#cbd5e1;font-size:12px;font-weight:650}
     #dpmax-panel input:not([type=checkbox]):not([type=radio]):not([type=hidden]),#dpmax-panel select,#dpmax-panel textarea{box-sizing:border-box;min-height:40px;padding:9px 11px;color:var(--ui-text);background:var(--ui-field);border:1px solid var(--ui-border-strong);border-radius:10px;font:12px/1.35 Inter,ui-sans-serif,system-ui,sans-serif;box-shadow:none;transition:border-color .15s,background .15s}
     #dpmax-panel input::placeholder,#dpmax-panel textarea::placeholder{color:#8291a2;opacity:1}
     #dpmax-panel input:hover,#dpmax-panel select:hover,#dpmax-panel textarea:hover{border-color:#66788d}
     #dpmax-panel input:focus,#dpmax-panel select:focus,#dpmax-panel textarea:focus{outline:none;border-color:var(--ui-focus);background:#19222c}
     #dpmax-panel .dpmax-date-input{width:150px;min-height:40px;padding:9px 11px;font:600 12px/1.35 ui-monospace,Consolas,monospace}
     .dpmax-date-input.dp-invalid{border-color:#d96b70!important;color:#ffb4b4!important}
     #dpmax-panel button{box-sizing:border-box;min-height:38px;padding:9px 12px;border:1px solid var(--ui-border-strong);border-radius:10px;background:#303338;color:var(--ui-text);font:600 12px/1.2 Inter,ui-sans-serif,system-ui,sans-serif;box-shadow:none;cursor:pointer;transition:background .15s,border-color .15s,color .15s,transform .12s}
     #dpmax-panel button:hover{background:#3a3e43;border-color:#6a6e72}#dpmax-panel button:active{transform:translateY(1px)}
     #dpmax-panel button:disabled{opacity:.45;cursor:not-allowed}
     #dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table{min-height:40px;padding:10px 14px;background:#303b49;border-color:#536477;color:#f2f6fb}
     #dpmax-panel #dpmax-copy-table:hover,#dpmax-panel #dpmax-api-table:hover{background:#3b4a5c;border-color:#71849b}
     #dpmax-panel .dpmax-calendar-button{width:40px;height:40px;min-height:40px;padding:0;background:#303338;border-color:var(--ui-border-strong);color:#e5edf6;font-size:17px}
     #dpmax-panel .dpmax-calendar-button:hover{background:#3a4654;border-color:#71839a}
     #dpmax-panel #dpmax-inquiry-sort{min-height:40px;padding:9px 11px}
     /* Launcher styling is defined in the base UI rules; do not reset it here. */
     #dpmax-close,#dpmax-settings-button{min-height:34px;padding:4px 8px;border:0;background:transparent;color:var(--ui-text)}
     #dpmax-close:hover,#dpmax-settings-button:hover{background:#303943}
     .dpmax-date-wrap{display:flex;align-items:center;gap:7px}.dpmax-date-hint{flex-basis:100%;color:var(--ui-muted);font-size:11px}
     #dpmax-panel input:focus-visible,#dpmax-panel select:focus-visible,#dpmax-panel textarea:focus-visible,#dpmax-panel button:focus-visible,#dpmax-panel summary:focus-visible{outline:2px solid var(--ui-focus);outline-offset:2px}
     #dpmax-settings-popover{background:#242b33;border:1px solid var(--ui-border-strong);border-radius:12.5px;box-shadow:0 8px 22px #0004}
     #dpmax-api-modal{background:var(--ui-bg);color:var(--ui-text);border:1px solid var(--ui-border-strong);border-radius:15px;box-shadow:0 10px 28px #0005}
     #dpmax-api-modal header{border-color:var(--ui-border)}
     @media(hover:none){.dpmax-card:hover{border-color:var(--ui-border)}}

     /* Inquiry cards and navigation refinement */
     .dpmax-connected{border-color:#8e454b!important;background:#352326!important}
     .dpmax-connected .dpmax-inquiry-status{background:#592a31!important;color:#ffb5ba!important}
     .dpmax-unconnected{border-color:#55504a!important;background:#292725!important}
     .dpmax-unconnected .dpmax-inquiry-status{background:#2b3642!important;color:#c6d2df!important}
     .dpmax-inquiry-section{margin:0 0 18px}
     .dpmax-section-heading{display:flex;align-items:center;gap:12px;margin:16px 0 12px;padding:0;border:0;background:transparent;color:#dce5ee;font-size:12px;font-weight:800;letter-spacing:.1em;text-align:center;white-space:nowrap}
      .dpmax-section-heading::before,.dpmax-section-heading::after{content:"";flex:1 1 auto;min-width:18px;border-top:1px solid #66717d;opacity:.9}
     .dpmax-card.dpmax-connected,.dpmax-card.dpmax-unconnected{padding:15px 16px;border-radius:11.25px}
     .dpmax-inquiry-status{margin-top:10px;padding:5px 8px;font-size:9px;letter-spacing:.045em}
     .dpmax-tab{background:transparent!important;border-color:transparent!important;color:var(--ui-muted)!important;transition:background .15s ease,color .15s ease}
     .dpmax-tab:hover{background:transparent!important;color:var(--ui-text)!important}
     .dpmax-tab.dp-active{background:#30343a!important;border-color:#555b63!important;color:#fff!important}
     .dpmax-tab.dp-active::before{opacity:1}
     #dpmax-head>div:last-of-type{display:flex;align-items:center;gap:8px}
     #dpmax-head button#dpmax-settings-button,#dpmax-head button#dpmax-close{display:inline-grid;place-items:center;width:42px;height:42px;padding:0;border:1px solid var(--ui-border);border-radius:11.25px;background:transparent;color:var(--ui-text);line-height:1;cursor:pointer}
     #dpmax-head button#dpmax-settings-button{font-size:25px}
     #dpmax-head button#dpmax-close{font-size:34px;font-weight:300}
     #dpmax-head button#dpmax-settings-button:hover,#dpmax-head button#dpmax-close:hover{background:#30343a;border-color:var(--ui-border-strong)}
     #dpmax-head button#dpmax-settings-button:focus-visible,#dpmax-head button#dpmax-close:focus-visible{outline:2px solid var(--ui-focus);outline-offset:2px}

     /* Final dark-mode control and inquiry state corrections */
     .dpmax-unconnected{border-color:#39745b!important;background:#20342d!important}
     .dpmax-unconnected .dpmax-inquiry-status{background:#174b36!important;color:#a9e9c6!important}
     #dpmax-head button#dpmax-settings-button,#dpmax-head button#dpmax-close{border:0!important;border-color:transparent!important;background:transparent!important;box-shadow:none!important}
     #dpmax-head button#dpmax-settings-button:hover,#dpmax-head button#dpmax-close:hover{border:0!important;border-color:transparent!important;background:#30343a!important}
     #dpmax-settings-popover{display:none!important;position:absolute!important;right:52px!important;top:54px!important;z-index:20!important;background:#242b33!important;color:#e5eaf0!important;border:1px solid #465363!important}
     #dpmax-settings-popover.dp-visible{display:block!important}
     #dpmax-panel{background:#17191c!important;color:#e5eaf0!important;color-scheme:dark}
     /* Hard inquiry connection colors: connected = green, unconnected = red */
     .dpmax-card.dpmax-connected{border-color:#39745b!important;background:#20342d!important}
     .dpmax-card.dpmax-connected .dpmax-inquiry-status{background:#174b36!important;color:#a9e9c6!important}
     .dpmax-card.dpmax-unconnected{border-color:#8e454b!important;background:#352326!important}
     .dpmax-card.dpmax-unconnected .dpmax-inquiry-status{background:#592a31!important;color:#ffb5ba!important}


     /* Larger, readable interface and smart-search highlighting */
     #dpmax-panel{width:min(1200px,calc(100vw - 24px))!important;height:min(900px,94vh)!important;grid-template-columns:230px minmax(0,1fr)!important;font-size:19.5px!important}
     #dpmax-panel #dpmax-head{padding:24px 30px!important}
     #dpmax-panel #dpmax-head strong{font-size:22.5px!important;gap:13px!important}
     #dpmax-panel #dpmax-report-meta,#dpmax-panel .dpmax-version{font-size:16.5px!important;line-height:1.5!important}
     #dpmax-panel #dpmax-tools{gap:13px!important;padding:21px 30px 15px!important}
     #dpmax-panel #dpmax-search{min-height:60px!important;padding:15px 18px!important;font-size:19.5px!important;border-radius:15px!important}
     #dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table{min-height:60px!important;padding:15px 20px!important;font-size:18px!important;border-radius:13.75px!important}
     #dpmax-panel #dpmax-counts{gap:13px!important;padding:9px 30px 21px!important}
     #dpmax-panel .dpmax-count-card{padding:18px 21px!important;border-radius:16.25px!important}
     #dpmax-panel .dpmax-count-value{font-size:37px!important}
     #dpmax-panel .dpmax-count-label{font-size:15px!important}
     #dpmax-panel #dpmax-tabs{gap:10px!important;padding:22px 15px!important}
     #dpmax-panel .dpmax-tab{min-height:69px!important;padding:18px!important;font-size:18px!important;border-radius:15px!important}
     #dpmax-panel .dpmax-tab::before{width:10px!important;height:10px!important}
     #dpmax-panel #dpmax-summary{padding:0 30px 15px!important;font-size:16.5px!important}
     #dpmax-panel #dpmax-list{padding:0 30px 30px!important}
     #dpmax-panel .dpmax-card{margin-bottom:16px!important;padding:19px 21px!important;border-radius:17.5px!important}
     #dpmax-panel .dpmax-card-title{font-size:21px!important}
     #dpmax-panel .dpmax-card-sub,#dpmax-panel .dpmax-primary-line{font-size:18px!important;line-height:1.6!important}
     #dpmax-panel .dpmax-inquiry-status{font-size:14px!important;padding:8px 12px!important}
     #dpmax-panel .dpmax-section-heading{font-size:15px!important;padding:12px 16px!important}
     #dpmax-panel .dpmax-empty{font-size:18px!important;padding:38px!important;min-height:220px!important}
     #dpmax-panel #dpmax-head button#dpmax-settings-button,#dpmax-panel #dpmax-head button#dpmax-close{width:54px!important;height:54px!important}
     #dpmax-panel #dpmax-head button#dpmax-settings-button{font-size:32px!important}
     #dpmax-panel #dpmax-head button#dpmax-close{font-size:44px!important}
     #dpmax-panel .dpmax-inquiry-tools label,#dpmax-panel .dpmax-sort-label,#dpmax-panel .dpmax-date-hint{font-size:15px!important}
     #dpmax-panel .dpmax-date-input,#dpmax-panel #dpmax-inquiry-sort,#dpmax-panel .dpmax-calendar-button{min-height:54px!important;font-size:16.5px!important;padding:12px 15px!important}
     #dpmax-panel .dpmax-calendar-button{width:54px!important}
     #dpmax-panel .dpmax-search-hit{background:#f2c66d!important;color:#211b12!important;border-radius:3.75px;padding:0 2px;box-shadow:0 0 0 1px #f2c66d}
     @media(max-width:650px){#dpmax-panel{grid-template-columns:150px minmax(0,1fr)!important}#dpmax-panel #dpmax-tools{flex-wrap:wrap}#dpmax-panel #dpmax-search{flex-basis:100%}#dpmax-panel #dpmax-tabs{padding:14px 8px!important}#dpmax-panel .dpmax-tab{font-size:15px!important;padding:13px!important}}

    /* Enlarge panel contents by 50% without changing the floating panel frame */
    #dpmax-panel > *{zoom:.75}
    #dpmax-panel{width:min(1200px,calc(100vw - 24px))!important;height:min(900px,94vh)!important}

    /* Inquiry controls: centered cutoff date, inline sort control, and explanatory help tooltip */
    #dpmax-panel .dpmax-inquiry-tools{justify-content:space-between;text-align:left;flex-wrap:nowrap;gap:12px}
    #dpmax-panel .dpmax-inquiry-tools .dpmax-date-wrap{justify-content:flex-start;align-items:center;margin:0}
    #dpmax-panel .dpmax-inquiry-tools .dpmax-sort-wrap{margin-left:auto;justify-content:flex-end}
    /* Keep the date field, calendar, and help icon aligned as one left-anchored row */
    #dpmax-panel .dpmax-inquiry-tools{align-items:center!important}
    #dpmax-panel .dpmax-inquiry-tools .dpmax-date-wrap{display:flex!important;flex:0 0 auto!important;align-items:center!important;align-self:center!important;justify-content:flex-start!important;gap:7px!important;margin:0!important}
    #dpmax-panel .dpmax-inquiry-tools #dpmax-inquiry-date,#dpmax-panel .dpmax-inquiry-tools #dpmax-last-reported-date{display:block!important;position:relative!important;flex:0 0 150px!important;box-sizing:border-box!important;width:150px!important;height:54px!important;min-height:54px!important;margin:0!important;padding:12px 15px!important;line-height:normal!important;text-align:center!important;vertical-align:middle!important}
    #dpmax-panel .dpmax-inquiry-tools #dpmax-inquiry-calendar,#dpmax-panel .dpmax-inquiry-tools #dpmax-last-reported-calendar{display:inline-grid!important;place-items:center!important;flex:0 0 54px!important;width:54px!important;height:54px!important;min-height:54px!important;margin:0!important;padding:0!important}
    #dpmax-panel .dpmax-inquiry-tools .dpmax-inquiry-help{align-self:center!important;margin:0!important}
    /* Hide the changing tab summary/status line across every tab */
    #dpmax-panel #dpmax-summary{display:none!important}
    /* Increase spacing between cutoff date, calendar, and help icon while keeping the group left-aligned */
    #dpmax-panel .dpmax-inquiry-tools .dpmax-date-wrap{gap:18px!important}
    #dpmax-panel .dpmax-inquiry-tools .dpmax-inquiry-help{flex:0 0 24px!important;width:24px!important;height:24px!important;font-size:15px!important;border-width:1px!important}
    /* Separate the live report-count strip from the navigation and records below it */
    #dpmax-panel #dpmax-counts{box-sizing:border-box!important;background:transparent!important;border:0!important;border-radius:0!important;margin:0 18px 14px!important;padding:14px 30px!important;gap:13px!important}
     #dpmax-panel #dpmax-counts .dpmax-count-card{background:#1c2732!important;border-color:#45586a!important}
     #dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table,#dpmax-panel #dpmax-copy-table:hover,#dpmax-panel #dpmax-api-table:hover{border-color:transparent!important}
    #dpmax-panel #dpmax-tabs{background:#151b22!important;border-top:1px solid #303b47!important}
    #dpmax-panel #dpmax-list{background:#1b1f24!important;border-top:1px solid #303b47!important;padding-top:18px!important}


    @media(max-width:650px){#dpmax-panel .dpmax-inquiry-tools{flex-wrap:wrap}#dpmax-panel .dpmax-inquiry-tools .dpmax-sort-wrap{margin-left:auto}}
    #dpmax-panel .dpmax-inquiry-tools .dpmax-date-wrap{justify-content:flex-start!important;align-items:center!important;margin:0!important}
    #dpmax-panel .dpmax-inquiry-tools .dpmax-date-input{text-align:center}
    #dpmax-panel .dpmax-inquiry-tools .dpmax-date-hint{flex-basis:100%;text-align:center}
    #dpmax-panel .dpmax-inquiry-tools .dpmax-sort-wrap{display:flex;align-items:center;gap:8px;margin:0}
    #dpmax-panel .dpmax-inquiry-help{position:relative;display:inline-grid;place-items:center;flex:0 0 24px;width:24px;height:24px;border:1px solid #8b9bad;border-radius:62.5%;color:#dce6f1;font:700 15px/1 system-ui;cursor:help;user-select:none}
    #dpmax-panel .dpmax-inquiry-help::after{content:attr(data-tooltip);position:absolute;z-index:30;left:0;right:auto;top:calc(100% + 9px);transform:none;width:min(480px,calc(100vw - 48px));padding:14px 16px;border:1px solid var(--ui-border-strong);border-radius:10px;background:#101720;color:#edf3fa;text-align:left;font:18px/1.45 Inter,ui-sans-serif,system-ui,sans-serif;white-space:normal;box-shadow:0 8px 22px #0006;opacity:0;visibility:hidden;pointer-events:none;transition:opacity .12s}
    #dpmax-panel .dpmax-inquiry-help:hover::after,#dpmax-panel .dpmax-inquiry-help:focus-visible::after{opacity:1;visibility:visible}
    #dpmax-panel .dpmax-inquiry-help:focus-visible{outline:2px solid var(--ui-focus);outline-offset:3px}
    /* Appearance swatches: force visible circular color fills above global button styles */
    #dpmax-panel .dpmax-button-color-choice{display:flex!important;align-items:center!important;gap:9px!important;flex-wrap:wrap!important;max-width:210px!important}
    #dpmax-panel .dpmax-button-color-choice button{display:grid!important;place-items:center!important;flex:0 0 28px!important;width:28px!important;height:28px!important;min-width:28px!important;min-height:28px!important;padding:3px!important;overflow:hidden!important;border:1px solid #8491a0!important;border-radius:62.5%!important;background:#151a20!important;box-shadow:none!important;cursor:pointer!important}
    #dpmax-panel .dpmax-button-color-choice button i{display:block!important;width:100%!important;height:100%!important;min-width:0!important;min-height:0!important;border:0!important;border-radius:62.5%!important;background:var(--swatch)!important;opacity:1!important;visibility:visible!important}
    #dpmax-panel .dpmax-button-color-choice button[aria-pressed="true"]{outline:2px solid #e5eaf0!important;outline-offset:2px!important;border-color:#e5eaf0!important}
    #dpmax-panel .dpmax-button-color-choice button:focus-visible{outline:2px solid var(--ui-focus)!important;outline-offset:3px!important}
  
    /* Sidebar wrapper: keep the navigation as one contained grid region. */
    #dpmax-panel #dpmax-sidebar{grid-column:1!important;grid-row:1/4!important;display:flex!important;min-width:0!important;min-height:0!important;height:100%!important;overflow:hidden!important}
    #dpmax-panel #dpmax-sidebar>#dpmax-tabs{grid-column:auto!important;grid-row:auto!important;display:flex!important;flex:1 1 auto!important;width:100%!important;min-width:0!important;min-height:0!important;height:100%!important;box-sizing:border-box!important}

    /* Catapult final layout: full-height sidebar and report details in main header */
    #dpmax-panel{position:fixed!important;inset:0!important;left:0!important;top:0!important;transform:none!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;grid-template-columns:225px minmax(0,1fr)!important;grid-template-rows:92px 88px auto auto minmax(0,1fr)!important;border:0!important;border-radius:0!important;box-shadow:0 12px 42px #0007!important;overflow:hidden!important}
    #dpmax-panel #dpmax-tabs{grid-column:1!important;grid-row:1/6!important;display:flex!important;flex-direction:column!important;align-items:stretch!important;min-height:0!important;height:100%!important;padding:28px!important;background:#12171d!important;border:0!important;border-right:1px solid #303b47!important}
    #dpmax-panel .dpmax-sidebar-brand{display:flex;align-items:center;gap:12px;min-height:48px;padding:0 10px 24px;color:#f1f5f9}
    #dpmax-panel .dpmax-sidebar-brand img{width:38px;height:38px;object-fit:contain;border-radius:15px}
    #dpmax-panel .dpmax-sidebar-brand .dpmax-brand-name{font-size:22px;font-weight:850;letter-spacing:-.025em}
    #dpmax-panel .dpmax-sidebar-nav{display:flex;flex-direction:column;gap:9px}
    #dpmax-panel .dpmax-sidebar-footer{margin-top:auto;padding:16px 10px 4px;border-top:1px solid #303b47}
    #dpmax-panel .dpmax-sidebar-footer .dpmax-version{font-size:12px!important;color:#8291a0!important}
    #dpmax-panel #dpmax-head{grid-column:2!important;grid-row:1!important;display:flex!important;align-items:center!important;justify-content:space-between!important;min-width:0!important;padding:18px 30px!important;background:#1b1f24!important;border:0!important;border-bottom:1px solid #303b47!important}
    #dpmax-panel #dpmax-report-meta{font-size:16px!important;line-height:1.5!important;color:#d4dce5!important}
    #dpmax-panel #dpmax-report-meta strong{font-size:17px!important;color:#f5f7fa!important}
    #dpmax-panel #dpmax-tools{grid-column:2!important;grid-row:2!important;position:relative!important;display:flex!important;align-items:center!important;padding:14px 30px!important;gap:12px!important}
    #dpmax-panel #dpmax-settings-button{display:inline-grid!important;place-items:center!important;flex:0 0 54px!important;width:54px!important;height:54px!important;min-height:54px!important;padding:0!important;border:1px solid #465363!important;border-radius:18.75px!important;background:#26313c!important;color:#edf3f9!important;font-size:26px!important;line-height:1!important;cursor:pointer!important}
    #dpmax-panel #dpmax-settings-button:hover{background:#344352!important;border-color:#64778b!important}
    #dpmax-panel #dpmax-settings-popover{top:76px!important;right:30px!important;z-index:50!important;border-radius:20px!important}
    #dpmax-panel #dpmax-counts{grid-column:2!important;grid-row:3!important}
    #dpmax-panel #dpmax-summary{grid-column:2!important;grid-row:4!important}
    #dpmax-panel #dpmax-list{grid-column:2!important;grid-row:5!important;min-height:0!important}
    #dpmax-panel .dpmax-tab{min-height:58px!important;padding:15px 16px!important;border-radius:18.75px!important;font-size:15px!important}
    #dpmax-panel .dpmax-card,#dpmax-panel .dpmax-count-card,#dpmax-panel .dpmax-empty,#dpmax-panel #dpmax-search,#dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table{border-radius:20px!important}
    #dpmax-panel .dpmax-bureau-row,#dpmax-panel .dpmax-inquiry-tools{border-radius:16.25px!important}
    #dpmax-panel #dpmax-close{width:46px!important;height:46px!important;border-radius:18.75px!important;font-size:36px!important}
    @media(max-width:760px){
      #dpmax-panel{grid-template-columns:153px minmax(0,1fr)!important;grid-template-rows:88px auto auto auto minmax(0,1fr)!important}
      #dpmax-panel #dpmax-tabs{padding:18px 9px 12px!important}
      #dpmax-panel .dpmax-sidebar-brand{gap:8px;padding:0 5px 18px}
      #dpmax-panel .dpmax-sidebar-brand img{width:30px;height:30px}
      #dpmax-panel .dpmax-sidebar-brand .dpmax-brand-name{font-size:17px}
      #dpmax-panel .dpmax-tab{font-size:12px!important;padding:12px 9px!important}
      #dpmax-panel #dpmax-head{padding:14px 16px!important}
      #dpmax-panel #dpmax-report-meta{font-size:12px!important}
      #dpmax-panel #dpmax-report-meta strong{font-size:13px!important}
      #dpmax-panel #dpmax-tools{padding:10px 14px!important;gap:7px!important;flex-wrap:wrap!important}
      #dpmax-panel #dpmax-settings-button{width:44px!important;height:44px!important;min-height:44px!important;flex-basis:44px!important}
    }
    @media(max-width:520px){
      #dpmax-panel{grid-template-columns:104.4px minmax(0,1fr)!important}
      #dpmax-panel .dpmax-sidebar-brand{flex-direction:column;align-items:flex-start}
      #dpmax-panel .dpmax-sidebar-brand .dpmax-brand-name{font-size:15px}
      #dpmax-panel .dpmax-tab{font-size:10px!important;padding:10px 6px!important;min-height:48px!important}
      #dpmax-panel #dpmax-report-meta{font-size:10px!important}
    }
    /* Catapult floating panel: centered at 70% of the viewport */
    #dpmax-panel{inset:auto!important;left:50%!important;top:50%!important;transform:translate(-50%,-50%)!important;width:70vw!important;height:70vh!important;max-width:calc(100vw - 24px)!important;max-height:calc(100vh - 24px)!important;border:1px solid #394653!important;border-radius:22.5px!important;box-shadow:0 18px 54px #0008!important}

    /* Catapult compact floating-panel layout refinements */
    #dpmax-panel{grid-template-rows:64px 92px auto auto minmax(0,1fr)!important}
    #dpmax-panel #dpmax-tools{grid-column:2!important;grid-row:1!important;padding:10px 24px!important;gap:10px!important;border:0!important}
    #dpmax-panel #dpmax-search{flex:1 1 auto!important;min-width:160px!important;min-height:44px!important;height:44px!important;padding:10px 14px!important;font-size:15px!important}
    #dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table{min-height:44px!important;height:44px!important;padding:10px 15px!important;font-size:14px!important}
    #dpmax-panel #dpmax-head{grid-column:2!important;grid-row:2!important;align-items:flex-start!important;justify-content:flex-start!important;padding:10px 24px 12px!important;border:0!important;background:transparent!important}
    #dpmax-panel #dpmax-head .dpmax-header-left{display:block!important;gap:0!important}
    #dpmax-panel #dpmax-report-meta{display:flex!important;flex-direction:column!important;align-items:flex-start!important;gap:1px!important;font-size:12px!important;line-height:1.3!important}
    #dpmax-panel #dpmax-report-meta strong{font-size:18px!important;line-height:1.25!important}
    #dpmax-panel #dpmax-report-meta .dpmax-meta-provider{font-size:12px!important;color:#aebbc8!important}
    #dpmax-panel #dpmax-report-meta .dpmax-meta-date{font-size:11px!important;color:#8997a6!important}
    #dpmax-panel #dpmax-counts{grid-column:2!important;grid-row:3!important;gap:8px!important;padding:4px 24px 10px!important;margin:0!important;border:0!important}
    #dpmax-panel .dpmax-count-card{padding:10px 12px!important;min-height:0!important;border:1px solid #3b4b5a!important;border-radius:13.75px!important}
    #dpmax-panel .dpmax-count-value{font-size:27px!important;line-height:1.15!important}
    #dpmax-panel .dpmax-count-label{font-size:11px!important;line-height:1.25!important}
    #dpmax-panel #dpmax-summary{grid-column:2!important;grid-row:4!important;padding:0 24px 7px!important;border:0!important}
    #dpmax-panel #dpmax-list{grid-column:2!important;grid-row:5!important;padding:12px 24px 22px!important;border:0!important}
    #dpmax-panel #dpmax-head,#dpmax-panel #dpmax-tools,#dpmax-panel #dpmax-counts,#dpmax-panel #dpmax-summary,#dpmax-panel #dpmax-list{border-top:0!important;border-bottom:0!important}
    #dpmax-panel #dpmax-tabs{border:0!important}
    #dpmax-panel .dpmax-sidebar-footer{display:flex!important;flex-direction:column!important;align-items:flex-start!important;gap:10px!important;padding:12px 8px 4px!important;border-top:0!important}
    #dpmax-panel #dpmax-settings-button{display:flex!important;align-items:center!important;justify-content:flex-start!important;gap:9px!important;flex:0 0 auto!important;width:100%!important;height:42px!important;min-height:42px!important;padding:0 10px!important;border:1px solid #3b4856!important;border-radius:13.75px!important;background:#202a34!important;font-size:18px!important}
    #dpmax-panel #dpmax-settings-button span{font-size:13px!important;font-weight:650!important}
    #dpmax-panel #dpmax-settings-popover{position:fixed!important;left:260px!important;right:auto!important;bottom:76px!important;top:auto!important}
    #dpmax-close{position:fixed!important;z-index:2147483648!important;top:calc(15vh - 21px)!important;right:calc(15vw - 21px)!important;display:grid!important;place-items:center!important;width:44px!important;height:44px!important;min-height:44px!important;padding:0!important;border:1px solid #526171!important;border-radius:62.5%!important;background:#26313c!important;color:#f1f5f9!important;font-size:30px!important;font-weight:400!important;line-height:1!important;box-shadow:0 5px 16px #0006!important;cursor:pointer!important}
    #dpmax-close:hover{background:#354454!important;border-color:#71839a!important}
    @media(max-width:760px){
      #dpmax-panel{grid-template-rows:58px 82px auto auto minmax(0,1fr)!important}
      #dpmax-panel #dpmax-tools{padding:8px 12px!important;gap:6px!important}
      #dpmax-panel #dpmax-head{padding:8px 12px!important}
      #dpmax-panel #dpmax-counts{padding:4px 12px 8px!important;gap:6px!important}
      #dpmax-panel .dpmax-count-card{padding:8px!important}
      #dpmax-panel .dpmax-count-value{font-size:23px!important}
      #dpmax-panel .dpmax-count-label{font-size:9px!important}
      #dpmax-panel #dpmax-summary{padding:0 12px 6px!important}
      #dpmax-panel #dpmax-list{padding:10px 12px 16px!important}
      #dpmax-close{top:calc(15vh - 18px)!important;right:calc(15vw - 18px)!important;width:38px!important;height:38px!important;min-height:38px!important;font-size:26px!important}
    }
    
    /* Catapult requested layout update v2.0.34 */
    #dpmax-panel{grid-template-rows:auto minmax(0,1fr)!important}
    #dpmax-panel #dpmax-head{grid-column:2!important;grid-row:1!important;display:flex!important;align-items:center!important;gap:18px!important;padding:18px 28px!important;border:0!important;background:transparent!important}
    #dpmax-panel .dpmax-header-left{display:flex!important;align-items:center!important;gap:22px!important;flex:1!important;min-width:0!important}
    #dpmax-panel #dpmax-report-meta{display:flex!important;flex-direction:row!important;flex-wrap:wrap!important;align-items:center!important;column-gap:12px!important;row-gap:2px!important;font-size:15px!important;line-height:1.35!important}
    #dpmax-panel #dpmax-report-meta strong{flex:0 0 100%!important;font-size:22.5px!important;line-height:1.25!important}
    #dpmax-panel #dpmax-report-meta .dpmax-meta-provider{font-size:15px!important}
    #dpmax-panel #dpmax-report-meta .dpmax-meta-date{font-size:13.75px!important}
    #dpmax-panel #dpmax-search-wrap{display:flex!important;align-items:center!important;gap:9px!important;flex:1 1 280px!important;max-width:460px!important;min-width:150px!important;padding:0 14px!important;border:1px solid #3b4856!important;border-radius:13.75px!important;background:#101720!important;color:#aebbc8!important;font-size:23px!important}
    /* v2.0.49: header columns sized 20% / 60% / 20%. */
    #dpmax-panel #dpmax-head{display:grid!important;grid-template-columns:minmax(0,20fr) minmax(0,60fr) minmax(0,20fr)!important;align-items:center!important;gap:24px!important}
    #dpmax-panel #dpmax-header-column-1{grid-column:1!important;display:flex!important;align-items:center!important;min-width:0!important}
    #dpmax-panel #dpmax-header-column-2{grid-column:2!important;display:flex!important;align-items:center!important;justify-content:center!important;min-width:0!important}
    #dpmax-panel #dpmax-header-column-3{grid-column:3!important;display:flex!important;align-items:center!important;justify-content:flex-end!important;min-width:0!important}
    #dpmax-panel #dpmax-header-column-2 #dpmax-search-wrap{width:100%!important;max-width:none!important;min-width:0!important;box-sizing:border-box!important}
    /* v2.0.54: keep provider and report date on one line; give column 1 more room from column 2. */
    #dpmax-panel #dpmax-head{grid-template-columns:repeat(3,minmax(0,1fr))!important}
    #dpmax-panel #dpmax-report-meta{min-width:0!important}
    #dpmax-panel #dpmax-report-meta .dpmax-meta-provider,#dpmax-panel #dpmax-report-meta .dpmax-meta-date{white-space:nowrap!important;flex:0 0 auto!important}
    #dpmax-panel #dpmax-report-meta .dpmax-meta-provider::after{content:" |";white-space:pre!important}
    @media(max-width:760px){#dpmax-panel #dpmax-head{grid-template-columns:repeat(3,minmax(0,1fr))!important}}

    @media(max-width:760px){#dpmax-panel #dpmax-head{grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:12px!important}#dpmax-panel #dpmax-header-column-1{grid-column:1!important}#dpmax-panel #dpmax-header-column-2{grid-column:2!important;grid-row:1!important}#dpmax-panel #dpmax-header-column-3{grid-column:3!important;grid-row:1!important}#dpmax-panel #dpmax-header-column-2 #dpmax-search-wrap{max-width:none!important}}
    #dpmax-panel #dpmax-search{width:100%!important;min-width:0!important;height:48px!important;padding:10px 0!important;border:0!important;background:transparent!important;font-size:18.75px!important;outline:0!important}
    #dpmax-panel #dpmax-tools{display:none!important}
    #dpmax-panel #dpmax-close{position:static!important;flex:0 0 46px!important;width:46px!important;height:46px!important;min-height:46px!important;border:1px solid #526171!important;border-radius:62.5%!important;background:#26313c!important;font-size:30px!important;box-shadow:none!important}
    #dpmax-panel #dpmax-tabs{grid-column:1!important;grid-row:1/3!important;gap:12px!important;padding:20px 12px!important}
    #dpmax-panel .dpmax-tab{min-height:57.5px!important;padding:15px 16px!important;font-size:15px!important}
    #dpmax-panel .dpmax-sidebar-footer{margin-top:auto!important;padding-top:16px!important;border-top:1px solid #465363!important}
    #dpmax-panel #dpmax-settings-button{background:transparent!important;border:0!important;box-shadow:none!important}
    #dpmax-panel #dpmax-settings-button:not(:focus):not(:active){background:transparent!important;border-color:transparent!important}
    #dpmax-panel #dpmax-main-card{grid-column:2!important;grid-row:2!important;display:flex!important;flex-direction:column!important;min-width:0!important;min-height:0!important;margin:0 26px 24px 0!important;overflow:hidden!important;border:1px solid #394653!important;border-radius:17.5px!important;background:#1b222b!important}
    #dpmax-panel #dpmax-main-actions{display:flex!important;justify-content:flex-end!important;gap:10px!important;padding:14px 18px!important;border-bottom:1px solid #465363!important}
    #dpmax-panel #dpmax-main-actions button{min-height:44px!important;padding:10px 16px!important;font-size:14px!important}
    #dpmax-panel #dpmax-counts{display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr))!important;gap:12px!important;padding:16px 18px!important;margin:0!important;justify-content:center!important}
    #dpmax-panel .dpmax-count-card{display:flex!important;align-items:center!important;justify-content:center!important;gap:12px!important;min-width:0!important;min-height:76px!important;padding:12px 16px!important;border:1px solid #3b4b5a!important;border-radius:13.75px!important;background:#202832!important}
    #dpmax-panel .dpmax-count-value{display:flex!important;align-items:center!important;justify-content:center!important;flex:0 0 auto!important;min-width:32px!important;height:42px!important;margin:0!important;font-size:36px!important;line-height:42px!important;font-weight:800!important}
    #dpmax-panel .dpmax-count-label{display:flex!important;flex-direction:column!important;justify-content:center!important;flex:0 1 auto!important;min-width:0!important;max-width:92px!important;height:42px!important;font-size:13px!important;line-height:1.05!important;letter-spacing:0!important;text-transform:none!important;overflow-wrap:anywhere!important}
    #dpmax-panel #dpmax-summary{padding:0 18px 8px!important}
    #dpmax-panel #dpmax-list{flex:1!important;min-height:0!important;padding:12px 18px 20px!important;overflow:auto!important}
    @media(max-width:1050px){#dpmax-panel #dpmax-counts{grid-template-columns:repeat(2,minmax(0,1fr))!important}}
    @media(max-width:760px){#dpmax-panel #dpmax-head{flex-wrap:wrap!important;padding:12px!important}#dpmax-panel .dpmax-header-left{flex-wrap:wrap!important;gap:10px!important}#dpmax-panel #dpmax-main-card{margin:0 10px 12px!important}#dpmax-panel #dpmax-counts{grid-template-columns:repeat(2,minmax(0,1fr))!important;padding:10px!important}#dpmax-panel .dpmax-count-card{padding:9px!important}#dpmax-panel .dpmax-count-value{font-size:30px!important}#dpmax-panel .dpmax-count-label{font-size:11px!important}}


    /* Catapult brand and main-card spacing v2.0.35 */
    #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand{display:flex!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;align-self:stretch!important;width:100%!important;box-sizing:border-box!important;gap:12px!important;min-height:0!important;padding:8px 0 28px!important;text-align:center!important}
    #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand img{display:block!important;width:76px!important;height:76px!important;max-width:100%!important;object-fit:contain!important;margin:0 auto!important}
    #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand .dpmax-brand-name{display:block!important;width:100%!important;font-size:32px!important;line-height:1.15!important;font-weight:900!important;letter-spacing:-.02em!important;text-align:center!important}
    #dpmax-panel #dpmax-main-card{width:100%!important;max-width:none!important;box-sizing:border-box!important;margin:0!important;padding:28px!important}
    #dpmax-panel #dpmax-main-card #dpmax-main-actions{padding:0 0 14px!important}
    #dpmax-panel #dpmax-main-card #dpmax-list{padding:12px 0 0!important}
    /* v2.0.44: isolate the account list in its own container. */
    #dpmax-panel #dpmax-list-container{display:flex!important;flex:1 1 auto!important;flex-direction:column!important;min-width:0!important;min-height:0!important;margin-top:12px!important;padding:12px!important;overflow:hidden!important;border:1px solid #394653!important;border-radius:13.75px!important;background:#141a21!important;box-sizing:border-box!important}
    #dpmax-panel #dpmax-list-container #dpmax-list{flex:1 1 auto!important;min-height:0!important;padding:0!important;margin:0!important;overflow:auto!important;border:0!important;background:transparent!important;box-sizing:border-box!important}
    @media(max-width:760px){
      #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand{flex-direction:column!important;align-items:center!important;padding:8px 0 22px!important}
      #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand img{width:60px!important;height:60px!important}
      #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand .dpmax-brand-name{font-size:25px!important;text-align:center!important}
      #dpmax-panel #dpmax-main-card{margin:0!important;padding:28px!important}
    }





    /* Transparent report cards and list spacing v2.0.42 */
    #dpmax-panel #dpmax-list{padding:28px 28px 28px 0!important}
    #dpmax-panel #dpmax-list .dpmax-card,
    #dpmax-panel #dpmax-list .dpmax-account-card.dpmax-open-negative,
    #dpmax-panel #dpmax-list .dpmax-account-card.dpmax-open-positive,
    #dpmax-panel #dpmax-list .dpmax-account-card.dpmax-open-neutral{background:transparent!important}
    /* Remove horizontal padding from report header and count strip v2.0.41 */
    #dpmax-panel #dpmax-content-container>#dpmax-head{padding-left:0!important;padding-right:0!important}
    #dpmax-panel #dpmax-content-container>#dpmax-counts{padding-left:0!important;padding-right:0!important}
    /* Remove vertical padding from report header and count strip v2.0.40 */
    #dpmax-panel #dpmax-content-container>#dpmax-head{padding-top:0!important;padding-bottom:0!important}
    #dpmax-panel #dpmax-content-container>#dpmax-counts{padding-top:0!important;padding-bottom:0!important}
    /* Inner spacing for unified report container v2.0.39 */
    #dpmax-panel #dpmax-content-container{padding:38px!important;box-sizing:border-box!important}
    /* Unified report content container v2.0.38 */
    #dpmax-panel #dpmax-content-container{grid-column:2!important;grid-row:1!important;display:grid!important;grid-template-columns:minmax(0,1fr)!important;grid-template-rows:auto auto minmax(0,1fr)!important;min-width:0!important;min-height:0!important;width:100%!important;height:100%!important;overflow:hidden!important}
    #dpmax-panel #dpmax-content-container>#dpmax-head{grid-column:1!important;grid-row:1!important;min-width:0!important}
    #dpmax-panel #dpmax-content-container>#dpmax-counts{grid-column:1!important;grid-row:2!important;min-width:0!important}
    #dpmax-panel #dpmax-content-container>#dpmax-main-card{grid-column:1!important;grid-row:3!important;min-width:0!important;min-height:0!important}
    /* Catapult brand alignment and card spacing v2.0.37 */
    #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand{display:flex!important;flex-direction:row!important;align-items:center!important;justify-content:center!important;gap:12px!important;width:100%!important;text-align:center!important}
    #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand img{display:block!important;flex:0 0 54px!important;width:54px!important;height:54px!important;margin:0!important}
    #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand .dpmax-brand-name{display:block!important;flex:0 1 auto!important;width:auto!important;margin:0!important;text-align:left!important;white-space:nowrap!important}
    #dpmax-panel #dpmax-main-card{width:auto!important;max-width:none!important;box-sizing:border-box!important;margin:28px!important;padding:28px!important}
    #dpmax-panel #dpmax-main-card #dpmax-main-actions{margin:0 -28px!important;padding:0 28px 14px!important;border-bottom:1px solid #465363!important}
    @media(max-width:760px){
      #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand{flex-direction:row!important;align-items:center!important;justify-content:center!important;gap:7px!important;padding:8px 0 22px!important}
      #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand img{flex:0 0 38px!important;width:38px!important;height:38px!important}
      #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand .dpmax-brand-name{font-size:19px!important;text-align:left!important}
      #dpmax-panel #dpmax-main-card{margin:28px!important;padding:28px!important}
    }
    @media(max-width:520px){
      #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand{flex-direction:row!important;align-items:center!important}
    }

    /* Catapult controls and live-view spacing v2.0.36 */
    #dpmax-panel #dpmax-head{grid-column:2!important;grid-row:1!important;position:relative!important}
    #dpmax-panel #dpmax-head>div:last-of-type{margin-left:auto!important;display:flex!important;align-items:center!important;justify-content:flex-end!important}
    #dpmax-panel #dpmax-head button#dpmax-close{display:inline-grid!important;place-items:center!important;width:42px!important;height:42px!important;margin:0!important;padding:0!important;font-size:34px!important;line-height:1!important}
    #dpmax-launcher img{display:block!important;width:100px!important;height:100px!important;max-width:100%!important;object-fit:contain!important;pointer-events:none!important}
    #dpmax-panel #dpmax-counts .dpmax-count-label{font-size:18px!important;line-height:1.2!important;max-width:none!important}
    #dpmax-panel #dpmax-counts .dpmax-count-value{font-size:36px!important}
    #dpmax-panel #dpmax-main-card{margin:0!important;padding:28px!important;box-sizing:border-box!important}
    #dpmax-panel #dpmax-main-card #dpmax-list{margin:0!important;padding:12px 0 0!important}
    #dpmax-panel #dpmax-main-card #dpmax-summary{margin:0!important;padding:0 0 10px!important}

    /* Catapult layout refinement v2.0.34 */
    #dpmax-panel{width:min(96vw,1600px)!important;height:82vh!important;max-width:calc(100vw - 20px)!important;max-height:calc(100vh - 20px)!important;grid-template-rows:auto auto minmax(0,1fr)!important}
    #dpmax-panel #dpmax-head{grid-column:2!important;grid-row:1!important}
    #dpmax-panel #dpmax-tabs{grid-column:1!important;grid-row:1/4!important}
    #dpmax-panel #dpmax-counts{grid-column:2!important;grid-row:2!important;display:grid!important;grid-template-columns:repeat(5,minmax(0,1fr))!important;flex-wrap:nowrap!important;gap:10px!important;padding:8px 26px 16px!important;overflow:visible!important}
    #dpmax-panel .dpmax-count-card{min-width:0!important;width:auto!important;padding:10px 12px!important;gap:9px!important}
    #dpmax-panel .dpmax-count-value{font-size:36px!important}
    #dpmax-panel .dpmax-count-label{font-size:13px!important;max-width:92px!important}
    #dpmax-panel #dpmax-main-card{grid-column:2!important;grid-row:3!important;min-height:0!important}
    /* Increase general interface typography by 25%; leave account/inquiry record cards untouched. */
    #dpmax-panel #dpmax-report-meta{font-size:18.75px!important}
    #dpmax-panel #dpmax-report-meta strong{font-size:28.125px!important;line-height:1.25!important;width:100%!important;min-width:0!important;max-width:100%!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;flex:0 0 100%!important;box-sizing:border-box!important}
    #dpmax-panel #dpmax-report-meta .dpmax-meta-provider{font-size:18.75px!important}
    #dpmax-panel #dpmax-report-meta .dpmax-meta-date{font-size:17.2px!important}
    #dpmax-panel #dpmax-search{font-size:23.4px!important}
    #dpmax-panel #dpmax-main-actions button{font-size:17.5px!important}
    #dpmax-panel .dpmax-tab{font-size:18.75px!important;min-height:72px!important;padding:18px 20px!important}
    #dpmax-panel #dpmax-summary{font-size:20.6px!important}
    #dpmax-panel .dpmax-section-heading{font-size:18.75px!important}
    #dpmax-panel .dpmax-empty{font-size:22.5px!important}
    #dpmax-panel .dpmax-inquiry-tools label,#dpmax-panel .dpmax-sort-label,#dpmax-panel .dpmax-date-hint{font-size:18.75px!important}
    #dpmax-panel .dpmax-date-input,#dpmax-panel #dpmax-inquiry-sort,#dpmax-panel .dpmax-calendar-button{font-size:20.6px!important}
    #dpmax-panel #dpmax-settings-button span{font-size:16.25px!important}
    #dpmax-panel #dpmax-settings-popover{font-size:125%!important}
    @media(max-width:900px){
      #dpmax-panel{width:98vw!important;height:88vh!important}
      #dpmax-panel #dpmax-counts{grid-template-columns:repeat(5,minmax(0,1fr))!important;gap:5px!important;padding:6px 8px 12px!important}
      #dpmax-panel .dpmax-count-card{padding:7px 5px!important;gap:5px!important}
      #dpmax-panel .dpmax-count-value{font-size:27px!important}
      #dpmax-panel .dpmax-count-label{font-size:10px!important;max-width:65px!important}
    }
    /* v2.0.43: account cards use transparent backgrounds and no inner padding. */
    #dpmax-panel .dpmax-account-card,
    #dpmax-panel .dpmax-account-card.dpmax-open-negative,
    #dpmax-panel .dpmax-account-card.dpmax-open-positive,
    #dpmax-panel .dpmax-account-card.dpmax-open-neutral{
      background:transparent!important;
      padding:0!important;
    }


    /* v2.0.59: header spacing, borderless search, larger search icon, softer corners. */
    #dpmax-panel #dpmax-content-container>#dpmax-head{margin-bottom:28px!important}
    #dpmax-panel #dpmax-search-wrap{border:0!important;box-shadow:none!important;border-radius:22px!important}
    #dpmax-panel #dpmax-search-wrap>span{font-size:36px!important;line-height:1!important;flex:0 0 auto!important}
    #dpmax-panel #dpmax-search{border:0!important;outline:0!important;box-shadow:none!important;border-radius:22px!important}
    #dpmax-panel{border-radius:28px!important}
    #dpmax-panel #dpmax-main-card{border-radius:28px!important}
    #dpmax-panel #dpmax-list-container{border-radius:24px!important}
    #dpmax-panel .dpmax-card,
    #dpmax-panel .dpmax-count-card,
    #dpmax-panel .dpmax-empty,
    #dpmax-panel .dpmax-tab,
    #dpmax-panel .dpmax-bureau-row,
    #dpmax-panel .dpmax-inquiry-tools,
    #dpmax-panel #dpmax-copy-table,
    #dpmax-panel #dpmax-api-table,
    #dpmax-panel #dpmax-inquiry-sort,
    #dpmax-panel .dpmax-date-input,
    #dpmax-panel .dpmax-calendar-button,
    #dpmax-panel #dpmax-settings-popover,
    #dpmax-panel .dpmax-settings-section,
    #dpmax-panel .dpmax-display-mode-choice button,
    #dpmax-panel #dpmax-view-raw-json{border-radius:22px!important}
    #dpmax-panel .dpmax-pill,
    #dpmax-panel .dpmax-inquiry-help,
    #dpmax-panel #dpmax-close,
    #dpmax-panel #dpmax-settings-button{border-radius:999px!important}

    /* v2.0.60: add vertical padding to header columns 1 and 3. */
    #dpmax-panel #dpmax-header-column-1,
    #dpmax-panel #dpmax-header-column-3{padding-block:16px!important}

    /* v2.0.61: make the search field occupy all available column-2 width. */
    #dpmax-panel #dpmax-header-column-2{width:100%!important;min-width:0!important;justify-content:stretch!important}
    #dpmax-panel #dpmax-header-column-2 #dpmax-search-wrap{width:100%!important;max-width:none!important;min-width:0!important;flex:1 1 100%!important;box-sizing:border-box!important}
    #dpmax-panel #dpmax-header-column-2 #dpmax-search{width:100%!important;min-width:0!important;flex:1 1 auto!important;box-sizing:border-box!important}

    /* v2.0.62: increase inner search-bar padding to 20px. */
    #dpmax-panel #dpmax-header-column-2 #dpmax-search-wrap{padding:20px!important;box-sizing:border-box!important}
    #dpmax-panel #dpmax-header-column-2 #dpmax-search{padding:0!important}

    /* v2.0.63: remove padding from header columns 1 and 2; keep search-field inner padding. */
    #dpmax-panel #dpmax-header-column-1,
    #dpmax-panel #dpmax-header-column-2{padding:0!important}

    /* v2.0.64: tighter 14px search padding and fully rounded search-bar edges. */
    #dpmax-panel #dpmax-header-column-2 #dpmax-search-wrap{padding:14px!important;border-radius:999px!important}
    #dpmax-panel #dpmax-header-column-2 #dpmax-search{padding:0!important;border-radius:999px!important}

    /* v2.0.65: reduce header column 1's grid share by 20%. */
    #dpmax-panel #dpmax-head{grid-template-columns:minmax(0,.8fr) minmax(0,1fr) minmax(0,1fr)!important}

    /* v2.0.66: reduce column 1 another 25% and add a divider before column 2. */
    #dpmax-panel #dpmax-head{grid-template-columns:minmax(0,.6fr) minmax(0,1fr) minmax(0,1fr)!important}
    #dpmax-panel #dpmax-header-column-1{border-right:1px solid #526171!important;padding-right:12px!important;box-sizing:border-box!important}

    /* v2.0.67: slightly widen column 1 and add horizontal breathing room around the search icon. */
    #dpmax-panel #dpmax-head{grid-template-columns:minmax(0,.63fr) minmax(0,1fr) minmax(0,1fr)!important}
    #dpmax-panel #dpmax-header-column-2 #dpmax-search-wrap>span{padding-inline:6px!important;box-sizing:content-box!important}

    /* v2.0.68: remove the header divider, add left icon spacing, and separate counts from content. */
    #dpmax-panel #dpmax-header-column-1{border-right:0!important}
    #dpmax-panel #dpmax-header-column-2 #dpmax-search-wrap>span{padding-left:14px!important;padding-right:6px!important}
    #dpmax-panel #dpmax-counts{margin-bottom:28px!important}

    /* v2.0.69: keep the list wrapper visually unstyled. */
    #dpmax-panel #dpmax-list-container{border:0!important;background:transparent!important;padding:0!important;margin:0!important;box-shadow:none!important}

    /* v2.0.75: apply 28px padding only above the account list. */
    #dpmax-panel #dpmax-header-column-3{padding-top:0!important}
    #dpmax-panel #dpmax-list{padding:28px 0 0!important}
    #dpmax-panel #dpmax-list .dpmax-account-card{padding:28px!important;margin:0 16px 16px 0!important;box-sizing:border-box!important}
    #dpmax-panel #dpmax-main-card #dpmax-list .dpmax-account-card{padding:28px!important}
    #dpmax-panel article.dpmax-card.dpmax-account-card{padding:28px!important}
    #dpmax-panel #dpmax-main-card #dpmax-list article.dpmax-card.dpmax-account-card{padding:28px!important}
    #dpmax-panel #dpmax-main-card #dpmax-list{padding:28px 28px 0!important}
    /* v2.0.83: remove the account cards' right-side margin. */
    #dpmax-panel #dpmax-list .dpmax-account-card{margin-right:0!important}


    /* v2.0.76: remove right-side spacing and borders from the report/list containers. */
    #dpmax-panel #dpmax-main-card{padding-right:0!important;border:0!important}
    #dpmax-panel #dpmax-list-container{padding-right:0!important;border:0!important}

    /* v2.0.77: place the action bar in the third column of a three-column wrapper. */
    #dpmax-panel #dpmax-action-grid{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:0!important;width:100%!important;min-width:0!important;box-sizing:border-box!important}
    #dpmax-panel .dpmax-action-column{min-width:0!important;box-sizing:border-box!important}
    #dpmax-panel .dpmax-action-column-3{display:flex!important;justify-content:flex-end!important;align-items:flex-start!important}
    #dpmax-panel #dpmax-action-grid #dpmax-main-actions{width:100%!important;min-width:0!important;box-sizing:border-box!important;margin:0!important;padding:0!important;border:0!important;justify-content:flex-end!important}

    /* v2.0.78: add 28px of right-side inset to the third action column. */
    #dpmax-panel #dpmax-action-grid .dpmax-action-column-3{padding-right:28px!important}

    /* v2.0.79: full-width divider below the three-column action area; scroll on the outer list wrapper. */
    #dpmax-panel #dpmax-action-grid{padding-bottom:22px!important;margin-bottom:0!important;border-bottom:2px solid #657486!important}
    #dpmax-panel #dpmax-list-container{flex:1 1 auto!important;min-height:0!important;overflow-y:auto!important;overflow-x:hidden!important;scrollbar-gutter:stable!important}
    #dpmax-panel #dpmax-list-container #dpmax-list{flex:0 0 auto!important;min-height:auto!important;overflow:visible!important}

    /* v2.0.80: remove the left inset from the main report content. */
    #dpmax-panel #dpmax-main-card{padding-left:0!important}
    #dpmax-panel #dpmax-action-grid{padding-left:0!important}
    #dpmax-panel #dpmax-list-container{padding-left:0!important}

    /* v2.0.88: fixed-width first header column; report-name length cannot resize it. */
    #dpmax-panel #dpmax-head{grid-template-columns:320px minmax(0,1fr) 46px!important}
    #dpmax-panel #dpmax-header-column-1{width:320px!important;min-width:320px!important;max-width:320px!important;flex:0 0 320px!important;box-sizing:border-box!important}
    #dpmax-panel #dpmax-header-column-2{min-width:0!important}
    #dpmax-panel #dpmax-header-column-3{width:46px!important;min-width:46px!important;max-width:46px!important;justify-content:flex-end!important}
    @media(max-width:760px){
      #dpmax-panel #dpmax-head{grid-template-columns:240px minmax(0,1fr) 46px!important}
      #dpmax-panel #dpmax-header-column-1{width:240px!important;min-width:240px!important;max-width:240px!important;flex:0 0 240px!important}
    }

    /* v2.0.90: size column 1 to its metadata text; split remaining space equally. */
    #dpmax-panel #dpmax-head{display:grid!important;grid-template-columns:max-content minmax(0,1fr) minmax(0,1fr)!important;align-items:center!important}
    #dpmax-panel #dpmax-header-column-1{width:max-content!important;min-width:max-content!important;max-width:none!important;flex:none!important;box-sizing:border-box!important}
    #dpmax-panel #dpmax-report-meta{width:max-content!important;max-width:none!important;overflow:visible!important;overflow-wrap:normal!important}
    #dpmax-panel #dpmax-report-meta strong,
    #dpmax-panel #dpmax-report-meta .dpmax-meta-provider{width:max-content!important;min-width:max-content!important;max-width:none!important;flex:none!important;white-space:nowrap!important;overflow:visible!important;text-overflow:clip!important}
    #dpmax-panel #dpmax-header-column-2,
    #dpmax-panel #dpmax-header-column-3{width:auto!important;min-width:0!important;max-width:none!important;flex:initial!important;box-sizing:border-box!important}
    #dpmax-panel #dpmax-header-column-2{grid-column:2!important;grid-row:1!important}
    #dpmax-panel #dpmax-header-column-3{grid-column:3!important;grid-row:1!important;justify-content:flex-end!important}

    /* v2.0.91: keep report name above the provider/date span. */
    #dpmax-panel #dpmax-report-meta{display:flex!important;flex-direction:column!important;align-items:flex-start!important;gap:3px!important}
    #dpmax-panel #dpmax-report-meta strong{display:block!important;width:max-content!important;max-width:none!important;min-width:0!important;flex:none!important;white-space:nowrap!important}
    #dpmax-panel #dpmax-report-meta .dpmax-meta-provider{display:block!important;width:max-content!important;max-width:none!important;min-width:0!important;flex:none!important;white-space:nowrap!important}

    /* v2.0.92: remove scrollbar track background and arrow buttons. */
    #dpmax-panel *{scrollbar-color:#526173 transparent!important}
    #dpmax-panel *::-webkit-scrollbar-track{background:transparent!important}
    #dpmax-panel *::-webkit-scrollbar-button{display:none!important;width:0!important;height:0!important}
    #dpmax-panel *::-webkit-scrollbar-corner{background:transparent!important}
    /* v2.0.93: apply requested dark surface colors. */
     /* v2.0.95: update sidebar button and search surfaces. */
     /* v2.0.96: active-only sidebar buttons and unified border color. */
     /* v2.0.97: set card surfaces to the requested color. */
     #dpmax-panel .dpmax-card,
     #dpmax-panel .dpmax-account-card,
     #dpmax-panel .dpmax-count-card,
     #dpmax-panel .dpmax-inquiry-tools,
     #dpmax-panel .dpmax-empty{background:#1C1C21!important}

     #dpmax-panel #dpmax-tabs .dpmax-tab{background:transparent!important;border:0!important}
     #dpmax-panel #dpmax-tabs .dpmax-tab[aria-selected="true"],
     #dpmax-panel #dpmax-tabs .dpmax-tab.dp-active{background:#1C1C1E!important}

     /* ========================================================================
      * FLOATING PANEL SIZE — LAPTOP BASELINE
      * Standard desktop/laptop size: 1080px wide × 720px high.
      * Tuned for a ThinkPad T14-class laptop with the browser window using
      * roughly 75% of the available screen area.
      *
      * The panel keeps this exact size whenever the viewport can fit it.
      * On smaller browser windows, max-width/max-height shrink it just enough
      * to preserve a 16px breathing margin; the panel's inner content scrolls.
      * Adjust width and height here to change the normal desktop panel size.
      * ======================================================================== */
     #dpmax-panel{
       width:1080px!important;
       height:720px!important;
       max-width:calc(100vw - 32px)!important;
       max-height:calc(100vh - 32px)!important;
       box-sizing:border-box!important;
       left:50%!important;
       top:50%!important;
       transform:translate(-50%,-50%)!important;
     }
     #dpmax-panel *{border-color:#27272E!important}

     #dpmax-panel #dpmax-tabs .dpmax-tab{background:#1C1C1E!important;border:0!important}
     #dpmax-panel #dpmax-tabs .dpmax-tab:hover,
     #dpmax-panel #dpmax-tabs .dpmax-tab[aria-selected="true"]{border:0!important}
     #dpmax-panel #dpmax-search-wrap{background:#18181C!important}

    #dpmax-panel{background:#111114!important}
    #dpmax-panel #dpmax-tabs{background:#0B0B0D!important}
    #dpmax-panel #dpmax-content-container{background:#111114!important}
    #dpmax-panel #dpmax-main-card{background:#18181C!important}
    #dpmax-panel .dpmax-card,
    #dpmax-panel .dpmax-account-card,
    #dpmax-panel .dpmax-count-card,
    #dpmax-panel .dpmax-inquiry-tools{background:#1C1C21!important}
     /* v2.0.98: sidebar button color only for active or triggered states. */
     #dpmax-panel #dpmax-tabs .dpmax-tab{background:transparent!important;border:0!important}
     #dpmax-panel #dpmax-tabs .dpmax-tab:hover,
     #dpmax-panel #dpmax-tabs .dpmax-tab:focus-visible,
     #dpmax-panel #dpmax-tabs .dpmax-tab:active,
     #dpmax-panel #dpmax-tabs .dpmax-tab[aria-selected="true"],
     #dpmax-panel #dpmax-tabs .dpmax-tab.dp-active{background:#1C1C1E!important}

     /* v2.0.103: move the nav background onto the sidebar wrapper. */
     #dpmax-panel #dpmax-sidebar{box-sizing:border-box!important;padding:28px!important;background:#0B0B0D!important}
     #dpmax-panel #dpmax-sidebar>#dpmax-tabs{padding:0!important;box-sizing:border-box!important;background:transparent!important}

     /* v2.0.104: align the Catapult brand to the left side of the nav. */
     #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand{justify-content:flex-start!important;text-align:left!important}
     #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand img{margin-left:0!important;margin-right:0!important}
     #dpmax-panel #dpmax-tabs .dpmax-sidebar-brand .dpmax-brand-name{text-align:left!important}

     /* v2.0.105: remove the right inset from sidebar navigation buttons. */
      /* v2.0.106: increase the sidebar wrapper's right padding by 8px. */
      /* v2.0.107: restore the sidebar wrapper's right padding to 28px. */
      /* v2.0.108: reduce sidebar grid widths by 10% at each breakpoint. */
     #dpmax-panel #dpmax-sidebar-nav .dpmax-tab,
     #dpmax-panel .dpmax-sidebar-nav .dpmax-tab{padding-right:0!important}

      /* v2.0.114: remove spacing around each accordion card without changing its internal row or expanded-panel padding. */
      #dpmax-panel #dpmax-main-card #dpmax-list article.dpmax-card.dpmax-account-card{margin:0!important;padding:0!important}

      /* v2.0.115: remove list inset and square the account accordion edges. */
      #dpmax-panel #dpmax-main-card #dpmax-list{padding:0!important}
      #dpmax-panel #dpmax-main-card #dpmax-list article.dpmax-card.dpmax-account-card{border-radius:0!important}

      /* v2.0.116: square the account row button and use the requested charcoal background. */
      #dpmax-panel #dpmax-main-card #dpmax-list button.dpmax-account-row{border-radius:0!important;background:#18181C!important}
      #dpmax-panel #dpmax-main-card #dpmax-list button.dpmax-account-row:hover{background:#18181C!important}

      /* v2.0.118: each bureau status dot occupies its own grid column. */
      #dpmax-panel{
        width:1242px!important;
        max-width:calc(100vw - 32px)!important;
      }
      #dpmax-panel #dpmax-main-card #dpmax-list article.dpmax-card.dpmax-account-card{
        display:block!important;width:100%!important;box-sizing:border-box!important;
        border:0!important;border-bottom:1px solid #38383F!important;border-radius:0!important;
      }
      #dpmax-panel #dpmax-main-card #dpmax-list button.dpmax-account-row{
        display:grid!important;
        grid-template-columns:minmax(0,25ch) minmax(0,30ch) max-content 18px 18px 18px 18px!important;
        column-gap:18px!important;width:100%!important;
        border:0!important;border-radius:0!important;background:#18181C!important;
        font-size:18px!important;
      }
      #dpmax-panel #dpmax-main-card #dpmax-list button.dpmax-account-row:hover{
        border:0!important;background:#18181C!important;
      }
      #dpmax-panel #dpmax-main-card #dpmax-list .dpmax-account-name{max-width:25ch!important;font-size:18px!important}
      #dpmax-panel #dpmax-main-card #dpmax-list .dpmax-account-number{max-width:30ch!important;font-size:18px!important}
      #dpmax-panel #dpmax-main-card #dpmax-list .dpmax-account-balance{font-size:18px!important}
      #dpmax-panel #dpmax-main-card #dpmax-list .dpmax-bureau-dot{grid-row:1!important;align-self:center!important;justify-self:center!important}
      #dpmax-panel #dpmax-main-card #dpmax-list .dpmax-account-chevron{grid-column:7!important;font-size:18px!important}
      #dpmax-panel #dpmax-main-card #dpmax-list .dpmax-account-expanded{border:0!important;border-radius:0!important}


  `;
  const style=document.createElement('style');style.textContent=css;document.head.appendChild(style);
  const backdrop=document.createElement('div');backdrop.id='dpmax-backdrop';
  const DP_CAT_HAPPY='https://raw.githubusercontent.com/doreso999-crypto/disputeproMAX/main/cat-happy%20(1).png.crdownload';
  const DP_CAT_CRYING='https://raw.githubusercontent.com/doreso999-crypto/disputeproMAX/main/cat-crying%20(1).png.crdownload';
  /* Restore the original happy/sad Catapult launcher artwork from the repository. */
  launcher.innerHTML='<img src="'+DP_CAT_HAPPY+'" alt="Catapult">';
  /* Launcher was created at the start of boot(). */
  const panel=document.createElement('section');panel.id='dpmax-panel';
  panel.innerHTML=`
    <header id="dpmax-head">
      <div class="dpmax-header-left"><div id="dpmax-report-meta">Waiting for report details…</div></div>
      <div><button id="dpmax-close" type="button" aria-label="Close">×</button></div>
    </header>
    <div id="dpmax-tools"><input id="dpmax-search" type="search" placeholder="Search" aria-label="Search"><button id="dpmax-copy-table" type="button">Copy</button><button id="dpmax-api-table" type="button">Full Table</button><button id="dpmax-settings-button" type="button" aria-label="Settings" aria-expanded="false" title="Settings">⚙ <span>Settings</span></button>
      <div id="dpmax-settings-popover" role="group" aria-label="Settings">
        <div class="dpmax-settings-section"><strong>Display format</strong><span class="dpmax-settings-label">Choose how negative accounts are displayed.</span>
          <div class="dpmax-display-mode-choice">
            <button type="button" data-display-mode="simple" aria-pressed="false">Simple mode</button>
            <button type="button" data-display-mode="detailed" aria-pressed="true">Detailed mode</button>
          </div>
          <strong>Raw API response</strong><span class="dpmax-settings-label">View the latest provider response captured in any DisputeProMAX tab. Raw data expires after 30 minutes.</span><button id="dpmax-view-raw-json" type="button">View Raw JSON</button>
          <strong>Appearance</strong><span class="dpmax-settings-label">Button color</span>
          <div class="dpmax-button-color-choice">
            <button data-button-color-choice="blue" aria-label="Blue" aria-pressed="true"><i></i></button><button data-button-color-choice="gray" aria-label="Gray"><i></i></button>
            <button data-button-color-choice="violet" aria-label="Violet"><i></i></button><button data-button-color-choice="teal" aria-label="Teal"><i></i></button>
            <button data-button-color-choice="rose" aria-label="Rose"><i></i></button><button data-button-color-choice="amber" aria-label="Amber"><i></i></button>
            <button data-button-color-choice="emerald" aria-label="Emerald"><i></i></button><button data-button-color-choice="indigo" aria-label="Indigo"><i></i></button>
            <button data-button-color-choice="sky" aria-label="Sky"><i></i></button><button data-button-color-choice="orange" aria-label="Orange"><i></i></button>
          </div>
        </div>
      </div>
    </div>
    <div id="dpmax-counts">
      <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-negative-count">—</span><span class="dpmax-count-label">Negative Accounts</span></div>
      <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-negative-item-count">—</span><span class="dpmax-count-label">Negative Items</span></div>
      <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-inquiry-count">—</span><span class="dpmax-count-label">Inquiries</span></div>
      <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-new-hard-count">—</span><span class="dpmax-count-label">New Hard Inquiries</span></div>
      <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-bankruptcy-count">—</span><span class="dpmax-count-label">Bankruptcy</span></div>
    </div>
    <div id="dpmax-sidebar">
      <nav id="dpmax-tabs" role="tablist" aria-label="Data categories">
        <div class="dpmax-sidebar-brand"><img src="${DP_CAT_HAPPY}" alt="" draggable="false"><span class="dpmax-brand-name">Catapult</span></div>
        <div class="dpmax-sidebar-nav">
          <button class="dpmax-tab dp-active" data-tab="negatives" role="tab" aria-selected="true">Negative Accounts</button>
          <button class="dpmax-tab" data-tab="open-accounts" role="tab" aria-selected="false">Open Accounts</button>
          <button class="dpmax-tab" data-tab="inquiries" role="tab" aria-selected="false">Inquiries</button>
          <button class="dpmax-tab" data-tab="new-hard" role="tab" aria-selected="false">New Hard Inquiries</button>
        </div>
        <div class="dpmax-sidebar-footer"><span class="dpmax-version">v2.0.83</span></div>
      </nav>
    </div>
    <div id="dpmax-summary">Waiting for your MyFreeScoreNow report…</div>
    <main id="dpmax-list"><div class="dpmax-empty">Open your MFSN credit report to load your data.</div></main>
    
  `;
  const closeButton=panel.querySelector('#dpmax-close');
  /* Catapult layout: metadata/search row and one unified content card. */
  const headerLeft=panel.querySelector('.dpmax-header-left');
  headerLeft.id='dpmax-header-column-1';
  const searchWrap=document.createElement('label');searchWrap.id='dpmax-search-wrap';searchWrap.innerHTML='<span aria-hidden="true">⌕</span>';
  searchWrap.append(panel.querySelector('#dpmax-search'));
  const headerSearchColumn=document.createElement('div');headerSearchColumn.id='dpmax-header-column-2';
  headerSearchColumn.append(searchWrap);
  const headerCloseColumn=panel.querySelector('#dpmax-close').parentElement;
  headerCloseColumn.id='dpmax-header-column-3';
  headerLeft.after(headerSearchColumn);
  const mainCard=document.createElement('section');mainCard.id='dpmax-main-card';
  const actionBar=document.createElement('div');actionBar.id='dpmax-main-actions';
  actionBar.append(panel.querySelector('#dpmax-copy-table'),panel.querySelector('#dpmax-api-table'));
  const actionGrid=document.createElement('div');actionGrid.id='dpmax-action-grid';
  const actionColumn1=document.createElement('div');actionColumn1.className='dpmax-action-column dpmax-action-column-1';
  const actionColumn2=document.createElement('div');actionColumn2.className='dpmax-action-column dpmax-action-column-2';
  const actionColumn3=document.createElement('div');actionColumn3.className='dpmax-action-column dpmax-action-column-3';
  actionColumn3.append(actionBar);
  actionGrid.append(actionColumn1,actionColumn2,actionColumn3);
  const counts=panel.querySelector('#dpmax-counts'),summaryNode=panel.querySelector('#dpmax-summary'),listNode=panel.querySelector('#dpmax-list');
  /* Place the report list inside its own bordered container. */
  const listContainer=document.createElement('section');listContainer.id='dpmax-list-container';
  listContainer.append(listNode);
  mainCard.append(actionGrid,summaryNode,listContainer);
  /* Group report header, count cards, and main content in one container. */
  const contentContainer=document.createElement('div');contentContainer.id='dpmax-content-container';
  contentContainer.append(panel.querySelector('#dpmax-head'),counts,mainCard);
  panel.insertBefore(contentContainer,panel.querySelector('#dpmax-sidebar').nextSibling);
  /* Keep the close control in the panel header at its upper-right corner. */
  const sidebarFooter=panel.querySelector('.dpmax-sidebar-footer');
   sidebarFooter.prepend(panel.querySelector('#dpmax-settings-popover'));
   sidebarFooter.prepend(panel.querySelector('#dpmax-settings-button'));
  const modal=document.createElement('section');modal.id='dpmax-api-modal';
  modal.innerHTML='<button id="dpmax-api-close" type="button" aria-label="Close preview">×</button><img src="https://raw.githubusercontent.com/doreso999-crypto/disputeproMAX/main/Screenshot%202026-12-22%20231707.png" alt="Full table view preview">';
  const rawModal=document.createElement('section');rawModal.id='dpmax-raw-modal';
  rawModal.innerHTML='<header><strong id="dpmax-raw-title">Raw API response</strong><div><button id="dpmax-raw-copy" type="button">Copy JSON</button><button id="dpmax-raw-clear" type="button">Clear Raw JSON</button><button id="dpmax-raw-close" type="button" aria-label="Close raw JSON">×</button></div></header><div id="dpmax-raw-meta">No raw response captured yet.</div><pre id="dpmax-raw-content">Load a credit report in any DisputeProMAX tab, then select View Raw JSON.</pre>';
  document.body.append(backdrop,panel,launcher,modal,rawModal);

  const list=panel.querySelector('#dpmax-list');
  const summary=panel.querySelector('#dpmax-summary');
  const search=panel.querySelector('#dpmax-search');
  const tabs=[...panel.querySelectorAll('.dpmax-tab')];
  let report=null,reportSource='',activeSnapshotAt=0,activeReportDate=0,activeTab='negatives',pageOverflow='',inertState=[],inquiryDateText='';
  function setOpen(open){
    const launcherImage=launcher.querySelector('img');if(launcherImage)launcherImage.src=open?DP_CAT_CRYING:DP_CAT_HAPPY;
    launcher.setAttribute('aria-label',open?'Close DisputeProMAX':'Open DisputeProMAX');
    panel.classList.toggle('dp-open',open);backdrop.classList.toggle('dp-visible',open);
    if(open){
      pageOverflow=document.body.style.overflow;
      document.body.style.overflow='hidden';
      inertState=[...document.body.children].filter(el=>![backdrop,panel,launcher,modal,closeButton].includes(el)).map(el=>[el,el.inert]);
      inertState.forEach(([el])=>el.inert=true);
    }else{
      document.body.style.overflow=pageOverflow;inertState.forEach(([el,value])=>el.inert=value);inertState=[];
      modal.classList.remove('dp-visible');
    }
  }
  launcher.addEventListener('click',()=>setOpen(!panel.classList.contains('dp-open')));
  closeButton.addEventListener('click',()=>setOpen(false));
  backdrop.addEventListener('click',()=>{if(rawModal.classList.contains('dp-visible')){rawModal.classList.remove('dp-visible');backdrop.classList.remove('dp-modal-dim');}else if(modal.classList.contains('dp-visible')){modal.classList.remove('dp-visible');backdrop.classList.remove('dp-modal-dim');}else setOpen(false);});
  panel.querySelector('#dpmax-api-table').addEventListener('click',()=>{modal.classList.add('dp-visible');backdrop.classList.add('dp-modal-dim');});
  const rawContent=rawModal.querySelector('#dpmax-raw-content'),rawMeta=rawModal.querySelector('#dpmax-raw-meta');
  const providerLabels={mfsn:'MyFreeScoreNow',idiq:'IdentityIQ',smartcredit:'SmartCredit',myscoreiq:'MyScoreIQ'};
  async function getRawResponse(){
    const hostSource=IS_MFSN_HOST?'mfsn':IS_IDIQ_HOST?'idiq':IS_SMARTCREDIT_HOST?'smartcredit':IS_MYSCOREIQ_HOST?'myscoreiq':null;
    const key=hostSource?'sana_accurate_raw_report_'+hostSource+'_v1':'sana_accurate_raw_report_v1';
    let captured=null;
    try{if(typeof GM_getValue==='function')captured=await GM_getValue(key,null);}catch(_){}
    if(!captured&&hostSource){
      const cache=window.__SANA_ACCURATE_RAW_RESPONSES__||{};
      captured=cache[hostSource]||null;
    }else if(!captured){
      const cache=window.__SANA_ACCURATE_RAW_RESPONSES__||{};
      captured=Object.values(cache).sort((a,b)=>(b?.capturedAt||0)-(a?.capturedAt||0))[0]||null;
    }
    if(captured&&(!captured.expiresAt||Date.now()>=captured.expiresAt)){
      try{if(typeof GM_setValue==='function')await GM_setValue(key,null);}catch(_){}
      return null;
    }
    return captured;
  }
  function openRawResponseTab(){
    // Open synchronously from the button click so popup blockers allow the new tab.
    const rawTab=window.open('about:blank','_blank');
    if(!rawTab){rawMeta.textContent='Your browser blocked the new tab. Allow pop-ups for this provider site and try again.';return;}
    try{
      rawTab.document.open();
      rawTab.document.write('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Raw API Response</title></head><body></body></html>');
      rawTab.document.close();
      const doc=rawTab.document;
      doc.documentElement.style.colorScheme='dark';
      doc.body.style.cssText='margin:0;background:#111820;color:#e6edf5;font:14px/1.5 system-ui,Segoe UI,sans-serif;min-height:100vh';
      const style=doc.createElement('style');
      style.textContent='*{box-sizing:border-box}main{max-width:1500px;margin:0 auto;padding:28px}header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:14px}h1{font-size:20px;margin:0}#meta{color:#aab7c5;font-size:12px;margin-bottom:16px;overflow-wrap:anywhere}button{border:1px solid #526173;border-radius:8.75px;background:#263443;color:#f2f6fb;padding:9px 13px;font:600 12px system-ui;cursor:pointer}button:hover{background:#34475c}pre{margin:0;padding:20px;border:1px solid #34414e;border-radius:11.25px;background:#0b1118;color:#dce6f0;white-space:pre;overflow:auto;min-height:70vh;font:12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;tab-size:2}';
      doc.head.appendChild(style);
      const main=doc.createElement('main'),header=doc.createElement('header'),title=doc.createElement('h1'),actions=doc.createElement('div'),copy=doc.createElement('button'),clear=doc.createElement('button'),meta=doc.createElement('div'),pre=doc.createElement('pre');
      title.textContent='Raw API Response';copy.type='button';copy.textContent='Copy JSON';clear.type='button';clear.textContent='Clear Shared JSON';meta.id='meta';pre.id='json';
      actions.append(copy,clear);header.append(title,actions);main.append(header,meta,pre);doc.body.appendChild(main);
      copy.addEventListener('click',async()=>{try{await doc.defaultView.navigator.clipboard.writeText(pre.textContent);meta.textContent=meta.textContent+' · Copied';}catch(_){meta.textContent=meta.textContent+' · Clipboard access was blocked';}});
      clear.addEventListener('click',async()=>{try{if(typeof GM_setValue==='function'){await GM_setValue('sana_accurate_raw_report_v1',null);const source=IS_MFSN_HOST?'mfsn':IS_IDIQ_HOST?'idiq':IS_SMARTCREDIT_HOST?'smartcredit':IS_MYSCOREIQ_HOST?'myscoreiq':null;if(source)await GM_setValue('sana_accurate_raw_report_'+source+'_v1',null);}}catch(_){}pre.textContent='';meta.textContent='Shared raw JSON cleared.';});
      meta.textContent='Loading shared raw response…';pre.textContent='';
      getRawResponse().then(captured=>{
        if(!rawTab||rawTab.closed)return;
        if(!captured){meta.textContent='No unexpired raw response found. Load a credit report in any DisputeProMAX tab. Captured data expires after 30 minutes.';return;}
        let value=captured.payload;
        if(typeof value==='string'){try{value=JSON.parse(value);}catch(_){}}
        let formatted='';try{formatted=JSON.stringify(value,null,2);}catch(_){formatted=String(value);}
        const label=providerLabels[captured.source]||captured.source;
        const capturedText=new Date(captured.capturedAt).toLocaleString();
        const expiryText=new Date(captured.expiresAt).toLocaleString();
        doc.title=label+' — Raw API Response';
        meta.textContent=label+' · Captured '+capturedText+' · Expires '+expiryText+' · Shared across tabs';
        pre.textContent=formatted??String(value);
      }).catch(()=>{meta.textContent='Could not read the shared raw response.';});
    }catch(_){try{rawTab.close();}catch(__){}rawMeta.textContent='Could not open the raw JSON tab.';}
  }
  panel.querySelector('#dpmax-view-raw-json').addEventListener('click',openRawResponseTab);
  rawModal.querySelector('#dpmax-raw-close').addEventListener('click',()=>{rawModal.classList.remove('dp-visible');backdrop.classList.remove('dp-modal-dim');});
  rawModal.querySelector('#dpmax-raw-clear').addEventListener('click',async()=>{try{if(typeof GM_setValue==='function')await GM_setValue('sana_accurate_raw_report_v1',null);}catch(_){}window.__SANA_ACCURATE_RAW_RESPONSES__={};rawContent.textContent='';rawMeta.textContent='Shared raw JSON cleared.';});
  rawModal.querySelector('#dpmax-raw-copy').addEventListener('click',async()=>{
    try{await navigator.clipboard.writeText(rawContent.textContent);rawMeta.textContent=rawMeta.textContent+' · Copied';}
    catch(_){rawMeta.textContent=rawMeta.textContent+' · Clipboard access was blocked';}
  });
  modal.querySelector('#dpmax-api-close').addEventListener('click',()=>{modal.classList.remove('dp-visible');backdrop.classList.remove('dp-modal-dim');});

  const BUREAU_SHORT={EFX:'EQU',EXP:'EXP',TU:'TU'};
  const bureauList=bs=>['EXP','TU','EFX'].filter(b=>bs.includes(b)).map(b=>BUREAU_SHORT[b]).join(' - ');
  function groupedLines(values){
    const groups=new Map();
    for(const [bureau,value] of values){
      if(value===null||value===undefined||value==='')continue;
      const key=String(value);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(bureau);
    }
    return [...groups.entries()].map(([value,bs])=>({value,bureaus:bs}));
  }
  function groupedText(values){
    const groups=groupedLines(values);
    if(groups.length===1)return groups[0].value;
    return groups.map(g=>g.value+' ('+bureauList(g.bureaus)+')').join('\n')||'—';
  }
  function paymentHistoryEvidence(account,bureau){
    const history=account.paymentHistory?.[bureau];
    const values=[];
    const visit=value=>{
      if(value==null)return;
      if(typeof value==='string'||typeof value==='number'){values.push(String(value));return;}
      if(Array.isArray(value)){value.forEach(visit);return;}
      if(typeof value==='object')Object.values(value).forEach(visit);
    };
    visit(history);
    return values.join(' ').toUpperCase().replace(/[_-]+/g,' ');
  }
  let collectionAgencyAliasIndex=null;
  function getCollectionAgencyAliasIndex(){
    if(collectionAgencyAliasIndex)return collectionAgencyAliasIndex;
    const index=new Map();
    try{
      const raw=typeof GM_getResourceText==='function'?GM_getResourceText('collectionAgencyDB'):'';
      const database=raw?JSON.parse(raw):null;
      for(const agency of database?.agencies||[]){
        const canonical=String(agency.name||'').trim();
        if(!canonical)continue;
        for(const alias of [canonical,...(Array.isArray(agency.aliases)?agency.aliases:[])]){
          const key=String(alias||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
          if(key&&!index.has(key))index.set(key,canonical);
        }
      }
    }catch(error){
      console.warn('[DisputeProMAX] Collection agency alias database could not be loaded:',error);
    }
    collectionAgencyAliasIndex=index;
    return index;
  }
  function isKnownCollectionAgency(name){
    const key=String(name||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
    if(!key)return false;
    return getCollectionAgencyAliasIndex().has(key);
  }
  function hasOriginalCreditorOrSaleTrail(source){
    return /\bORIGINAL CREDITOR\b|\bSOLD TO\b|\bSOLD BY\b|\bSOLD OR TRANSFERRED\b|\bACCOUNT SOLD\b|\bPURCHASED FROM\b|\bPURCHASED BY\b|\bTRANSFERRED TO\b|\bTRANSFER OF OWNERSHIP\b|\bASSIGNED TO\b|\bACCOUNT ASSIGNED\b|\bPLACED WITH\b|\bNOW OWNED BY\b|\bCURRENT CREDITOR\b/.test(source);
  }
  function classifyNegative(account,bureau){
    const status=String(account.accountStatus?.[bureau]||'').toUpperCase().replaceAll('_',' ');
    const condition=String(account.accountOpen?.[bureau]||account.accountCondition?.[bureau]||'').toUpperCase();
    const comments=(account.comments?.[bureau]||[]).map(item=>String(item.description||item.code||'')).join(' ').toUpperCase();
    const history=paymentHistoryEvidence(account,bureau);
    const name=String(account.accountName?.[bureau]||'').toUpperCase();
    const publicRecordType=String(account.publicRecordType||'').toUpperCase();
    const source=[status,comments,history,publicRecordType].join(' ').toUpperCase();
    const isPublicRecord=account.isPublicRecord===true;
    if(isPublicRecord&&/BANKRUPTCY|BANKRUPT|CHAPTER\s*\d/.test(source)){
      const chapter=source.match(/CHAPTER\s*(\d+[A-Z]?)/);
      const rawDisposition=String(account.accountStatus?.[bureau]||'').trim();
      const disposition=/DISCHARGED/i.test(source)?'Discharged':/DISMISSED/i.test(source)?'Dismissed':rawDisposition&&!/BANKRUPTCY|CHAPTER|PUBLIC RECORD|STATUS NOT PROVIDED/i.test(rawDisposition)?rawDisposition:'';
      return 'Bankruptcy'+(disposition?' ('+disposition+')':'')+(chapter?' · Chapter '+chapter[1]:'');
    }
    if(isPublicRecord)return 'Public Record';
    if(/BANKRUPTCY|BANKRUPT|CHAPTER\s*\d/.test(source))return 'Included in Bankruptcy';
    if(/REPOSSESSION|REPOSSESSED|VOLUNTARY REPO|INVOLUNTARY REPO/.test(source))return 'Repossession';
    // A recognized collection agency name takes precedence over charge-off wording.
    if(isKnownCollectionAgency(name))return 'Collection';
    const combinedChargeOffCollection=/COLLECTION\s+CHARGEOFF|CHARGEOFF\s+COLLECTION|COLLECTION\s+CHARGE\s+OFF|CHARGE\s+OFF\s+COLLECTION/.test(source);
    const chargeOffEvidence=/CHARGE.?OFF|CHARGED OFF|CHARGEOFF|UNPAID BALANCE REPORTED AS A LOSS BY CREDIT GRANTOR|REPORTED AS A LOSS BY CREDIT GRANTOR/.test(source);
    const collectionEvidence=/COLLECTION|PLACED FOR COLLECTION/.test(source);
    const originalCreditorCollection=/ORIGINAL CREDITOR/.test(source)&&collectionEvidence;
    if(/TRANSFERRED|TRANSFER OF ACCOUNT|SOLD OR TRANSFERRED/.test(source)&&!collectionEvidence)return 'Transferred';
    if(combinedChargeOffCollection||chargeOffEvidence&&collectionEvidence)return isKnownCollectionAgency(name)||originalCreditorCollection?'Collection':'Charge Off';
    if(chargeOffEvidence)return isKnownCollectionAgency(name)?'Collection':'Charge Off';
    if(collectionEvidence)return isKnownCollectionAgency(name)||originalCreditorCollection?'Collection':'Charge Off';
    if(hasOriginalCreditorOrSaleTrail(source)&&/TRANSFERRED|TRANSFER OF ACCOUNT|SOLD OR TRANSFERRED/.test(source))return 'Transferred';
    return condition==='CLOSED'?'Late Payment Closed':'Late Payment Open';
  }
  function needsCollectionReview(account,bureau){
    const comments=(account.comments?.[bureau]||[]).map(item=>String(item.description||item.code||'')).join(' ').toUpperCase();
    const history=paymentHistoryEvidence(account,bureau);
    const source=[comments,history].join(' ').replace(/[_-]+/g,' ');
    const name=account.accountName?.[bureau]||'';
    return !isKnownCollectionAgency(name)&&hasOriginalCreditorOrSaleTrail(source);
  }
  function mfsnBankruptcyAccounts(){
    if(reportSource!=='mfsn'||!Array.isArray(report?.bankruptcies))return [];
    const bureauFields=[
      ['efx','EFX'],['EFX','EFX'],['equifax','EFX'],['Equifax','EFX'],['EQU','EFX'],
      ['exp','EXP'],['EXP','EXP'],['experian','EXP'],['Experian','EXP'],
      ['tu','TU'],['TU','TU'],['transunion','TU'],['transUnion','TU'],['TransUnion','TU']
    ];
    return report.bankruptcies.map(record=>{
      const account={accountName:{},accountNumber:{},balanceAmount:{},dateOpened:{},dateClosed:{},accountOpen:{},accountCondition:{},accountStatus:{},isNegative:{},comments:{},isPublicRecord:true,publicRecordType:'Bankruptcy'};
      for(const [key,bureau] of bureauFields){
        const item=record?.[key];
        if(!item||typeof item!=='object'||account.isNegative[bureau]==='negative')continue;
        const name=item.name||item.court||item.courtName||item.recordName;
        const number=item.referenceNumber??item.reference_number??item.number??record.key??'';
        const liability=item.liability??item.liabilityAmount??item.balance??item.amount;
        const filed=item.dateFiled??item.date_filed??item.filedDate??item.filed_date??'';
        const chapter=item.chapter??item.bankruptcyChapter??item.type??item.recordType??'';
        const status=item.status??item.disposition??item.result??'';
        const description=['Bankruptcy',String(chapter||'').trim()].filter(Boolean).join(' · ');
        account.accountName[bureau]=String(name||'Bankruptcy');
        account.accountNumber[bureau]=String(number);
        if(liability!==null&&liability!==undefined&&liability!=='')account.balanceAmount[bureau]={amount:liability,currency:'USD'};
        account.dateOpened[bureau]=filed;
        account.accountOpen[bureau]='CLOSED';
        account.accountCondition[bureau]='CLOSED';
        account.accountStatus[bureau]=String(status||'Status not provided');
        account.isNegative[bureau]='negative';
        account.comments[bureau]=[{description}];
      }
      return account;
    }).filter(account=>BUREAUS.some(bureau=>account.isNegative[bureau]==='negative'));
  }
  function isEligibleOpenBureau(account,bureau){
    const condition=String(account.accountOpen?.[bureau]||account.accountCondition?.[bureau]||'').toUpperCase();
    if(condition!=='OPEN')return false;
    const status=String(account.accountStatus?.[bureau]||'').toUpperCase().replaceAll('_',' ');
    const comments=(account.comments?.[bureau]||[]).map(item=>String(item.description||item.code||'')).join(' ').toUpperCase();
    const source=status+' '+comments;
    if(/CHARGE.?OFF|CHARGED OFF|CHARGEOFF|COLLECTION|PLACED FOR COLLECTION|REPOSSESSION|REPOSSESSED|BANKRUPTCY|BANKRUPT|TRANSFERRED|SOLD OR TRANSFERRED|INCLUDED IN BK/.test(source))return false;
    if(String(account.isNegative?.[bureau]||'').toLowerCase()==='negative'){
      const classification=classifyNegative(account,bureau);
      if(classification!=='Late Payment Open'&&classification!=='Negative Item')return false;
    }
    return true;
  }
  function historicalDelinquencyNotes(account){
    if(reportSource!=='mfsn')return [];
    // Only flag genuinely conflicting positive accounts. Any existing negative bureau classification suppresses the notice.
    if(BUREAUS.some(b=>String(account.isNegative?.[b]||'').toLowerCase()==='negative'))return [];
    return BUREAUS.flatMap(bureau=>{
      const comments=(Array.isArray(account.comments?.[bureau])?account.comments[bureau]:[])
        .map(item=>String(item.description||item.code||'')).filter(Boolean);
      const historical=comments.filter(value=>/LAST REPORTED DELINQUENCIES|WAS\s+\d+\s+DAYS? PAST DUE|ACCOUNT DELINQUENT\s+\d+\s+DAYS? PAST DUE/i.test(value));
      return historical.length?[{bureau,details:[...new Set(historical)].join(' · ')}]:[];
    });
  }
  function hasHistoricalDelinquency(account){return historicalDelinquencyNotes(account).length>0;}
  function accountCard(account,index,category){
    if(category==='Negative account'&&account.isPublicRecord===true){
      const bankruptcyBureaus=BUREAUS.filter(bureau=>
        String(account.isNegative?.[bureau]||'').toLowerCase()==='negative'&&/^Bankruptcy/i.test(classifyNegative(account,bureau))
      );
      if(bankruptcyBureaus.length){
        return bankruptcyBureaus.map(bureau=>{
          const name=account.accountName?.[bureau]||'Unnamed account';
          const number=account.accountNumber?.[bureau]||'—';
          const filed=date(account.dateOpened?.[bureau]);
          const classification=BUREAU_SHORT[bureau]+' - '+classifyNegative(account,bureau);
          const searchText=[name,number,filed,classification].join(' ').toLowerCase();
          return '<article class="dpmax-card dpmax-account-card" data-search="'+esc(searchText)+'"><div class="dpmax-account-primary"><div class="dpmax-card-title">'+esc(name)+'</div><div class="dpmax-primary-line dpmax-account-number">'+esc(number)+'</div><div class="dpmax-primary-line dpmax-opened">Date filed: '+esc(filed)+'</div><div class="dpmax-primary-line dpmax-account-status">'+esc(classification)+'</div></div></article>';
        }).join('');
      }
    }
    const allBureaus=BUREAUS.filter(b=>account.accountName?.[b]||account.accountNumber?.[b]||account.isNegative?.[b]);
    const negativeBureaus=allBureaus.filter(b=>String(account.isNegative?.[b]||'').toLowerCase()==='negative');
    const relevantBureaus=category==='Negative account'?negativeBureaus:category==='Open account'?allBureaus.filter(b=>isEligibleOpenBureau(account,b)):allBureaus;
    const priority=['EFX','EXP','TU'];
    const name=(simpleMode&&category==='Negative account'
      ?priority.map(b=>account.accountName?.[b]).find(Boolean)
      :BUREAUS.map(b=>account.accountName?.[b]).find(Boolean))||'Unnamed account';
    const numberLine=simpleMode&&category==='Negative account'
      ?priority.map(b=>account.accountNumber?.[b]).find(Boolean)||'—'
      :groupedText(relevantBureaus.map(b=>[b,account.accountNumber?.[b]]));
    const balanceLine=simpleMode&&category==='Negative account'
      ?priority.map(b=>account.balanceAmount?.[b]).map(primaryMoney).find(v=>v!=='—')||'—'
      :groupedText(relevantBureaus.map(b=>[b,primaryMoney(account.balanceAmount?.[b])]).filter(([,v])=>v!=='—'));
    const openedGroups=groupedLines(relevantBureaus.map(b=>[b,date(account.dateOpened?.[b])]).filter(([,v])=>v!=='—'));
    const openedLine=openedGroups.length===1?'Date opened: '+openedGroups[0].value:openedGroups.map(g=>'Date opened: '+g.value+' ('+bureauList(g.bureaus)+')').join('\n')||'Date opened: —';
    const typeGroups=new Map();
    const bureauTypes=new Map();
    for(const bureau of relevantBureaus){
      if(category==='Negative account'&&!negativeBureaus.includes(bureau))continue;
      bureauTypes.set(bureau,category==='Negative account'?classifyNegative(account,bureau):'');
    }
    // A verified charge-off on any bureau takes precedence over late-payment labels for this tradeline.
    const hasVerifiedChargeOff=category==='Negative account'&&[...bureauTypes.values()].includes('Charge Off');
    for(const [bureau,classifiedType] of bureauTypes){
      const type=hasVerifiedChargeOff&&/^Late Payment(?: Open| Closed)?$/i.test(classifiedType)?'Charge Off':classifiedType;
      if(!typeGroups.has(type))typeGroups.set(type,[]);
      typeGroups.get(type).push(bureau);
    }
    const typeLine=category==='Negative account'
      ? [...typeGroups.entries()].map(([type,bs])=>(bs.length===3?'3BR':bureauList(bs))+' - '+type).join('\n')
      : '';
    const comments=BUREAUS.flatMap(b=>(Array.isArray(account.comments?.[b])?account.comments[b]:[]).map(item=>item.description||item.code||'')).filter(Boolean);
    const rawAccountSearch=allBureaus.flatMap(b=>[account.accountNumber?.[b],account.balanceAmount?.[b]?.amount,account.balanceAmount?.[b],account.highBalance?.[b],account.monthlyPayment?.[b],account.creditLimit?.[b],account.accountStatus?.[b],account.accountCondition?.[b],account.accountOpen?.[b]]);
    const searchText=[name,numberLine,balanceLine,openedLine,typeLine,...rawAccountSearch,...allBureaus.map(b=>BUREAU_LABEL[b]),...comments].join(' ').toLowerCase();
    const classification=category==='Negative account'?typeLine:'';
    const historicalNotice=historicalDelinquencyNotes(account).map(note=>{
      const bureauName=BUREAU_LABEL[note.bureau]||note.bureau;
      return '<div class="dpmax-historical-notice" data-no-copy="true">'+esc(bureauName)+' is not classifying this account as negative, but its comments contain historical delinquency information: '+esc(note.details)+'</div>';
    }).join('');
    const collectionReviewNotice=category==='Negative account'?negativeBureaus.filter(b=>needsCollectionReview(account,b)).map(b=>{
      const bureauName=BUREAU_LABEL[b]||b;
      return '<div class="dpmax-historical-notice" data-no-copy="true">'+esc(bureauName)+': Check whether this is a collection account. The report mentions an original creditor, sale, assignment, or transfer, but the creditor name is not recognized as a collection agency.</div>';
    }).join(''):'';
    const openState=category==='Open account'?(relevantBureaus.some(b=>negativeBureaus.includes(b))?' dpmax-open-negative':' dpmax-open-positive'):'';
    const displayNumber=priority.map(b=>account.accountNumber?.[b]).find(Boolean)||'—';
    const displayBalance=priority.map(b=>account.balanceAmount?.[b]).map(primaryMoney).find(v=>v!=='—')||'—';
    const bureauDots=BUREAUS.map(bureau=>{
      const bureauComments=Array.isArray(account.comments?.[bureau])?account.comments[bureau]:[];
      const hasData=[account.accountName?.[bureau],account.accountNumber?.[bureau],account.balanceAmount?.[bureau],account.dateOpened?.[bureau],account.dateClosed?.[bureau],account.accountStatus?.[bureau],account.accountCondition?.[bureau],account.accountOpen?.[bureau],bureauComments.length?bureauComments:null].some(value=>value!==undefined&&value!==null&&value!=='');
      const negative=String(account.isNegative?.[bureau]||'').toLowerCase()==='negative';
      const state=!hasData?'none':negative?'negative':'reported';
      return '<span class="dpmax-bureau-dot dpmax-bureau-dot-'+state+'" title="'+esc(BUREAU_LABEL[bureau]+': '+(state==='none'?'No data':state==='negative'?'Negative':'Reporting'))+'" aria-label="'+esc(BUREAU_LABEL[bureau]+': '+(state==='none'?'No data':state==='negative'?'Negative':'Reporting'))+'"></span>';
    }).join('');
    const bureauDetails=BUREAUS.map(bureau=>{
      const bureauComments=Array.isArray(account.comments?.[bureau])?account.comments[bureau]:[];
      const hasData=[account.accountName?.[bureau],account.accountNumber?.[bureau],account.balanceAmount?.[bureau],account.dateOpened?.[bureau],account.accountStatus?.[bureau],account.accountCondition?.[bureau],account.accountOpen?.[bureau],bureauComments.length?bureauComments:null].some(value=>value!==undefined&&value!==null&&value!=='');
      if(!hasData)return '';
      const status=String(account.isNegative?.[bureau]||'').toLowerCase()==='negative'?classifyNegative(account,bureau):(account.accountStatus?.[bureau]||account.accountCondition?.[bureau]||account.accountOpen?.[bureau]||'Reporting');
      const fields=[
        ['Account number',account.accountNumber?.[bureau]||'—'],
        ['Balance',primaryMoney(account.balanceAmount?.[bureau])],
        ['Date opened',date(account.dateOpened?.[bureau])],
        ['Status',status||'—']
      ];
      const fieldMarkup=fields.map(([label,value])=>'<div class="dpmax-accordion-field"><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong></div>').join('');
      const commentMarkup=[...new Set(bureauComments.map(item=>String(item?.description||item?.code||'').trim()).filter(Boolean))].map(value=>'<div class="dpmax-comment">'+esc(value)+'</div>').join('');
      return '<section class="dpmax-accordion-bureau"><div class="dpmax-accordion-bureau-title">'+esc(BUREAU_LABEL[bureau])+'</div><div class="dpmax-accordion-fields">'+fieldMarkup+'</div>'+(commentMarkup?'<div class="dpmax-accordion-comments"><div class="dpmax-section-label">Comments / remarks</div>'+commentMarkup+'</div>':'')+'</section>';
    }).join('');
    const expandedMarkup='<div class="dpmax-account-expanded" hidden><div class="dpmax-primary-line dpmax-opened">'+esc(openedLine)+'</div>'+(classification?'<div class="dpmax-primary-line dpmax-account-status">'+esc(classification)+'</div>':'')+'<div class="dpmax-account-expanded-grid">'+bureauDetails+'</div>'+historicalNotice+collectionReviewNotice+'</div>';
    return '<article class="dpmax-card dpmax-account-card'+openState+'" data-search="'+esc(searchText)+'"><button type="button" class="dpmax-account-row" aria-expanded="false"><span class="dpmax-account-name dpmax-card-title" title="'+esc(name)+'">'+esc(name)+'</span><span class="dpmax-account-number" title="'+esc(displayNumber)+'">'+esc(displayNumber)+'</span><span class="dpmax-account-balance" title="'+esc(displayBalance)+'">'+esc(displayBalance)+'</span>'+bureauDots.join('')+'<span class="dpmax-account-chevron" aria-hidden="true">⌄</span></button>'+expandedMarkup+'</article>';
  }
  function inquiryTimestamp(value){
    if(value===null||value===undefined||value==='')return NaN;
    if(typeof value==='number'||(typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value.trim()))){
      const n=Number(value);return Number.isFinite(n)?(n>0&&n<100000000000?n*1000:n):NaN;
    }
    const parsed=Date.parse(String(value).trim().replace(' ','T'));
    return Number.isFinite(parsed)?parsed:NaN;
  }
  function inquiryDateMDY(value){
    const stamp=inquiryTimestamp(value),d=new Date(stamp);
    if(!Number.isFinite(stamp)||Number.isNaN(d.getTime()))return '—';
    return String(d.getMonth()+1).padStart(2,'0')+'/'+String(d.getDate()).padStart(2,'0')+'/'+d.getFullYear();
  }
  function normalizeInquiryName(value){
    return String(value||'').toUpperCase().replace(/&/g,' AND ').replace(/[^A-Z0-9]+/g,' ').trim().replace(/\s+/g,' ');
  }
  function inquiryNameMatches(inquiryName,accountName){
    const a=normalizeInquiryName(inquiryName),b=normalizeInquiryName(accountName);
    if(!a||!b)return false;
    if(a===b)return true;
    const left=a.split(' '),right=b.split(' ');
    if(left.length!==right.length||left.length<2)return false;
    return left.every((token,i)=>token===right[i]||(token.length===1&&right[i].startsWith(token))||(right[i].length===1&&token.startsWith(right[i])));
  }
  function inquiryConnected(item,openAccounts){
    const name=item.contactInformation?.contactName||'';
    return openAccounts.some(account=>BUREAUS.some(b=>isEligibleOpenBureau(account,b)&&inquiryNameMatches(name,account.accountName?.[b])));
  }
  function parseLastReportedDate(value){
    const match=String(value||'').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if(!match)return null;
    const month=Number(match[1]),day=Number(match[2]),year=Number(match[3]),parsed=new Date(year,month-1,day);
    return parsed.getFullYear()===year&&parsed.getMonth()===month-1&&parsed.getDate()===day?parsed.getTime():null;
  }
  function formatMDY(value){
    const raw=String(value||'').trim(),match=raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if(match)return match[2]+'/'+match[3]+'/'+match[1];
    const us=raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    return us?us[1].padStart(2,'0')+'/'+us[2].padStart(2,'0')+'/'+us[3]:'';
  }
  function smartCreditPreviousReportDate(){
    const option=PAGE.document.querySelector('#report-switcher option:nth-of-type(2)');
    if(!option)return '';
    const timestamp=Date.parse(String(option.textContent||'').trim());
    if(!Number.isFinite(timestamp))return '';
    const date=new Date(timestamp);
    return String(date.getMonth()+1).padStart(2,'0')+'/'+String(date.getDate()).padStart(2,'0')+'/'+date.getFullYear();
  }
  function parseInquiryCutoff(value){
    const match=String(value||'').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if(!match)return null;
    const month=Number(match[1]),day=Number(match[2]),year=Number(match[3]);
    const parsed=new Date(year,month-1,day,23,59,59,999);
    return parsed.getFullYear()===year&&parsed.getMonth()===month-1&&parsed.getDate()===day?parsed.getTime():null;
  }
  function filteredInquiries(items){
    if(!inquiryDateText)return items;
    const cutoff=parseInquiryCutoff(inquiryDateText);
    return cutoff===null?items:items.filter(item=>inquiryTimestamp(item.reportedDate)<=cutoff);
  }
  function inquiryControls(){
    const invalid=!!inquiryDateText&&parseInquiryCutoff(inquiryDateText)===null;
    return '<div class="dpmax-inquiry-tools"><div class="dpmax-date-wrap"><input id="dpmax-inquiry-date" class="dpmax-date-input'+(invalid?' dp-invalid':'')+'" type="text" inputmode="numeric" autocomplete="off" maxlength="10" placeholder="MM/DD/YYYY" aria-label="Exclude inquiries after date" value="'+esc(inquiryDateText)+'" aria-invalid="'+invalid+'"><button class="dpmax-calendar-button" id="dpmax-inquiry-calendar" type="button" aria-label="Choose cutoff date" title="Choose date">▦</button><span class="dpmax-inquiry-help" tabindex="0" role="img" aria-label="Inquiry exclusion details" data-tooltip="Inquiries dated after the selected date are excluded from this tab. The selected date itself is included. Leave the date blank to show all inquiries.">?</span><input id="dpmax-inquiry-native-date" class="dpmax-native-date" type="date" tabindex="-1" aria-hidden="true"></div><div class="dpmax-sort-wrap"><label class="dpmax-sort-label" for="dpmax-inquiry-sort">Sort</label><select id="dpmax-inquiry-sort" aria-label="Filter inquiries by connection"><option value="all" '+(inquirySort==='all'?'selected':'')+'>Show all inquiries</option><option value="connected" '+(inquirySort==='connected'?'selected':'')+'>Connected</option><option value="unconnected" '+(inquirySort==='unconnected'?'selected':'')+'>Unconnected</option></select></div></div>';
  }
  function lastReportedControls(){
    const invalid=!!lastReportedDateText&&parseLastReportedDate(lastReportedDateText)===null;
    const anchor=parseLastReportedDate(lastReportedDateText);
    const current=inquiryTimestamp(reportDateValue(report));
    const endDate=Number.isFinite(current)?current+86400000-1:Date.now();
    const startDate=anchor===null?endDate-35*86400000:anchor;
    const startText=new Date(startDate).toLocaleDateString('en-US',{month:'2-digit',day:'2-digit',year:'numeric'});
    const endText=new Date(endDate).toLocaleDateString('en-US',{month:'2-digit',day:'2-digit',year:'numeric'});
    const ageText=anchor===null?'Using automatic 35-day lookback.':'Using your manually entered previous report date.';
    return '<div class="dpmax-inquiry-tools"><label for="dpmax-last-reported-date">Previous report date (optional)</label><div class="dpmax-date-wrap"><input id="dpmax-last-reported-date" class="dpmax-date-input'+(invalid?' dp-invalid':'')+'" type="text" inputmode="numeric" autocomplete="off" maxlength="10" placeholder="MM/DD/YYYY" aria-label="Previous report date" value="'+esc(lastReportedDateText)+'" aria-invalid="'+invalid+'"><button class="dpmax-calendar-button" id="dpmax-last-reported-calendar" type="button" aria-label="Choose previous report date" title="Choose date">▦</button><span class="dpmax-inquiry-help" tabindex="0" role="img" aria-label="New hard inquiry date details" data-tooltip="This date sets the start of the New Hard Inquiries lookback window. Inquiries after this date and on or before the current report date are included. Leave it blank to use the automatic 35-day lookback.">?</span><input id="dpmax-last-reported-native" class="dpmax-native-date" type="date" tabindex="-1" aria-hidden="true"></div><span class="dpmax-date-hint">Window: '+startText+' – '+endText+' · '+ageText+'</span></div>';
  }    let inquirySort='all',lastReportedDateText='';
  function inquiryCard(item,index,openAccounts){
    const accountName=item.contactInformation?.contactName||'Unknown account';
    const reported=inquiryDateMDY(item.reportedDate);
    const connected=inquiryConnected(item,openAccounts);
    const searchText=[accountName,reported,item.provider,item.contactInformation?.accountNumber,item.accountNumber,item.accountName,item.balance,item.balanceAmount,connected?'connected':'not connected'].join(' ').toLowerCase();
    return '<article class="dpmax-card '+(connected?'dpmax-connected':'dpmax-unconnected')+'" data-connected="'+connected+'" data-copy-name="'+esc(accountName)+'" data-copy-date="'+esc(reported)+'" data-copy-bureau="'+esc(String(item.provider||'').toUpperCase())+'" data-search="'+esc(searchText)+'"><div class="dpmax-card-title">'+esc(accountName)+'</div><div class="dpmax-card-sub">'+esc(reported)+'</div><div class="dpmax-inquiry-status">'+(connected?'CONNECTED TO OPEN ACCOUNT':'NOT CONNECTED · DISPUTE REVIEW')+'</div></article>';
  }
  function inquirySections(items,openAccounts,showControls=true){
    const labels={EFX:'EQUIFAX',EXP:'EXPERIAN',TU:'TRANSUNION'};
    const visible=showControls?filteredInquiries(items):items;
    return (showControls?inquiryControls():'')+['EFX','EXP','TU'].map(provider=>{
      const cards=visible.filter(item=>String(item.provider||'').toUpperCase()===provider&&(inquirySort==='all'||(inquirySort==='connected'?inquiryConnected(item,openAccounts):!inquiryConnected(item,openAccounts))));
      if(!cards.length)return '';
      return '<section class="dpmax-inquiry-section"><div class="dpmax-section-heading">'+labels[provider]+'</div>'+cards.map((item,i)=>inquiryCard(item,i,openAccounts)).join('')+'</section>';
    }).join('');
  }
  function newHardInquiries(inquiries){
    const current=inquiryTimestamp(reportDateValue(report));
    const endDate=Number.isFinite(current)?current+86400000-1:Date.now();
    const previousDate=parseLastReportedDate(lastReportedDateText);
    const startDate=previousDate===null?endDate-35*86400000:previousDate;
    return inquiries.filter(item=>{
      const reported=inquiryTimestamp(item.reportedDate);
      return String(item.type||'').toUpperCase()==='HARD'&&Number.isFinite(reported)&&reported>startDate&&reported<=endDate;
    }).sort((a,b)=>inquiryTimestamp(b.reportedDate)-inquiryTimestamp(a.reportedDate));
  }
    function allAccounts(){
    const negative=report.finalAccountDetails?.negative||{};
    const positive=report.finalAccountDetails?.positive||{};
    const neg=[...(negative.open||[]),...(negative.closed||[]),...(negative.mixed||[]),...mfsnBankruptcyAccounts()];
    const bankruptcyPriority=account=>BUREAUS.some(b=>{
      if(String(account.isNegative?.[b]||'').toLowerCase()!=='negative')return false;
      return account.isPublicRecord===true&&/^Bankruptcy/i.test(classifyNegative(account,b));
    })?0:BUREAUS.some(b=>{
      if(String(account.isNegative?.[b]||'').toLowerCase()!=='negative')return false;
      return /^Included in Bankruptcy/i.test(classifyNegative(account,b));
    })?1:2;
    neg.sort((a,b)=>bankruptcyPriority(a)-bankruptcyPriority(b));
    const positiveOpen=(positive.open||[]);
    const open=[...positiveOpen,...(negative.open||[]),...(negative.mixed||[])];
    const seen=new Set();
    const uniqueOpen=open.filter(a=>{
      const id=BUREAUS.map(b=>a.accountNumber?.[b]||'').join('|')+'|'+BUREAUS.map(b=>a.accountName?.[b]||'').join('|');
      if(seen.has(id))return false;seen.add(id);return true;
    }).filter(a=>BUREAUS.some(b=>isEligibleOpenBureau(a,b)));
    return {neg,open:uniqueOpen};
  }
  function renderFullNegativeTable(){
    const {neg}=allAccounts();
    const rows=[];
    neg.forEach(account=>{
      BUREAUS.forEach(b=>{
        if(String(account.isNegative?.[b]||'').toLowerCase()!=='negative')return;
        rows.push('<tr><td>'+esc(account.accountName?.[b]||'Unnamed account')+'</td><td>'+esc(BUREAU_LABEL[b])+'</td><td>'+esc(account.accountNumber?.[b]||'—')+'</td><td>'+esc(primaryMoney(account.balanceAmount?.[b]))+'</td><td>'+esc(date(account.dateOpened?.[b]))+'</td><td>'+esc(classifyNegative(account,b))+'</td><td>'+esc(account.accountStatus?.[b]||account.accountOpen?.[b]||account.accountCondition?.[b]||'—')+'</td></tr>');
      });
    });
    const body=modal.querySelector('#dpmax-full-table-body');
    body.innerHTML=rows.join('')||'<tr><td colspan="7">No negative accounts found.</td></tr>';
    modal.querySelector('#dpmax-api-status').textContent=rows.length+' negative items across '+neg.length+' negative accounts.';
  }
  function negativeBureauRows(accounts){
    const rows=[];
    accounts.forEach(account=>BUREAUS.forEach(bureau=>{
      if(String(account.isNegative?.[bureau]||'').toLowerCase()!=='negative')return;
      rows.push({account,bureau,name:account.accountName?.[bureau]||'Unnamed account',classification:classifyNegative(account,bureau)});
    }));
    return rows;
  }
  function negativeItemCard(row){
    const {account,bureau,name,classification}=row;
    const number=account.accountNumber?.[bureau]||'—',balance=primaryMoney(account.balanceAmount?.[bureau]),opened=date(account.dateOpened?.[bureau]);
    const text=[name,BUREAU_LABEL[bureau],number,balance,account.accountNumber?.[bureau],account.balanceAmount?.[bureau]?.amount,account.highBalance?.[bureau],account.monthlyPayment?.[bureau],account.creditLimit?.[bureau],opened,classification].join(' ');
    return '<article class="dpmax-card dpmax-negative-item" data-search="'+esc(text.toLowerCase())+'"><div class="dpmax-card-title">'+esc(name)+'</div><div class="dpmax-card-sub">'+esc(BUREAU_LABEL[bureau])+' · '+esc(BUREAU_SHORT[bureau])+'</div><div class="dpmax-primary-line">'+esc(number)+' · '+esc(balance)+'</div><div class="dpmax-primary-line">'+esc(classification)+'</div><div class="dpmax-card-sub">Date opened: '+esc(opened)+'</div></article>';
  }
  function bankruptcyItemCard(row){
    const {account,bureau,classification}=row;
    const number=account.accountNumber?.[bureau]||'—';
    const filed=date(account.dateOpened?.[bureau]);
    const chapter=(classification.match(/Chapter\s*(\d+[A-Z]?)/i)||[])[1]||'';
    const statusMatch=classification.match(/\(([^)]+)\)/);
    const rawStatus=String(account.accountStatus?.[bureau]||'');
    const status=statusMatch?.[1]||((rawStatus.match(/DISCHARGED|DISMISSED|VACATED|WITHDRAWN|PENDING|REOPENED|OPEN|CLOSED/i)||[])[0]||rawStatus||'Status not provided');
    const title='Bankruptcy'+(chapter?' · Chapter '+chapter:'');
    const bureauStatus=BUREAU_SHORT[bureau]+' - '+status;
    const text=[title,number,filed,bureauStatus].join(' ');
    return '<article class="dpmax-card dpmax-negative-item" data-search="'+esc(text.toLowerCase())+'"><div class="dpmax-card-title">'+esc(title)+'</div><div class="dpmax-primary-line">'+esc(number)+'</div><div class="dpmax-card-sub">Date filed: '+esc(filed)+'</div><div class="dpmax-primary-line dpmax-account-status">'+esc(bureauStatus)+'</div></article>';
  }
  function safeAccountCard(account,index,category){
    try{return accountCard(account,index,category);}
    catch(error){
      console.error('[DisputeProMAX] Account card rendering failed; using safe fallback:',error,account);
      const bureaus=BUREAUS.filter(b=>account?.accountName?.[b]||account?.accountNumber?.[b]||account?.isNegative?.[b]);
      const name=bureaus.map(b=>account.accountName?.[b]).find(Boolean)||'Unnamed account';
      const number=bureaus.map(b=>account.accountNumber?.[b]).find(Boolean)||'—';
      const balance=bureaus.map(b=>account.balanceAmount?.[b]).map(value=>{
        const amount=typeof value==='object'?value?.amount:value;
        return amount===null||amount===undefined||amount===''?'':String(amount);
      }).find(Boolean)||'—';
      const details=bureaus.map(b=>{
        const status=String(account.accountStatus?.[b]||account.accountCondition?.[b]||account.accountOpen?.[b]||'');
        const comments=Array.isArray(account.comments?.[b])?account.comments[b]:[];
        const commentMarkup=comments.map(item=>String(item?.description||item?.code||'').trim()).filter(Boolean).map(value=>'<div class="dpmax-comment">'+esc(value)+'</div>').join('');
        const fields='<div class="dpmax-accordion-fields"><div class="dpmax-accordion-field"><span>Account number</span><strong>'+esc(account.accountNumber?.[b]||'—')+'</strong></div><div class="dpmax-accordion-field"><span>Balance</span><strong>'+esc(primaryMoney(account.balanceAmount?.[b]))+'</strong></div><div class="dpmax-accordion-field"><span>Date opened</span><strong>'+esc(date(account.dateOpened?.[b]))+'</strong></div><div class="dpmax-accordion-field"><span>Status</span><strong>'+esc(status||'Reporting')+'</strong></div></div>';
        return '<section class="dpmax-accordion-bureau"><div class="dpmax-accordion-bureau-title">'+esc(BUREAU_LABEL[b]||b)+'</div>'+fields+(commentMarkup?'<div class="dpmax-accordion-comments"><div class="dpmax-section-label">Comments / remarks</div>'+commentMarkup+'</div>':'')+'</section>';
      }).join('');
      const dots=BUREAUS.map(b=>{
        const present=bureaus.includes(b),negative=String(account.isNegative?.[b]||'').toLowerCase()==='negative';
        const state=!present?'none':negative?'negative':'reported';
        return '<span class="dpmax-bureau-dot dpmax-bureau-dot-'+state+'" title="'+esc((BUREAU_LABEL[b]||b)+': '+(state==='none'?'No data':negative?'Negative':'Reporting'))+'"></span>';
      }).join('');
      const searchText=[name,number,balance,...bureaus.map(b=>BUREAU_LABEL[b]||b),...bureaus.flatMap(b=>(Array.isArray(account.comments?.[b])?account.comments[b]:[]).map(item=>item?.description||item?.code||''))].join(' ');
      const openedLine=bureaus.map(b=>date(account.dateOpened?.[b])).filter(value=>value!=='—').join(' / ')||'—';
      const classification=category==='Negative account'?bureaus.filter(b=>String(account.isNegative?.[b]||'').toLowerCase()==='negative').map(b=>(BUREAU_SHORT[b]||b)+' - '+classifyNegative(account,b)).join('\\n'):'';
      const expanded='<div class="dpmax-account-expanded" hidden><div class="dpmax-primary-line dpmax-opened">Date opened: '+esc(openedLine)+'</div>'+(classification?'<div class="dpmax-primary-line dpmax-account-status">'+esc(classification)+'</div>':'')+'<div class="dpmax-account-expanded-grid">'+details+'</div></div>';
      return '<article class="dpmax-card dpmax-account-card"><button type="button" class="dpmax-account-row" aria-expanded="false"><span class="dpmax-account-name dpmax-card-title" title="'+esc(name)+'">'+esc(name)+'</span><span class="dpmax-account-number" title="'+esc(number)+'">'+esc(number)+'</span><span class="dpmax-account-balance" title="'+esc(balance)+'">'+esc(balance)+'</span>'+dots+'<span class="dpmax-account-chevron" aria-hidden="true">⌄</span></button>'+expanded+'</article>';
    }
  }
  function render(){
    if(!report)return;
    const {neg,open}=allAccounts(),inquiries=Array.isArray(report.allInquiries)?report.allInquiries:[];
    const newHard=newHardInquiries(inquiries);
    const itemRows=negativeBureauRows(neg);
    const bankruptcyRows=itemRows.filter(row=>row.account.isPublicRecord===true&&/^Bankruptcy/i.test(row.classification));
    const otherItemRows=itemRows.filter(row=>!(row.account.isPublicRecord===true&&/^Bankruptcy/i.test(row.classification)));
    const entries={
      negatives:{items:neg.map((a,i)=>safeAccountCard(a,i,'Negative account')),label:'Negative accounts'},
      'open-accounts':{items:open.map((a,i)=>safeAccountCard(a,i,'Open account')),label:'Open accounts'},
      'negative-items':{items:[...bankruptcyRows.map(bankruptcyItemCard),...otherItemRows.map(negativeItemCard)],label:'Negative items'},
      inquiries:{items:inquiries.length?[inquirySections(inquiries,open)]:[report.idiqMetadata?'<div class="dpmax-empty">Individual inquiry records are not included in this IdentityIQ report response.</div>':'<div class="dpmax-empty">No inquiry records were found in this report.</div>'],label:'Inquiries'},
      'new-hard':{items:[lastReportedControls()+(newHard.length?inquirySections(newHard,open,false):'<div class="dpmax-empty">No hard inquiries were found in the selected lookback window.</div>')],label:'New hard inquiries'},
      bankruptcy:{items:bankruptcyRows.map(bankruptcyItemCard),label:'Bankruptcy'}
    };
    const selected=entries[activeTab]||entries.negatives,query=search.value.trim();
    list.innerHTML=selected.items.join('')||'<div class="dpmax-empty">'+(activeTab==='bankruptcy'?'No bankruptcy records were found in the report Public Records section.':activeTab==='open-accounts'?'No open accounts were found in the report.':'No records found in this category.')+'</div>';
    const normalizeSearch=value=>String(value??'').toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/[^a-z0-9]+/g,' ').trim();
    // Keep original query tokens so punctuation and symbols can be searched literally.
    const searchTerms=query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const editDistanceAtMostOne=(a,b)=>{
      if(Math.abs(a.length-b.length)>1)return false;
      let i=0,j=0,edits=0;
      while(i<a.length&&j<b.length){if(a[i]===b[j]){i++;j++;continue;}if(++edits>1)return false;if(a.length>b.length)i++;else if(b.length>a.length)j++;else{i++;j++;}}
      return edits+(i<a.length||j<b.length?1:0)<=1;
    };
    const termMatches=(term,haystack,rawHaystack)=>{
      const normalizedTerm=normalizeSearch(term);
      // Match symbols and punctuation exactly against the unmodified card text.
      if(/[^a-z0-9]/i.test(term)&&rawHaystack.includes(term))return true;
      if(!normalizedTerm)return rawHaystack.includes(term);
      if(haystack.includes(normalizedTerm))return true;
      // Numeric searches ignore formatting characters such as spaces, hyphens, and commas.
      if(/^\d+$/.test(normalizedTerm)){
        const digits=rawHaystack.replace(/\D/g,'');
        if(digits.includes(normalizedTerm))return true;
      }
      const words=haystack.split(/\s+/);
      return words.some(word=>(word.startsWith(normalizedTerm)&&normalizedTerm.length>=2)||(normalizedTerm.length>=5&&editDistanceAtMostOne(normalizedTerm,word)));
    };
    const highlightCard=(card,terms)=>{
      if(!terms.length)return;
      const walker=document.createTreeWalker(card,NodeFilter.SHOW_TEXT);
      const nodes=[];while(walker.nextNode())if(walker.currentNode.parentElement&&!walker.currentNode.parentElement.closest('mark'))nodes.push(walker.currentNode);
      nodes.forEach(node=>{
        const value=node.nodeValue,lower=value.toLocaleLowerCase(),ranges=[];
        terms.forEach(term=>{let from=0,at;while((at=lower.indexOf(term,from))!==-1){ranges.push([at,at+term.length]);from=at+term.length;}});
        if(!ranges.length)return;
        ranges.sort((a,b)=>a[0]-b[0]);const merged=[];
        ranges.forEach(range=>{const last=merged[merged.length-1];if(last&&range[0]<=last[1])last[1]=Math.max(last[1],range[1]);else merged.push(range.slice());});
        const fragment=document.createDocumentFragment();let cursor=0;
        merged.forEach(([start,end])=>{if(start>cursor)fragment.append(document.createTextNode(value.slice(cursor,start)));const mark=document.createElement('mark');mark.className='dpmax-search-hit';mark.textContent=value.slice(start,end);fragment.append(mark);cursor=end;});
        if(cursor<value.length)fragment.append(document.createTextNode(value.slice(cursor)));node.replaceWith(fragment);
      });
    };
    if(searchTerms.length)list.querySelectorAll('.dpmax-card').forEach(card=>{
      const rawHaystack=(card.dataset.search+' '+card.innerText).toLocaleLowerCase();
      const haystack=normalizeSearch(rawHaystack);
      card.hidden=!searchTerms.every(term=>termMatches(term,haystack,rawHaystack));
      if(!card.hidden)highlightCard(card,searchTerms);
    });
    const shown=[...list.querySelectorAll('.dpmax-card')].filter(card=>!card.hidden).length;
    const invalidDate=!!inquiryDateText&&parseInquiryCutoff(inquiryDateText)===null&&activeTab==='inquiries';
    summary.textContent=selected.label+' · '+shown+' shown'+(query?' · search filtered':'')+(inquiryDateText&&!invalidDate?' · cutoff '+inquiryDateText:'')+(invalidDate?' · enter a valid MM/DD/YYYY date':'')+' · Report '+date(report.ReportDate);
    panel.querySelector('#dpmax-negative-count').textContent=neg.length;
    panel.querySelector('#dpmax-negative-item-count').textContent=itemRows.length;
    panel.querySelector('#dpmax-inquiry-count').textContent=inquiries.length;
    panel.querySelector('#dpmax-new-hard-count').textContent=newHard.length;
    panel.querySelector('#dpmax-bankruptcy-count').textContent=bankruptcyRows.length;
  }
  tabs.forEach(tab=>tab.addEventListener('click',()=>{
    activeTab=tab.dataset.tab;
    tabs.forEach(item=>{const active=item===tab;item.classList.toggle('dp-active',active);item.setAttribute('aria-selected',String(active));});
    render();
  }));
  search.addEventListener('input',render);
  list.addEventListener('change',event=>{if(event.target.id==='dpmax-inquiry-sort'){inquirySort=event.target.value;render();}});
  list.addEventListener('input',event=>{
    if(event.target.id!=='dpmax-inquiry-date'&&event.target.id!=='dpmax-last-reported-date')return;
    const targetId=event.target.id,digits=event.target.value.replace(/\D/g,'').slice(0,8);
    const formatted=digits.length>4?digits.slice(0,2)+'/'+digits.slice(2,4)+'/'+digits.slice(4):digits.length>2?digits.slice(0,2)+'/'+digits.slice(2):digits;
    if(targetId==='dpmax-inquiry-date')inquiryDateText=formatted;else lastReportedDateText=formatted;
    render();
    const field=list.querySelector('#'+targetId);
    if(field){field.focus();field.setSelectionRange(field.value.length,field.value.length);}
  });
  list.addEventListener('click',event=>{
    const accountToggle=event.target.closest('.dpmax-account-row');
    if(accountToggle&&list.contains(accountToggle)){
      const card=accountToggle.closest('.dpmax-account-card');
      const expanded=accountToggle.getAttribute('aria-expanded')==='true';
      list.querySelectorAll('.dpmax-account-card.dpmax-expanded').forEach(other=>{
        if(other!==card){other.classList.remove('dpmax-expanded');const button=other.querySelector('.dpmax-account-row');const body=other.querySelector('.dpmax-account-expanded');if(button)button.setAttribute('aria-expanded','false');if(body)body.hidden=true;}
      });
      accountToggle.setAttribute('aria-expanded',String(!expanded));
      card.classList.toggle('dpmax-expanded',!expanded);
      const body=card.querySelector('.dpmax-account-expanded');
      if(body)body.hidden=expanded;
      return;
    }
    const pickerId=event.target.id==='dpmax-inquiry-calendar'?'dpmax-inquiry-native-date':event.target.id==='dpmax-last-reported-calendar'?'dpmax-last-reported-native':null;
    if(!pickerId)return;
    const picker=list.querySelector('#'+pickerId);
    if(picker){try{if(typeof picker.showPicker==='function')picker.showPicker();else picker.click();}catch{picker.click();}}
  });
  list.addEventListener('change',event=>{
    if(event.target.id==='dpmax-inquiry-native-date'){const value=event.target.value;inquiryDateText=value?value.slice(5,7)+'/'+value.slice(8,10)+'/'+value.slice(0,4):'';render();return;}
    if(event.target.id==='dpmax-last-reported-native'){const value=event.target.value;lastReportedDateText=value?value.slice(5,7)+'/'+value.slice(8,10)+'/'+value.slice(0,4):'';render();}
  });
    panel.querySelector('#dpmax-copy-table').addEventListener('click',async()=>{
    const inquiryMode=activeTab==='new-hard'||activeTab==='inquiries';
    const cards=[...list.querySelectorAll('.dpmax-card')].filter(card=>!card.hidden&&(!inquiryMode||card.dataset.connected==='false'));
    let text;
    if(inquiryMode){
      const labels={EFX:'EQUIFAX',EXP:'EXPERIAN',TU:'TRANSUNION'},sections=[];
      for(const bureau of ['EFX','EXP','TU']){
        const matches=cards.filter(card=>card.dataset.copyBureau===bureau);
        if(matches.length)sections.push(labels[bureau]+':\n'+matches.map(card=>String(card.dataset.copyName||'').toUpperCase()+'  - '+card.dataset.copyDate).join('\n'));
      }
      text=sections.join('\n\n');
    }else{
      const blocks=cards.map(card=>{
        const title=card.querySelector('.dpmax-card-title')?.textContent?.trim()||'';
        const fields=card.classList.contains('dpmax-account-card')
          ? ['.dpmax-account-number','.dpmax-account-balance','.dpmax-opened','.dpmax-account-status']
              .map(selector=>card.querySelector(selector)?.textContent?.trim()||'').filter(Boolean)
          : [...card.children].filter(node=>!node.matches('[data-no-copy="true"]')).slice(1).map(node=>node.textContent.trim()).filter(Boolean);
        const lines=[title,...fields].filter(Boolean);
        return {plain:lines.join('\n'),html:'<div><strong>'+esc(title)+'</strong>'+fields.map(value=>'<div style="white-space:pre-wrap">'+esc(value)+'</div>').join('')+'</div>'};
      });
      text=blocks.map(block=>block.plain).join('\n\n');
      var copyHtml=blocks.map(block=>block.html).join('<br>');
    }
    if(!text){summary.textContent='No visible records to copy.';return;}
    try{
      if(!inquiryMode&&typeof ClipboardItem!=='undefined'&&navigator.clipboard?.write){
        await navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([copyHtml],{type:'text/html'}),'text/plain':new Blob([text],{type:'text/plain'})})]);
      }else await navigator.clipboard.writeText(text);
      summary.textContent='Copied '+cards.length+(inquiryMode?' unconnected inquiries.':' visible records.');
    }
    catch{summary.textContent='Clipboard access was blocked by the browser.';}
  });
  const settings=panel.querySelector('#dpmax-settings-button'),popover=panel.querySelector('#dpmax-settings-popover');
  settings.addEventListener('click',()=>{const visible=popover.classList.toggle('dp-visible');settings.setAttribute('aria-expanded',String(visible));});
  const colors={blue:'#2563eb',gray:'#64748b',violet:'#7c3aed',teal:'#0f766e',rose:'#be5670',amber:'#b7791f',emerald:'#27805e',indigo:'#5968bd',sky:'#287da5',orange:'#c46d3d'};
  /* Permanent rule: every Settings selection must be persisted in this browser IndexedDB store. */
  const SETTINGS_DB_NAME='disputepro-max-browser-settings',SETTINGS_STORE='settings';
  function openBrowserSettingsDB(){
    return new Promise((resolve,reject)=>{
      const indexedDBRef=window.indexedDB||PAGE.indexedDB;
      if(!indexedDBRef){reject(new Error('IndexedDB is unavailable'));return;}
      const request=indexedDBRef.open(SETTINGS_DB_NAME,1);
      request.onupgradeneeded=()=>{const db=request.result;if(!db.objectStoreNames.contains(SETTINGS_STORE))db.createObjectStore(SETTINGS_STORE,{keyPath:'key'});};
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error||new Error('Could not open browser settings database'));
    });
  }
  async function readBrowserSetting(key){
    const db=await openBrowserSettingsDB();
    try{return await new Promise((resolve,reject)=>{
      const request=db.transaction(SETTINGS_STORE,'readonly').objectStore(SETTINGS_STORE).get(key);
      request.onsuccess=()=>resolve(request.result?.value);
      request.onerror=()=>reject(request.error||new Error('Could not read browser setting'));
    });}finally{db.close();}
  }
  async function writeBrowserSetting(key,value){
    const db=await openBrowserSettingsDB();
    try{return await new Promise((resolve,reject)=>{
      const transaction=db.transaction(SETTINGS_STORE,'readwrite');
      transaction.objectStore(SETTINGS_STORE).put({key,value,updatedAt:Date.now()});
      transaction.oncomplete=()=>resolve(true);
      transaction.onerror=()=>reject(transaction.error||new Error('Could not save browser setting'));
      transaction.onabort=()=>reject(transaction.error||new Error('Browser setting save was aborted'));
    });}finally{db.close();}
  }
  let buttonColorChanged=false;
  let simpleMode=false;
  function applyDisplayMode(mode){
    simpleMode=mode==='simple';
    popover.querySelectorAll('[data-display-mode]').forEach(item=>item.setAttribute('aria-pressed',String(item.dataset.displayMode===(simpleMode?'simple':'detailed'))));
    if(report)render();
  }
  readBrowserSetting('display.mode').then(saved=>{
    if(saved==='simple'||saved==='detailed')applyDisplayMode(saved);
  }).catch(()=>{});
  popover.querySelectorAll('[data-display-mode]').forEach(button=>button.addEventListener('click',()=>{
    const selected=button.dataset.displayMode;
    applyDisplayMode(selected);
    writeBrowserSetting('display.mode',selected).catch(error=>{console.error('[DisputeProMAX] Could not save display mode:',error);});
  }));
  function applyButtonColor(colorKey){
    const color=colors[colorKey]||colors.blue;
    panel.querySelector('#dpmax-copy-table').style.setProperty('background-color',color,'important');
    panel.querySelector('#dpmax-api-table').style.setProperty('background-color',color,'important');
    popover.querySelectorAll('[data-button-color-choice]').forEach(item=>item.setAttribute('aria-pressed',String(item.dataset.buttonColorChoice===colorKey)));
  }
  readBrowserSetting('appearance.buttonColor').then(saved=>{
    if(!buttonColorChanged&&typeof saved==='string'&&Object.prototype.hasOwnProperty.call(colors,saved))applyButtonColor(saved);
  }).catch(()=>{});

  popover.querySelectorAll('[data-button-color-choice]').forEach(button=>button.addEventListener('click',()=>{
    const selected=button.dataset.buttonColorChoice;
    buttonColorChanged=true;
    applyButtonColor(selected);
    writeBrowserSetting('appearance.buttonColor',selected).catch(error=>{console.error('[DisputeProMAX] Could not save appearance setting:',error);});
  }));
  document.addEventListener('pointerdown',event=>{if(popover.classList.contains('dp-visible')&&!popover.contains(event.target)&&!settings.contains(event.target)){popover.classList.remove('dp-visible');settings.setAttribute('aria-expanded','false');}});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'){if(rawModal.classList.contains('dp-visible')){rawModal.classList.remove('dp-visible');backdrop.classList.remove('dp-modal-dim');}else if(modal.classList.contains('dp-visible'))modal.classList.remove('dp-visible');else if(panel.classList.contains('dp-open'))setOpen(false);}});
  function applySnapshot(snapshot){
    const data=snapshot?.data;
    if(!data?.finalAccountDetails||!Array.isArray(data.allInquiries))return false;
    const capturedAt=Number(snapshot.capturedAt)||0;
    if(capturedAt&&capturedAt<activeSnapshotAt)return false;
    const incomingReportDate=snapshot.source==='smartcredit'&&/^\d{4}-\d{2}-\d{2}$/.test(String(data.ReportDate||''))?Date.parse(data.ReportDate+'T00:00:00Z'):0;
    if(snapshot.source==='smartcredit'&&incomingReportDate&&activeReportDate&&incomingReportDate<activeReportDate)return false;
    activeSnapshotAt=Math.max(activeSnapshotAt,capturedAt);
    if(snapshot.source==='smartcredit'&&incomingReportDate)activeReportDate=Math.max(activeReportDate,incomingReportDate);
    report=data;
    reportSource=snapshot.source||'';
    render();
    const source=snapshot.source==='idiq'?'IdentityIQ':snapshot.source==='smartcredit'?'SmartCredit':snapshot.source==='myscoreiq'?'MyScoreIQ':'MyFreeScoreNow';
    const meta=panel.querySelector('#dpmax-report-meta');
    meta.innerHTML='<strong>'+esc(reportConsumerName(data))+'</strong><span class="dpmax-meta-provider">'+esc(source)+' | Report date: '+esc(reportDisplayDate(reportDateValue(data)))+'</span>';
    summary.textContent=source+' report loaded · '+(snapshot.capturedAt?new Date(snapshot.capturedAt).toLocaleString():'Current report');
    return true;
  }
  function loadingMarkup(label){
    return '<div class="dpmax-empty dpmax-loading-state"><span class="dpmax-loader" aria-hidden="true"></span><span>Waiting for '+esc(label)+' report data…</span></div>';
  }
  function loadData(){
    const source=IS_IDIQ_HOST?'idiq':IS_SMARTCREDIT_HOST?'smartcredit':IS_MYSCOREIQ_HOST?'myscoreiq':'mfsn',key=BRIDGE_KEYS[source],label=source==='idiq'?'IdentityIQ':source==='smartcredit'?'SmartCredit':source==='myscoreiq'?'MyScoreIQ':'MyFreeScoreNow';
    reportSubscribers.add(applySnapshot);
    if(source==='idiq'){
      const current=window.__SANA_ACCURATE_LATEST_REPORTS__?.idiq;
      if(current)applySnapshot(current);
      else{
        report=null;
        list.innerHTML='<div class="dpmax-empty">Waiting for a fresh IdentityIQ report capture. Reload this report page and wait for the report to finish loading.</div>';
        summary.textContent='No fresh IdentityIQ capture in this page session.';
      }
      return;
    }
    summary.textContent='Waiting for your '+label+' report…';
    if(typeof GM_getValue!=='function'){list.innerHTML='<div class="dpmax-empty">Userscript storage is unavailable. Enable Tampermonkey storage permissions.</div>';return;}
    Promise.resolve(GM_getValue(key,null)).then(snapshot=>{if(snapshot)applySnapshot(snapshot);else{list.innerHTML='<div class="dpmax-empty">No '+label+' report captured yet. Open the credit report, wait for it to load, then return here.</div>';summary.textContent='Waiting for your '+label+' report.';}}).catch(()=>{list.innerHTML='<div class="dpmax-empty">Could not read the saved '+label+' report.</div>';});
    if(typeof GM_addValueChangeListener==='function')GM_addValueChangeListener(key,(_key,_oldValue,newValue)=>{if(newValue)applySnapshot(newValue);});
  }
  loadData();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();