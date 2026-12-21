// ==UserScript==
// @name         DisputePro MAX — UI Only
// @namespace    doreso999-crypto
// @version      1.9.88
// @description  UI-only interface retained from DisputePro MAX 1.9.88. No report extraction or backend.
// @match        https://*.disputepro.net/*
// @match        https://disputepro.net/*
// @match        https://*.myfreescorenow.com/*
// @match        https://myfreescorenow.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';
  if (window.__DP_MAX_UI_ONLY__) return;
  window.__DP_MAX_UI_ONLY__ = true;

  const css = `
    #dpmax-launcher{position:fixed;right:22px;bottom:22px;z-index:2147483646;padding:12px 19px;border:1px solid #7897bd;border-radius:999px;background:#2563eb;color:white;font:700 13px system-ui;cursor:pointer}
    #dpmax-backdrop{position:fixed;inset:0;z-index:2147483645;background:#080c1299;backdrop-filter:blur(5px);opacity:0;visibility:hidden;transition:.18s}
    #dpmax-backdrop.dp-visible{opacity:1;visibility:visible}
    #dpmax-panel{position:fixed;z-index:2147483647;left:50%;top:50%;transform:translate(-50%,-50%);display:none;grid-template-columns:190px minmax(0,1fr);grid-template-rows:auto auto auto minmax(0,1fr) auto;width:min(900px,calc(100vw - 32px));height:min(760px,90vh);overflow:hidden;background:#171d25;color:#e7edf4;border:1px solid #394653;border-radius:14px;box-shadow:0 25px 80px #0009;font:13px/1.5 system-ui}
    #dpmax-panel.dp-open{display:grid}
    #dpmax-head{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;padding:16px 20px;background:#202832;border-bottom:1px solid #35414c}
    #dpmax-head strong{display:flex;align-items:center;gap:9px;font-size:15px}
    .dpmax-brand-mark{display:grid;place-items:center;width:27px;height:27px;border-radius:7px;background:#315fba;color:#fff}
    .dpmax-brand-name span{color:#8fb7e8}
    .dpmax-version{font-size:10px;color:#91a0af;font-weight:500}
    #dpmax-head button{border:0;background:transparent;color:#dce5ee;cursor:pointer}
    #dpmax-close{font-size:23px}
    #dpmax-settings-button{font-size:18px}
    #dpmax-tools{grid-column:2;display:flex;gap:8px;align-items:center;padding:14px 16px 10px}
    #dpmax-search{flex:1;min-width:0;padding:10px 12px;border:1px solid #3b4856;border-radius:8px;background:#101720;color:#e7edf4;font:inherit}
    #dpmax-copy-table,#dpmax-api-table{padding:10px 13px;border:0;border-radius:8px;background:#315fba;color:white;font-weight:650;cursor:pointer}
    #dpmax-api-table{background:#286b58}
    #dpmax-counts{grid-column:2;display:flex;gap:10px;padding:4px 16px 13px}
    .dpmax-count-card{flex:1;min-width:0;padding:11px 13px;border:1px solid #35414c;border-radius:9px;background:#202832}
    .dpmax-count-value{display:block;font-size:22px;font-weight:750}
    .dpmax-count-label{font-size:10px;color:#9eacb9;text-transform:uppercase;letter-spacing:.05em}
    #dpmax-tabs{grid-column:1;grid-row:2/5;display:flex;flex-direction:column;gap:7px;padding:16px 10px;background:#141a21;border-right:1px solid #35414c}
    .dpmax-tab{display:flex;align-items:center;gap:10px;width:100%;padding:12px 11px;border:1px solid transparent;border-radius:8px;background:transparent;color:#aebbc8;text-align:left;font:600 12px system-ui;cursor:pointer}
    .dpmax-tab::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor;opacity:.65}
    .dpmax-tab:hover{background:#222d38;color:#e7edf4}
    .dpmax-tab.dp-active{background:#263b53;border-color:#3c5d80;color:#fff}
    #dpmax-summary{grid-column:2;padding:0 17px 10px;color:#9eacb9;font-size:11px}
    #dpmax-list{grid-column:2;min-height:0;overflow:auto;padding:0 16px 16px}
    .dpmax-empty{display:grid;place-items:center;min-height:180px;padding:25px;text-align:center;color:#9eacb9;background:#202832;border:1px solid #35414c;border-radius:10px}
    #dpmax-foot{grid-column:1/-1;padding:10px 16px;border-top:1px solid #35414c;color:#82909d;font-size:10px}
    #dpmax-settings-popover{display:none;position:absolute;z-index:5;right:52px;top:54px;padding:14px;background:#202832;border:1px solid #465565;border-radius:10px}
    #dpmax-settings-popover.dp-visible{display:block}
    .dpmax-settings-section{display:grid;gap:10px}
    .dpmax-settings-label{font-size:11px;color:#aebbc8}
    .dpmax-button-color-choice{display:flex;gap:7px;flex-wrap:wrap;max-width:190px}
    .dpmax-button-color-choice button{width:23px;height:23px;padding:3px;border:1px solid #718096;border-radius:50%;cursor:pointer}
    .dpmax-button-color-choice i{display:block;width:100%;height:100%;border-radius:50%;background:var(--swatch)}
    [data-button-color-choice="blue"]{--swatch:#2563eb}[data-button-color-choice="gray"]{--swatch:#64748b}
    [data-button-color-choice="violet"]{--swatch:#7c3aed}[data-button-color-choice="teal"]{--swatch:#0f766e}
    [data-button-color-choice="rose"]{--swatch:#be5670}[data-button-color-choice="amber"]{--swatch:#b7791f}
    [data-button-color-choice="emerald"]{--swatch:#27805e}[data-button-color-choice="indigo"]{--swatch:#5968bd}
    [data-button-color-choice="sky"]{--swatch:#287da5}[data-button-color-choice="orange"]{--swatch:#c46d3d}
    #dpmax-api-modal{display:none;position:fixed;z-index:2147483647;left:50%;top:50%;transform:translate(-50%,-50%);width:min(600px,calc(100vw - 32px));padding:18px;background:#171d25;color:#e7edf4;border:1px solid #465565;border-radius:12px}
    #dpmax-api-modal.dp-visible{display:block}
    #dpmax-api-modal header{display:flex;justify-content:space-between;align-items:center}
    #dpmax-api-close{border:0;background:transparent;color:inherit;font-size:22px;cursor:pointer}
    #dpmax-api-status{padding:15px 0;color:#aebbc8}
    @media(max-width:650px){#dpmax-panel{grid-template-columns:130px minmax(0,1fr);width:calc(100vw - 16px);height:94vh}#dpmax-tools{flex-wrap:wrap}#dpmax-counts{gap:5px}.dpmax-count-card{padding:8px}.dpmax-count-label{font-size:8px}}
  `;

  const style=document.createElement('style');
  style.textContent=css;
  document.head.appendChild(style);

  const backdrop=document.createElement('div');
  backdrop.id='dpmax-backdrop';
  const launcher=document.createElement('button');
  launcher.id='dpmax-launcher';
  launcher.type='button';
  launcher.textContent='DP MAX';

  const panel=document.createElement('section');
  panel.id='dpmax-panel';
  panel.innerHTML=`
    <header id="dpmax-head">
      <strong><span class="dpmax-brand-mark">D</span><span class="dpmax-brand-name">DisputePro<span>MAX</span></span><span class="dpmax-version">v1.9.88</span></strong>
      <div><button id="dpmax-settings-button" type="button" aria-label="Appearance settings" aria-expanded="false">⚙</button><button id="dpmax-close" type="button" aria-label="Close">×</button></div>
      <div id="dpmax-settings-popover" role="group" aria-label="Appearance settings">
        <div class="dpmax-settings-section"><strong>Appearance</strong><span class="dpmax-settings-label">Button color</span>
          <div class="dpmax-button-color-choice">
            <button data-button-color-choice="blue" aria-label="Blue" aria-pressed="true"><i></i></button>
            <button data-button-color-choice="gray" aria-label="Gray"><i></i></button>
            <button data-button-color-choice="violet" aria-label="Violet"><i></i></button>
            <button data-button-color-choice="teal" aria-label="Teal"><i></i></button>
            <button data-button-color-choice="rose" aria-label="Rose"><i></i></button>
            <button data-button-color-choice="amber" aria-label="Amber"><i></i></button>
            <button data-button-color-choice="emerald" aria-label="Emerald"><i></i></button>
            <button data-button-color-choice="indigo" aria-label="Indigo"><i></i></button>
            <button data-button-color-choice="sky" aria-label="Sky"><i></i></button>
            <button data-button-color-choice="orange" aria-label="Orange"><i></i></button>
          </div>
        </div>
      </div>
    </header>
    <div id="dpmax-tools"><input id="dpmax-search" type="search" placeholder="Search names, accounts, bureaus…" aria-label="Search current view"><button id="dpmax-copy-table" type="button">Copy</button><button id="dpmax-api-table" type="button">Raw Data</button></div>
    <div id="dpmax-counts">
      <div class="dpmax-count-card"><span class="dpmax-count-value">—</span><span class="dpmax-count-label">Negative Accounts</span></div>
      <div class="dpmax-count-card"><span class="dpmax-count-value">—</span><span class="dpmax-count-label">Negative Items</span></div>
      <div class="dpmax-count-card"><span class="dpmax-count-value">—</span><span class="dpmax-count-label">Inquiries</span></div>
    </div>
    <nav id="dpmax-tabs" role="tablist" aria-label="Data categories">
      <button class="dpmax-tab dp-active" role="tab" aria-selected="true">Negatives</button>
      <button class="dpmax-tab" role="tab" aria-selected="false">Inquiries</button>
      <button class="dpmax-tab" role="tab" aria-selected="false">New Hard Inquiries</button>
      <button class="dpmax-tab" role="tab" aria-selected="false">New Negative Items</button>
      <button class="dpmax-tab" role="tab" aria-selected="false">Open Accounts</button>
    </nav>
    <div id="dpmax-summary">UI-only build · report data services removed</div>
    <main id="dpmax-list"><div class="dpmax-empty">The 1.9.88 interface is retained. Report extraction and backend features have been removed.</div></main>
    <footer id="dpmax-foot">DisputePro MAX · UI-only</footer>
  `;
  const modal=document.createElement('section');
  modal.id='dpmax-api-modal';
  modal.innerHTML='<header><strong>Raw Data</strong><button id="dpmax-api-close" type="button" aria-label="Close">×</button></header><div id="dpmax-api-status">Raw report data is unavailable because data services were removed.</div>';
  document.body.append(backdrop,panel,launcher,modal);

  let inertState=[];
  let previousOverflow='';
  function openPanel(open){
    panel.classList.toggle('dp-open',open);
    backdrop.classList.toggle('dp-visible',open);
    if(open){
      previousOverflow=document.body.style.overflow;
      document.body.style.overflow='hidden';
      inertState=[...document.body.children].filter(el=>![backdrop,panel,launcher,modal].includes(el)).map(el=>[el,el.inert]);
      inertState.forEach(([el])=>el.inert=true);
    }else{
      document.body.style.overflow=previousOverflow;
      inertState.forEach(([el,value])=>el.inert=value);
      inertState=[];
      modal.classList.remove('dp-visible');
    }
  }
  launcher.addEventListener('click',()=>openPanel(!panel.classList.contains('dp-open')));
  panel.querySelector('#dpmax-close').addEventListener('click',()=>openPanel(false));
  backdrop.addEventListener('click',()=>modal.classList.contains('dp-visible')?modal.classList.remove('dp-visible'):openPanel(false));
  panel.querySelector('#dpmax-api-table').addEventListener('click',()=>modal.classList.add('dp-visible'));
  modal.querySelector('#dpmax-api-close').addEventListener('click',()=>modal.classList.remove('dp-visible'));

  const tabs=[...panel.querySelectorAll('.dpmax-tab')];
  const summary=panel.querySelector('#dpmax-summary');
  const list=panel.querySelector('#dpmax-list');
  tabs.forEach(tab=>tab.addEventListener('click',()=>{
    tabs.forEach(item=>{
      const active=item===tab;
      item.classList.toggle('dp-active',active);
      item.setAttribute('aria-selected',String(active));
    });
    summary.textContent=tab.textContent+' · UI-only build';
    list.innerHTML='<div class="dpmax-empty">Report data features are not included in this UI-only build.</div>';
  }));
  panel.querySelector('#dpmax-copy-table').addEventListener('click',()=>{
    summary.textContent='Nothing to copy: report data services have been removed.';
  });
  panel.querySelector('#dpmax-search').addEventListener('input',()=>{
    summary.textContent='Search requires report data services, which are not included.';
  });

  const settings=panel.querySelector('#dpmax-settings-button');
  const popover=panel.querySelector('#dpmax-settings-popover');
  settings.addEventListener('click',()=>{
    const visible=popover.classList.toggle('dp-visible');
    settings.setAttribute('aria-expanded',String(visible));
  });
  const colors={blue:'#2563eb',gray:'#64748b',violet:'#7c3aed',teal:'#0f766e',rose:'#be5670',amber:'#b7791f',emerald:'#27805e',indigo:'#5968bd',sky:'#287da5',orange:'#c46d3d'};
  popover.querySelectorAll('[data-button-color-choice]').forEach(button=>button.addEventListener('click',()=>{
    const color=colors[button.dataset.buttonColorChoice]||colors.blue;
    launcher.style.background=color;
    panel.style.setProperty('--dp-button-bg',color);
    popover.querySelectorAll('button').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
  }));
  document.addEventListener('pointerdown',event=>{
    if(popover.classList.contains('dp-visible')&&!popover.contains(event.target)&&!settings.contains(event.target)){
      popover.classList.remove('dp-visible');
      settings.setAttribute('aria-expanded','false');
    }
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'){
      if(modal.classList.contains('dp-visible'))modal.classList.remove('dp-visible');
      else if(panel.classList.contains('dp-open'))openPanel(false);
    }
  });
})();