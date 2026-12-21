// ==UserScript==
// @name         DisputePro MAX — MFSN Data Panel
// @namespace    doreso999-crypto
// @version      1.9.88
// @description  Displays negative accounts, open accounts, and inquiries from justDATA/MFSNJSON.
// @match        https://*.disputepro.net/*
// @match        https://disputepro.net/*
// @match        https://*.myfreescorenow.com/*
// @match        https://myfreescorenow.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @connect      raw.githubusercontent.com
// ==/UserScript==

(() => {
  'use strict';
  if (window.__DP_MAX_MFSN_PANEL__) return;
  window.__DP_MAX_MFSN_PANEL__ = true;

  const DATA_URL='https://raw.githubusercontent.com/doreso999-crypto/justDATA/main/MFSNJSON';
  const BUREAUS=['EFX','EXP','TU'];
  const BUREAU_LABEL={EFX:'Equifax',EXP:'Experian',TU:'TransUnion'};
  const MONTHS=['january','february','march','april','may','june','july','august','september','october','november','december'];
  const esc=value=>String(value??'—').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const asText=value=>value===null||value===undefined||value===''?'—':String(value);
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
    #dpmax-launcher{position:fixed;right:22px;bottom:22px;z-index:2147483646;padding:12px 19px;border:1px solid #7897bd;border-radius:999px;background:#2563eb;color:white;font:700 13px system-ui;cursor:pointer}
    #dpmax-backdrop{position:fixed;inset:0;z-index:2147483645;background:#080c1299;backdrop-filter:blur(5px);opacity:0;visibility:hidden;transition:.18s}
    #dpmax-backdrop.dp-visible{opacity:1;visibility:visible}
    #dpmax-panel{position:fixed;z-index:2147483647;left:50%;top:50%;transform:translate(-50%,-50%);display:none;grid-template-columns:190px minmax(0,1fr);grid-template-rows:auto auto auto minmax(0,1fr) auto;width:min(900px,calc(100vw - 32px));height:min(760px,90vh);overflow:hidden;background:#171d25;color:#e7edf4;border:1px solid #394653;border-radius:14px;box-shadow:0 25px 80px #0009;font:13px/1.5 system-ui}
    #dpmax-panel.dp-open{display:grid}
    #dpmax-head{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;padding:16px 20px;background:#202832;border-bottom:1px solid #35414c}
    #dpmax-head strong{display:flex;align-items:center;gap:9px;font-size:15px}
    .dpmax-brand-mark{display:grid;place-items:center;width:27px;height:27px;border-radius:7px;background:#315fba;color:#fff}
    .dpmax-brand-name span{color:#8fb7e8}.dpmax-version{font-size:10px;color:#91a0af;font-weight:500}
    #dpmax-head button{border:0;background:transparent;color:#dce5ee;cursor:pointer}
    #dpmax-close{font-size:23px}#dpmax-settings-button{font-size:18px}
    #dpmax-tools{grid-column:2;display:flex;gap:8px;align-items:center;padding:14px 16px 10px}
    #dpmax-search{flex:1;min-width:0;padding:10px 12px;border:1px solid #3b4856;border-radius:8px;background:#101720;color:#e7edf4;font:inherit}
    #dpmax-copy-table,#dpmax-api-table{padding:10px 13px;border:0;border-radius:8px;background:#315fba;color:white;font-weight:650;cursor:pointer}
    #dpmax-api-table{background:#286b58}
    #dpmax-counts{grid-column:2;display:flex;gap:10px;padding:4px 16px 13px}
    .dpmax-count-card{flex:1;min-width:0;padding:11px 13px;border:1px solid #35414c;border-radius:9px;background:#202832}
    .dpmax-count-value{display:block;font-size:22px;font-weight:750}.dpmax-count-label{font-size:10px;color:#9eacb9;text-transform:uppercase;letter-spacing:.05em}
    #dpmax-tabs{grid-column:1;grid-row:2/5;display:flex;flex-direction:column;gap:7px;padding:16px 10px;background:#141a21;border-right:1px solid #35414c}
    .dpmax-tab{display:flex;align-items:center;gap:10px;width:100%;padding:12px 11px;border:1px solid transparent;border-radius:8px;background:transparent;color:#aebbc8;text-align:left;font:600 12px system-ui;cursor:pointer}
    .dpmax-tab::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor;opacity:.65}
    .dpmax-tab:hover{background:#222d38;color:#e7edf4}.dpmax-tab.dp-active{background:#263b53;border-color:#3c5d80;color:#fff}
    #dpmax-summary{grid-column:2;padding:0 17px 10px;color:#9eacb9;font-size:11px}
    #dpmax-list{grid-column:2;min-height:0;overflow:auto;padding:0 16px 16px}
    .dpmax-empty{display:grid;place-items:center;min-height:180px;padding:25px;text-align:center;color:#9eacb9;background:#202832;border:1px solid #35414c;border-radius:10px}
    #dpmax-foot{grid-column:1/-1;padding:10px 16px;border-top:1px solid #35414c;color:#82909d;font-size:10px}
    .dpmax-card{margin:0 0 11px;padding:13px 14px;background:#202832;border:1px solid #35414c;border-radius:10px}
    .dpmax-account-primary{display:grid;gap:4px}
    .dpmax-account-primary .dpmax-card-title{font-size:14px;letter-spacing:.01em}
    .dpmax-primary-line{white-space:pre-line;overflow-wrap:anywhere;font-size:12px;line-height:1.55;color:#dce5ee}
    .dpmax-account-number{font-family:ui-monospace,Consolas,monospace;color:#cbd8e5}
    .dpmax-account-balance{font-size:13px;font-weight:700;color:#f3f6fa}
    .dpmax-opened span{color:#9eacb9}
    .dpmax-account-status{margin-top:2px;color:#a9c3dd;font-size:11px;font-weight:700}
    .dpmax-card-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
    .dpmax-card-title{font-size:14px;font-weight:750;color:#f3f6fa;overflow-wrap:anywhere}
    .dpmax-card-sub{margin-top:3px;color:#9eacb9;font:11px/1.5 ui-monospace,Consolas,monospace}
    .dpmax-pill{flex:none;padding:4px 8px;border-radius:999px;font-size:10px;font-weight:750}
    .dpmax-negative{background:#4a2529;color:#ffb4b4}.dpmax-positive{background:#1d4034;color:#a4e2c3}.dpmax-neutral{background:#303b48;color:#c1cedb}
    .dpmax-bureau-list{display:grid;gap:7px;margin-top:11px}
    .dpmax-bureau-row{display:grid;grid-template-columns:95px minmax(0,1fr);gap:10px;padding:9px 10px;border-radius:8px;background:#18212b;border:1px solid #2f3c49}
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
    .dpmax-comment{padding:7px 9px;margin:5px 0;background:#18212b;border-radius:6px;color:#cbd6e0;font-size:11px}
    .dpmax-history-wrap{overflow-x:auto}
    .dpmax-history{border-collapse:collapse;width:100%;min-width:470px;font-size:10px}
    .dpmax-history th,.dpmax-history td{padding:6px 7px;text-align:center;border-bottom:1px solid #34414d;white-space:nowrap}
    .dpmax-history th{color:#9fb4c9;font-weight:650}.dpmax-history td:first-child,.dpmax-history th:first-child{text-align:left}
    .dpmax-history .dp-hist-negative{color:#ffaaaa;background:#48272b}.dpmax-history .dp-hist-positive{color:#a6dfc1}
    .dpmax-inquiry-meta{display:flex;flex-wrap:wrap;gap:6px 15px;margin-top:8px;color:#c5d0db;font-size:11px}
    #dpmax-settings-popover{display:none;position:absolute;z-index:5;right:52px;top:54px;padding:14px;background:#202832;border:1px solid #465565;border-radius:10px}
    #dpmax-settings-popover.dp-visible{display:block}.dpmax-settings-section{display:grid;gap:10px}
    .dpmax-settings-label{font-size:11px;color:#aebbc8}.dpmax-button-color-choice{display:flex;gap:7px;flex-wrap:wrap;max-width:190px}
    .dpmax-button-color-choice button{width:23px;height:23px;padding:3px;border:1px solid #718096;border-radius:50%;cursor:pointer}
    .dpmax-button-color-choice i{display:block;width:100%;height:100%;border-radius:50%;background:var(--swatch)}
    [data-button-color-choice="blue"]{--swatch:#2563eb}[data-button-color-choice="gray"]{--swatch:#64748b}
    [data-button-color-choice="violet"]{--swatch:#7c3aed}[data-button-color-choice="teal"]{--swatch:#0f766e}
    [data-button-color-choice="rose"]{--swatch:#be5670}[data-button-color-choice="amber"]{--swatch:#b7791f}
    [data-button-color-choice="emerald"]{--swatch:#27805e}[data-button-color-choice="indigo"]{--swatch:#5968bd}
    [data-button-color-choice="sky"]{--swatch:#287da5}[data-button-color-choice="orange"]{--swatch:#c46d3d}
    #dpmax-api-modal{display:none;position:fixed;z-index:2147483647;left:50%;top:50%;transform:translate(-50%,-50%);width:min(600px,calc(100vw - 32px));padding:18px;background:#171d25;color:#e7edf4;border:1px solid #465565;border-radius:12px}
    #dpmax-api-modal.dp-visible{display:block}#dpmax-api-modal header{display:flex;justify-content:space-between;align-items:center}
    #dpmax-api-close{border:0;background:transparent;color:inherit;font-size:22px;cursor:pointer}#dpmax-api-status{padding:15px 0;color:#aebbc8}
    @media(max-width:650px){#dpmax-panel{grid-template-columns:130px minmax(0,1fr);width:calc(100vw - 16px);height:94vh}#dpmax-tools{flex-wrap:wrap}#dpmax-counts{gap:5px}.dpmax-count-card{padding:8px}.dpmax-count-label{font-size:8px}.dpmax-fields{grid-template-columns:1fr}.dpmax-bureau-row{grid-template-columns:75px minmax(0,1fr)}}
  `;
  const style=document.createElement('style');style.textContent=css;document.head.appendChild(style);
  const backdrop=document.createElement('div');backdrop.id='dpmax-backdrop';
  const launcher=document.createElement('button');launcher.id='dpmax-launcher';launcher.type='button';launcher.textContent='DP MAX';
  const panel=document.createElement('section');panel.id='dpmax-panel';
  panel.innerHTML=`
    <header id="dpmax-head">
      <strong><span class="dpmax-brand-mark">D</span><span class="dpmax-brand-name">DisputePro<span>MAX</span></span><span class="dpmax-version">v1.9.88</span></strong>
      <div><button id="dpmax-settings-button" type="button" aria-label="Appearance settings" aria-expanded="false">⚙</button><button id="dpmax-close" type="button" aria-label="Close">×</button></div>
      <div id="dpmax-settings-popover" role="group" aria-label="Appearance settings">
        <div class="dpmax-settings-section"><strong>Appearance</strong><span class="dpmax-settings-label">Button color</span>
          <div class="dpmax-button-color-choice">
            <button data-button-color-choice="blue" aria-label="Blue" aria-pressed="true"><i></i></button><button data-button-color-choice="gray" aria-label="Gray"><i></i></button>
            <button data-button-color-choice="violet" aria-label="Violet"><i></i></button><button data-button-color-choice="teal" aria-label="Teal"><i></i></button>
            <button data-button-color-choice="rose" aria-label="Rose"><i></i></button><button data-button-color-choice="amber" aria-label="Amber"><i></i></button>
            <button data-button-color-choice="emerald" aria-label="Emerald"><i></i></button><button data-button-color-choice="indigo" aria-label="Indigo"><i></i></button>
            <button data-button-color-choice="sky" aria-label="Sky"><i></i></button><button data-button-color-choice="orange" aria-label="Orange"><i></i></button>
          </div>
        </div>
      </div>
    </header>
    <div id="dpmax-tools"><input id="dpmax-search" type="search" placeholder="Search names, accounts, bureaus…" aria-label="Search current view"><button id="dpmax-copy-table" type="button">Copy</button><button id="dpmax-api-table" type="button">Raw Data</button></div>
    <div id="dpmax-counts">
      <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-negative-count">—</span><span class="dpmax-count-label">Negative Accounts</span></div>
      <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-open-count">—</span><span class="dpmax-count-label">Open Accounts</span></div>
      <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-inquiry-count">—</span><span class="dpmax-count-label">Inquiries</span></div>
    </div>
    <nav id="dpmax-tabs" role="tablist" aria-label="Data categories">
      <button class="dpmax-tab dp-active" data-tab="negatives" role="tab" aria-selected="true">Negatives</button>
      <button class="dpmax-tab" data-tab="inquiries" role="tab" aria-selected="false">Inquiries</button>
      <button class="dpmax-tab" data-tab="new-hard" role="tab" aria-selected="false">New Hard Inquiries</button>
      <button class="dpmax-tab" data-tab="new-negative" role="tab" aria-selected="false">New Negative Items</button>
      <button class="dpmax-tab" data-tab="open" role="tab" aria-selected="false">Open Accounts</button>
    </nav>
    <div id="dpmax-summary">Loading MFSNJSON from justDATA…</div>
    <main id="dpmax-list"><div class="dpmax-empty">Connecting to justDATA…</div></main>
    <footer id="dpmax-foot">Source: doreso999-crypto/justDATA · MFSNJSON</footer>
  `;
  const modal=document.createElement('section');modal.id='dpmax-api-modal';
  modal.innerHTML='<header><strong>Raw Data Source</strong><button id="dpmax-api-close" type="button" aria-label="Close">×</button></header><div id="dpmax-api-status">MFSNJSON is loaded directly from the justDATA repository.</div><a id="dpmax-raw-link" href="'+DATA_URL+'" target="_blank" rel="noopener" style="color:#9fc2e7">Open raw MFSNJSON</a>';
  document.body.append(backdrop,panel,launcher,modal);

  const list=panel.querySelector('#dpmax-list');
  const summary=panel.querySelector('#dpmax-summary');
  const search=panel.querySelector('#dpmax-search');
  const tabs=[...panel.querySelectorAll('.dpmax-tab')];
  let report=null,activeTab='negatives',pageOverflow='',inertState=[];
  function setOpen(open){
    panel.classList.toggle('dp-open',open);backdrop.classList.toggle('dp-visible',open);
    if(open){
      pageOverflow=document.body.style.overflow;
      document.body.style.overflow='hidden';
      inertState=[...document.body.children].filter(el=>![backdrop,panel,launcher,modal].includes(el)).map(el=>[el,el.inert]);
      inertState.forEach(([el])=>el.inert=true);
    }else{
      document.body.style.overflow=pageOverflow;inertState.forEach(([el,value])=>el.inert=value);inertState=[];
      modal.classList.remove('dp-visible');
    }
  }
  launcher.addEventListener('click',()=>setOpen(!panel.classList.contains('dp-open')));
  panel.querySelector('#dpmax-close').addEventListener('click',()=>setOpen(false));
  backdrop.addEventListener('click',()=>modal.classList.contains('dp-visible')?modal.classList.remove('dp-visible'):setOpen(false));
  panel.querySelector('#dpmax-api-table').addEventListener('click',()=>modal.classList.add('dp-visible'));
  modal.querySelector('#dpmax-api-close').addEventListener('click',()=>modal.classList.remove('dp-visible'));

  function bureauRows(account){
    return BUREAUS.filter(b=>account.accountName?.[b]||account.accountNumber?.[b]||account.accountStatus?.[b]||account.accountOpen?.[b]).map(b=>{
      const neg=String(account.isNegative?.[b]||'').toLowerCase()==='negative';
      const open=account.accountOpen?.[b]||account.accountCondition?.[b]||'—';
      const parts=[
        '<span><b>Status:</b> '+esc((account.accountStatus?.[b]||'—').replaceAll('_',' '))+'</span>',
        '<span><b>Condition:</b> '+esc(open)+'</span>',
        '<span><b>Balance:</b> '+esc(money(account.balanceAmount?.[b]))+'</span>',
        '<span><b>Past due:</b> '+esc(money(account.pastDueAmount?.[b]))+'</span>',
        '<span><b>Opened:</b> '+esc(date(account.dateOpened?.[b]))+'</span>',
        '<span><b>Reported:</b> '+esc(date(account.reportedDate?.[b]))+'</span>'
      ];
      return '<div class="dpmax-bureau-row"><div class="dpmax-bureau-name">'+esc(BUREAU_LABEL[b])+'<div class="dpmax-pill '+(neg?'dpmax-negative':'dpmax-positive')+'">'+(neg?'NEGATIVE':'POSITIVE')+'</div></div><div class="dpmax-bureau-values">'+parts.join('')+'</div></div>';
    }).join('');
  }
  function paymentHistory(account){
    const sections=[];
    for(const b of BUREAUS){
      const years=account.paymentHistory?.[b];
      if(!Array.isArray(years)||!years.length)continue;
      const rows=years.map(y=>{
        const cells=MONTHS.map(m=>{
          const cell=y[m],kind=String(cell?.monthType||'').toLowerCase();
          const cls=kind==='negative'?'dp-hist-negative':kind==='positive'?'dp-hist-positive':'';
          return '<td class="'+cls+'" title="'+esc(cell?.value||'')+'">'+esc(cell?.value||'—').replaceAll('_',' ')+'</td>';
        }).join('');
        return '<tr><th>'+esc(y.year)+'</th>'+cells+'</tr>';
      }).join('');
      sections.push('<div class="dpmax-section-label">'+esc(BUREAU_LABEL[b])+' payment history</div><div class="dpmax-history-wrap"><table class="dpmax-history"><thead><tr><th>Year</th>'+MONTHS.map(m=>'<th>'+m.slice(0,3).toUpperCase()+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>');
    }
    return sections.join('')||'<div class="dpmax-comment">No payment history supplied.</div>';
  }
  const BUREAU_SHORT={EFX:'EQU',EXP:'EX',TU:'TU'};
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
    return groupedLines(values).map(g=>g.value+(g.bureaus.length===3?'':'('+g.bureaus.map(b=>BUREAU_SHORT[b]).join(' ')+')')).join('\\n')||'—';
  }
  function accountCard(account,index,category){
    const name=BUREAUS.map(b=>account.accountName?.[b]).find(Boolean)||'Unnamed account';
    const allBureaus=BUREAUS.filter(b=>account.accountName?.[b]||account.accountNumber?.[b]||account.isNegative?.[b]);
    const relevantBureaus=category==='Negative account'
      ? allBureaus.filter(b=>String(account.isNegative?.[b]||'').toLowerCase()==='negative')
      : allBureaus;
    const anyNegative=BUREAUS.some(b=>String(account.isNegative?.[b]||'').toLowerCase()==='negative');
    const numberLine=groupedText(relevantBureaus.map(b=>[b,account.accountNumber?.[b]]));
    const balanceLine=groupedText(relevantBureaus.map(b=>[b,primaryMoney(account.balanceAmount?.[b])]).filter(([,v])=>v!=='—'));
    const openedGroups=groupedLines(relevantBureaus.map(b=>[b,date(account.dateOpened?.[b])]).filter(([,v])=>v!=='—'));
    const openedLine=openedGroups.map(g=>g.value+(g.bureaus.length===3?'':'('+g.bureaus.map(b=>BUREAU_SHORT[b]).join(' ')+')')).join(' / ')||'—';
    const statusGroups=new Map();
    for(const b of relevantBureaus){
      const status=String(account.accountStatus?.[b]||'').toUpperCase();
      const condition=String(account.accountOpen?.[b]||account.accountCondition?.[b]||'').toUpperCase();
      const commentsForBureau=(account.comments?.[b]||[]).map(c=>String(c.description||c.code||'')).join(' ').toLowerCase();
      const isLate=status.startsWith('LATE_')||/late|past due|delinquen/.test(commentsForBureau);
      const kind=/COLLECTION/.test(status)?'COLLECTION':/CHARGE.?OFF/.test(status)?'CHARGE-OFF':isLate?'LP':'';
      const label=[condition==='CLOSED'?'CLOSED':condition==='OPEN'?'OPEN':condition,kind].filter(Boolean).join(' ')||'—';
      if(!statusGroups.has(label))statusGroups.set(label,[]);
      statusGroups.get(label).push(b);
    }
    const statusLine=[...statusGroups.entries()].map(([label,bs])=>(bs.length===3?'':bs.map(b=>BUREAU_SHORT[b]).join(' - ')+' - ')+label).join(' · ')||'—';
    const comments=BUREAUS.flatMap(b=>(Array.isArray(account.comments?.[b])?account.comments[b]:[]).map(c=>({bureau:BUREAU_LABEL[b],description:c.description||c.code||''}))).filter(c=>c.description);
    const details=[
      field('Account type',BUREAUS.map(b=>account.accountType?.[b]).find(Boolean)||'—'),
      field('High credit',money(BUREAUS.map(b=>account.highCreditAmount?.[b]).find(Boolean))),
      field('Credit limit',money(BUREAUS.map(b=>account.creditLimitAmount?.[b]).find(Boolean))),
      field('Last payment',date(BUREAUS.map(b=>account.lastPaymentDate?.[b]).find(Boolean))),
      field('Last activity',date(BUREAUS.map(b=>account.lastActivityDate?.[b]).find(Boolean))),
      field('First delinquency',date(BUREAUS.map(b=>account.firstDelinquencyDate?.[b]).find(Boolean))),
      field('Date closed',date(BUREAUS.map(b=>account.dateClosed?.[b]).find(v=>v&&typeof v==='number'))),
      field('Account category',category)
    ].join('');
    const commentsHtml=comments.length?comments.map(c=>'<div class="dpmax-comment"><b>'+esc(c.bureau)+':</b> '+esc(c.description)+'</div>').join(''):'<div class="dpmax-comment">No comments supplied.</div>';
    const searchText=[name,numberLine,balanceLine,openedLine,statusLine,...allBureaus.map(b=>BUREAU_LABEL[b]),...comments.map(c=>c.description)].join(' ').toLowerCase();
    return '<article class="dpmax-card dpmax-account-card" data-search="'+esc(searchText)+'"><div class="dpmax-account-primary"><div class="dpmax-card-title">'+esc(name)+'</div><div class="dpmax-primary-line dpmax-account-number">'+esc(numberLine)+'</div><div class="dpmax-primary-line dpmax-account-balance">'+esc(balanceLine)+'</div><div class="dpmax-primary-line dpmax-opened"><span>Date opened:</span> '+esc(openedLine)+'</div><div class="dpmax-primary-line dpmax-account-status">'+esc(statusLine)+'</div></div><details class="dpmax-details"><summary>Account details, comments and payment history</summary><div class="dpmax-details-content"><div class="dpmax-bureau-list">'+bureauRows(account)+'</div><div class="dpmax-fields">'+details+'</div><div class="dpmax-section-label">Reported comments</div>'+commentsHtml+'<div class="dpmax-section-label">Payment history</div>'+paymentHistory(account)+'</div></details></article>';
  }
  function inquiryCard(item,index){
    const contact=item.contactInformation||{};
    const provider=item.provider||'Unknown provider';
    const details=[field('Contact name',contact.contactName),field('Address',contact.address),field('Phone',contact.phone)].join('');
    const searchText=[provider,item.type,date(item.reportedDate),contact.contactName,contact.address,contact.phone].join(' ').toLowerCase();
    return '<article class="dpmax-card" data-search="'+esc(searchText)+'"><div class="dpmax-card-head"><div><div class="dpmax-card-title">'+esc(provider)+'</div><div class="dpmax-card-sub">'+esc(date(item.reportedDate))+'</div></div><span class="dpmax-pill dpmax-neutral">'+esc(item.type||'INQUIRY')+'</span></div><div class="dpmax-inquiry-meta"><span><b>Reported:</b> '+esc(date(item.reportedDate))+'</span><span><b>Type:</b> '+esc(item.type||'—')+'</span></div><details class="dpmax-details"><summary>Contact information</summary><div class="dpmax-details-content dpmax-fields">'+details+'</div></details></article>';
  }
  function allAccounts(){
    const negative=report.finalAccountDetails?.negative||{};
    const positive=report.finalAccountDetails?.positive||{};
    const neg=[...(negative.open||[]),...(negative.closed||[]),...(negative.mixed||[])];
    const open=[...(positive.open||[]),...(negative.open||[])];
    const seen=new Set();
    const uniqueOpen=open.filter(a=>{
      const id=BUREAUS.map(b=>a.accountNumber?.[b]||'').join('|')+'|'+BUREAUS.map(b=>a.accountName?.[b]||'').join('|');
      if(seen.has(id))return false;seen.add(id);return true;
    }).filter(a=>BUREAUS.some(b=>String(a.accountOpen?.[b]||a.accountCondition?.[b]||'').toUpperCase()==='OPEN'));
    return {neg,open:uniqueOpen};
  }
  function render(){
    if(!report)return;
    const {neg,open}=allAccounts();
    const inquiries=Array.isArray(report.allInquiries)?report.allInquiries:[];
    const entries={
      negatives:{items:neg.map((a,i)=>accountCard(a,i,'Negative account')),label:'Negative accounts'},
      open:{items:open.map((a,i)=>accountCard(a,i,'Open account')),label:'Open accounts'},
      inquiries:{items:inquiries.map(inquiryCard),label:'Inquiries'},
      'new-hard':{items:[],label:'New hard inquiries'},
      'new-negative':{items:[],label:'New negative items'}
    };
    const selected=entries[activeTab]||entries.negatives;
    const query=search.value.trim().toLowerCase();
    const html=selected.items.join('');
    list.innerHTML=html||'<div class="dpmax-empty">'+(activeTab==='new-negative'?'A previous report snapshot is required to identify new or reinserted negative items.':activeTab==='new-hard'?'No separate new-inquiry comparison is available in this single-report JSON.':'No records found in this category.')+'</div>';
    if(query){
      list.querySelectorAll('.dpmax-card').forEach(card=>{card.hidden=!card.dataset.search.includes(query);});
    }
    const shown=[...list.querySelectorAll('.dpmax-card')].filter(card=>!card.hidden).length;
    summary.textContent=selected.label+' · '+shown+' shown'+(query?' · filtered':'')+' · MFSN report '+date(report.ReportDate);
    panel.querySelector('#dpmax-negative-count').textContent=neg.length;
    panel.querySelector('#dpmax-open-count').textContent=open.length;
    panel.querySelector('#dpmax-inquiry-count').textContent=inquiries.length;
  }
  tabs.forEach(tab=>tab.addEventListener('click',()=>{
    activeTab=tab.dataset.tab;
    tabs.forEach(item=>{const active=item===tab;item.classList.toggle('dp-active',active);item.setAttribute('aria-selected',String(active));});
    render();
  }));
  search.addEventListener('input',render);
  panel.querySelector('#dpmax-copy-table').addEventListener('click',async()=>{
    const text=[...list.querySelectorAll('.dpmax-card')].filter(card=>!card.hidden).map(card=>card.innerText).join('\n\n');
    if(!text){summary.textContent='No visible records to copy.';return;}
    try{await navigator.clipboard.writeText(text);summary.textContent='Copied '+list.querySelectorAll('.dpmax-card:not([hidden])').length+' visible records.';}
    catch{summary.textContent='Clipboard access was blocked by the browser.';}
  });
  const settings=panel.querySelector('#dpmax-settings-button'),popover=panel.querySelector('#dpmax-settings-popover');
  settings.addEventListener('click',()=>{const visible=popover.classList.toggle('dp-visible');settings.setAttribute('aria-expanded',String(visible));});
  const colors={blue:'#2563eb',gray:'#64748b',violet:'#7c3aed',teal:'#0f766e',rose:'#be5670',amber:'#b7791f',emerald:'#27805e',indigo:'#5968bd',sky:'#287da5',orange:'#c46d3d'};
  popover.querySelectorAll('[data-button-color-choice]').forEach(button=>button.addEventListener('click',()=>{
    const color=colors[button.dataset.buttonColorChoice]||colors.blue;launcher.style.background=color;
    popover.querySelectorAll('button').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
  }));
  document.addEventListener('pointerdown',event=>{if(popover.classList.contains('dp-visible')&&!popover.contains(event.target)&&!settings.contains(event.target)){popover.classList.remove('dp-visible');settings.setAttribute('aria-expanded','false');}});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'){if(modal.classList.contains('dp-visible'))modal.classList.remove('dp-visible');else if(panel.classList.contains('dp-open'))setOpen(false);}});
  function loadData(){
    summary.textContent='Loading MFSNJSON from justDATA…';
    GM_xmlhttpRequest({
      method:'GET',url:DATA_URL,timeout:30000,
      onload:response=>{
        if(response.status<200||response.status>=300){list.innerHTML='<div class="dpmax-empty">Could not load MFSNJSON (HTTP '+response.status+').</div>';summary.textContent='Data source request failed.';return;}
        try{
          const parsed=JSON.parse(response.responseText);
          const data=parsed.data||parsed;
          if(!data.finalAccountDetails||!Array.isArray(data.allInquiries))throw new Error('Unexpected MFSNJSON structure');
          report=data;render();
        }catch(error){list.innerHTML='<div class="dpmax-empty">MFSNJSON could not be parsed: '+esc(error.message)+'</div>';summary.textContent='Data format error.';}
      },
      onerror:()=>{list.innerHTML='<div class="dpmax-empty">Could not connect to raw.githubusercontent.com.</div>';summary.textContent='Data source connection failed.';},
      ontimeout:()=>{list.innerHTML='<div class="dpmax-empty">MFSNJSON request timed out.</div>';summary.textContent='Data source timed out.';}
    });
  }
  loadData();
})();