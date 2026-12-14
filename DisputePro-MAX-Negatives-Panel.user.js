// ==UserScript==
// @name         DisputePro MAX — Negatives Panel
// @namespace    doreso999-crypto
// @version      1.0.0
// @description  Collect DisputePro dispute items and display negative accounts in a floating panel with one-click date copying.
// @match        https://app.disputepro.net/*
// @match        https://disputepro.net/*
// @run-at       document-start
// @grant        GM_setClipboard
// ==/UserScript==

(() => {
    'use strict';

    const STORE = new Map();
    const NEGATIVE_TYPES = new Set([
        'COLLECTION', 'CHARGE_OFF', 'LATE_PAYMENT', 'BANKRUPTCY',
        'REPOSSESSION', 'FORECLOSURE', 'PUBLIC_RECORD', 'OTHER', 'INQUIRY'
    ]);

    const normalizeDate = value => {
        if (!value) return '';
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-US', {
            year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC'
        });
    };

    function collect(value, depth = 0) {
        if (!value || typeof value !== 'object' || depth > 12) return;

        if (Array.isArray(value.disputeItems)) {
            for (const item of value.disputeItems) {
                if (item && item.id && NEGATIVE_TYPES.has(String(item.itemType || '').toUpperCase())) {
                    STORE.set(item.id, item);
                }
            }
        }

        if (Array.isArray(value)) {
            for (const child of value) collect(child, depth + 1);
        } else {
            for (const child of Object.values(value)) {
                if (child && typeof child === 'object') collect(child, depth + 1);
            }
        }

        renderIfOpen();
    }

    // Fetch interception: clone responses so the app's response remains untouched.
    const nativeFetch = window.fetch;
    window.fetch = function (...args) {
        return nativeFetch.apply(this, args).then(response => {
            try {
                response.clone().json().then(collect).catch(() => {});
            } catch (_) {}
            return response;
        });
    };

    // XMLHttpRequest interception.
    const nativeOpen = XMLHttpRequest.prototype.open;
    const nativeSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (...args) {
        return nativeOpen.apply(this, args);
    };

    XMLHttpRequest.prototype.send = function (...args) {
        this.addEventListener('load', () => {
            try {
                let payload = this.responseType === 'json'
                    ? this.response
                    : (this.responseType === '' || this.responseType === 'text')
                        ? JSON.parse(this.responseText)
                        : null;
                if (payload) collect(payload);
            } catch (_) {}
        });
        return nativeSend.apply(this, args);
    };

    function copyText(text, button) {
        if (!text) return;
        const done = () => {
            const old = button.textContent;
            button.textContent = 'Copied';
            button.classList.add('dp-copied');
            setTimeout(() => {
                button.textContent = old;
                button.classList.remove('dp-copied');
            }, 1100);
        };

        try {
            if (typeof GM_setClipboard === 'function') {
                GM_setClipboard(text, 'text');
                done();
            } else if (navigator.clipboard?.writeText) {
                navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
            } else {
                fallbackCopy(text, done);
            }
        } catch (_) {
            fallbackCopy(text, done);
        }
    }

    function fallbackCopy(text, done) {
        const field = document.createElement('textarea');
        field.value = text;
        field.style.position = 'fixed';
        field.style.opacity = '0';
        document.body.appendChild(field);
        field.select();
        try {
            document.execCommand('copy');
            done();
        } finally {
            field.remove();
        }
    }

    let panel, list, searchInput, filterSelect, countLabel;

    function createUI() {
        if (!document.body || document.getElementById('dpmax-launcher')) return;

        const style = document.createElement('style');
        style.textContent = `
            #dpmax-launcher {
                position: fixed; right: 22px; bottom: 22px; z-index: 2147483646;
                border: 0; border-radius: 999px; padding: 12px 17px;
                background: #2563eb; color: #fff; font: 600 13px/1.2 system-ui,sans-serif;
                box-shadow: 0 5px 22px #0004; cursor: pointer;
            }
            #dpmax-panel {
                position: fixed; right: 22px; bottom: 78px; z-index: 2147483647;
                width: min(440px, calc(100vw - 28px)); max-height: min(72vh, 720px);
                display: none; flex-direction: column; overflow: hidden;
                color: #e8edf5; background: #171b24; border: 1px solid #343c4b;
                border-radius: 12px; box-shadow: 0 12px 42px #0008;
                font: 13px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;
            }
            #dpmax-panel.dp-open { display: flex; }
            #dpmax-head { display:flex; align-items:center; justify-content:space-between;
                padding: 14px 15px; background:#202633; border-bottom:1px solid #343c4b; }
            #dpmax-head strong { font-size:14px; }
            #dpmax-close { color:#dce4ef; background:transparent; border:0; font-size:22px; cursor:pointer; }
            #dpmax-tools { display:flex; gap:8px; padding:11px 12px; border-bottom:1px solid #303847; }
            #dpmax-search, #dpmax-filter {
                min-width:0; padding:9px 10px; color:#e8edf5; background:#10141c;
                border:1px solid #394354; border-radius:7px; outline:none;
            }
            #dpmax-search { flex:1; }
            #dpmax-filter { width:130px; }
            #dpmax-summary { padding:8px 13px; color:#9eabbc; font-size:11px; }
            #dpmax-list { overflow-y:auto; padding:0 10px 10px; }
            .dpmax-item { padding:11px; margin-bottom:8px; background:#202633;
                border:1px solid #343e4e; border-radius:9px; }
            .dpmax-top { display:flex; justify-content:space-between; gap:10px; align-items:flex-start; }
            .dpmax-name { font-weight:650; color:#f5f7fb; overflow-wrap:anywhere; }
            .dpmax-bureau { flex-shrink:0; color:#9eacc0; font-size:10px; }
            .dpmax-meta { display:flex; flex-wrap:wrap; gap:6px 12px; margin-top:6px;
                color:#aeb9c9; font-size:11px; }
            .dpmax-bottom { display:flex; align-items:center; justify-content:space-between;
                gap:8px; margin-top:10px; }
            .dpmax-date { color:#dce5f2; font-variant-numeric:tabular-nums; }
            .dpmax-copy { padding:6px 10px; color:#fff; background:#315fba;
                border:0; border-radius:6px; cursor:pointer; font-size:11px; font-weight:600; }
            .dpmax-copy.dp-copied { background:#18794e; }
            .dpmax-empty { padding:25px 12px; text-align:center; color:#9eabbc; }
            #dpmax-foot { padding:9px 13px; border-top:1px solid #303847;
                color:#8491a3; font-size:10px; }
        `;
        document.documentElement.appendChild(style);

        const launcher = document.createElement('button');
        launcher.id = 'dpmax-launcher';
        launcher.type = 'button';
        launcher.textContent = 'Negatives (0)';
        launcher.addEventListener('click', () => {
            panel.classList.toggle('dp-open');
            if (panel.classList.contains('dp-open')) render();
        });

        panel = document.createElement('section');
        panel.id = 'dpmax-panel';
        panel.innerHTML = `
            <div id="dpmax-head">
                <strong>DisputePro MAX · Negative Items</strong>
                <button id="dpmax-close" type="button" aria-label="Close">×</button>
            </div>
            <div id="dpmax-tools">
                <input id="dpmax-search" type="search" placeholder="Search account or number…">
                <select id="dpmax-filter" aria-label="Filter bureau">
                    <option value="ALL">All bureaus</option>
                    <option value="EXPERIAN">Experian</option>
                    <option value="EQUIFAX">Equifax</option>
                    <option value="TRANSUNION">TransUnion</option>
                </select>
            </div>
            <div id="dpmax-summary">Waiting for dispute data…</div>
            <div id="dpmax-list"></div>
            <div id="dpmax-foot">Dates use the API's dateReported value. Data is collected locally in this tab only.</div>
        `;

        document.body.appendChild(panel);
        document.body.appendChild(launcher);

        list = panel.querySelector('#dpmax-list');
        searchInput = panel.querySelector('#dpmax-search');
        filterSelect = panel.querySelector('#dpmax-filter');
        countLabel = panel.querySelector('#dpmax-summary');

        panel.querySelector('#dpmax-close').addEventListener('click', () => panel.classList.remove('dp-open'));
        searchInput.addEventListener('input', render);
        filterSelect.addEventListener('change', render);
        render();
    }

    function renderIfOpen() {
        if (panel?.classList.contains('dp-open')) render();
        const launcher = document.getElementById('dpmax-launcher');
        if (launcher) launcher.textContent = `Negatives (${STORE.size})`;
    }

    function render() {
        if (!list) return;
        const query = (searchInput?.value || '').trim().toLowerCase();
        const bureau = filterSelect?.value || 'ALL';

        const items = [...STORE.values()]
            .filter(item => bureau === 'ALL' || item.bureau === bureau)
            .filter(item => {
                const haystack = [
                    item.accountName, item.accountNumber, item.itemType, item.bureau,
                    item.disputeReason, item.status
                ].join(' ').toLowerCase();
                return haystack.includes(query);
            })
            .sort((a, b) => String(b.dateReported || '').localeCompare(String(a.dateReported || '')));

        countLabel.textContent = `${items.length} shown · ${STORE.size} unique negative items captured`;

        if (!items.length) {
            list.innerHTML = '<div class="dpmax-empty">No matching negative items captured yet.<br>Open the disputed-items page and let it load.</div>';
            return;
        }

        list.replaceChildren();
        for (const item of items) {
            const card = document.createElement('article');
            card.className = 'dpmax-item';

            const top = document.createElement('div');
            top.className = 'dpmax-top';

            const name = document.createElement('div');
            name.className = 'dpmax-name';
            name.textContent = item.accountName || 'Unnamed account';

            const bureauTag = document.createElement('div');
            bureauTag.className = 'dpmax-bureau';
            bureauTag.textContent = item.bureau || '';

            top.append(name, bureauTag);

            const meta = document.createElement('div');
            meta.className = 'dpmax-meta';
            const type = document.createElement('span');
            type.textContent = item.itemType || 'UNKNOWN';
            const number = document.createElement('span');
            number.textContent = item.accountNumber ? '••••' + String(item.accountNumber).slice(-4) : 'No account number';
            const balance = document.createElement('span');
            balance.textContent = item.balance == null ? '' : 'Balance: ' + Number(item.balance).toLocaleString('en-US');
            meta.append(type, number);
            if (balance.textContent) meta.append(balance);

            const bottom = document.createElement('div');
            bottom.className = 'dpmax-bottom';

            const date = document.createElement('span');
            date.className = 'dpmax-date';
            date.textContent = 'Reported: ' + (normalizeDate(item.dateReported) || 'Date unavailable');

            const copy = document.createElement('button');
            copy.type = 'button';
            copy.className = 'dpmax-copy';
            copy.textContent = 'Copy Date';
            copy.disabled = !item.dateReported;
            copy.addEventListener('click', () => copyText(normalizeDate(item.dateReported), copy));

            bottom.append(date, copy);
            card.append(top, meta, bottom);
            list.appendChild(card);
        }
    }

    function boot() {
        if (document.body) createUI();
        else new MutationObserver((_, observer) => {
            if (document.body) {
                createUI();
                observer.disconnect();
            }
        }).observe(document.documentElement, { childList: true, subtree: true });
    }

    boot();
})();
