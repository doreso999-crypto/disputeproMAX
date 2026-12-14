// ==UserScript==
// @name         DisputePro MAX — Negatives Panel
// @namespace    doreso999-crypto
// @version      1.3.0
// @description  Collect DisputePro dispute items from API responses and show them in a searchable floating panel.
// @match        https://*.disputepro.net/*
// @match        https://disputepro.net/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==

(() => {
    'use strict';
    if (window.__DP_MAX_NEGATIVES_INSTALLED__) return;
    window.__DP_MAX_NEGATIVES_INSTALLED__ = true;

    const STORE = new Map();
    const NEGATIVE_TYPES = new Set([
        'COLLECTION', 'CHARGE_OFF', 'LATE_PAYMENT', 'BANKRUPTCY',
        'REPOSSESSION', 'FORECLOSURE', 'PUBLIC_RECORD', 'OTHER', 'INQUIRY'
    ]);
    let responseCount = 0;
    let matchingPayloads = 0;
    let panel, list, searchInput, countLabel;

    const normalizeDate = value => {
        if (!value) return '';
        const raw = String(value);
        const d = new Date(raw);
        return Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString('en-US', {
            year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC'
        });
    };

    function maybeParse(value) {
        if (typeof value !== 'string') return value;
        const trimmed = value.trim();
        if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return value;
        try { return JSON.parse(trimmed); } catch (_) { return value; }
    }

    function collect(payload) {
        responseCount++;
        const visited = new WeakSet();
        let foundInThisPayload = false;

        function walk(value, depth) {
            value = maybeParse(value);
            if (!value || typeof value !== 'object' || depth > 20 || visited.has(value)) return;
            visited.add(value);

            if (!Array.isArray(value) && Array.isArray(value.disputeItems)) {
                foundInThisPayload = true;
                for (const item of value.disputeItems) {
                    if (!item || typeof item !== 'object') continue;
                    const type = String(item.itemType || '').toUpperCase();
                    if (!item.id || !NEGATIVE_TYPES.has(type)) continue;
                    STORE.set(String(item.id), item);
                }
            }

            // Also recognize a direct array of dispute-item records in case the
            // API wraps/renames the collection key.
            if (Array.isArray(value) && value.length && value.some(item =>
                item && typeof item === 'object' && item.id &&
                (item.itemType || item.accountName) && ('dateReported' in item || 'dateOpened' in item)
            )) {
                foundInThisPayload = true;
                for (const item of value) {
                    if (!item || typeof item !== 'object' || !item.id) continue;
                    const type = String(item.itemType || '').toUpperCase();
                    if (NEGATIVE_TYPES.has(type)) STORE.set(String(item.id), item);
                }
            }

            if (Array.isArray(value)) {
                for (const child of value) walk(child, depth + 1);
            } else {
                for (const child of Object.values(value)) {
                    if (child && typeof child === 'object') walk(child, depth + 1);
                    else if (typeof child === 'string') {
                        const parsed = maybeParse(child);
                        if (parsed && typeof parsed === 'object') walk(parsed, depth + 1);
                    }
                }
            }
        }

        walk(payload, 0);
        if (foundInThisPayload) matchingPayloads++;
        updateStatus();
    }

    // Install hooks in the page's JavaScript world so the application's fetch/XHR
    // calls pass through them (the previous version could run in an isolated world).
    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
        window.fetch = function (...args) {
            return originalFetch.apply(this, args).then(response => {
                try {
                    const url = response.url || String(args[0]?.url || args[0] || '');
                    if (response.ok && /api|dispute|negative|credit/i.test(url)) {
                        response.clone().text().then(text => {
                            try { collect(JSON.parse(text)); } catch (_) {}
                        }).catch(() => {});
                    }
                } catch (_) {}
                return response;
            });
        };
    }

    const originalXhrOpen = XMLHttpRequest.prototype.open;
    const originalXhrSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        this.__dpMaxUrl = String(url || '');
        return originalXhrOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (...args) {
        this.addEventListener('load', function () {
            try {
                if (this.status < 200 || this.status >= 300) return;
                const url = this.responseURL || this.__dpMaxUrl || '';
                if (!/api|dispute|negative|credit/i.test(url)) return;
                let body = this.responseType === 'json' ? this.response : this.responseText;
                body = maybeParse(body);
                if (body && typeof body === 'object') collect(body);
            } catch (_) {}
        });
        return originalXhrSend.apply(this, args);
    };

    function copyText(value, button) {
        if (!value) return;
        const done = () => {
            const previous = button.textContent;
            button.textContent = 'Copied';
            button.classList.add('dp-copied');
            setTimeout(() => {
                button.textContent = previous;
                button.classList.remove('dp-copied');
            }, 1000);
        };
        if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(value).then(done).catch(() => legacyCopy(value, done));
        } else legacyCopy(value, done);
    }

    function legacyCopy(value, done) {
        const input = document.createElement('textarea');
        input.value = value;
        input.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.appendChild(input);
        input.select();
        try { document.execCommand('copy'); done(); } finally { input.remove(); }
    }

    function updateStatus() {
        const launcher = document.getElementById('dpmax-launcher');
        if (launcher) launcher.textContent = 'Negatives (' + STORE.size + ')';
        if (countLabel) {
            countLabel.textContent = STORE.size
                ? STORE.size + ' unique negative items · ' + responseCount + ' API responses inspected'
                : 'No items yet · ' + responseCount + ' API responses inspected · ' + matchingPayloads + ' matching payloads';
        }
        if (panel?.classList.contains('dp-open')) render();
    }

    function createUI() {
        if (!document.body || document.getElementById('dpmax-launcher')) return;
        const style = document.createElement('style');
        style.textContent = `
            #dpmax-launcher{position:fixed;right:22px;bottom:22px;z-index:2147483646;border:0;border-radius:999px;padding:12px 17px;background:#2563eb;color:#fff;font:600 13px system-ui,sans-serif;box-shadow:0 5px 22px #0004;cursor:pointer}
            #dpmax-panel{position:fixed;right:22px;bottom:78px;z-index:2147483647;width:min(440px,calc(100vw - 28px));max-height:min(72vh,720px);display:none;flex-direction:column;overflow:hidden;color:#e8edf5;background:#171b24;border:1px solid #343c4b;border-radius:12px;box-shadow:0 12px 42px #0008;font:13px/1.45 system-ui,sans-serif}
            #dpmax-panel.dp-open{display:flex}
            #dpmax-head{display:flex;align-items:center;justify-content:space-between;padding:14px 15px;background:#202633;border-bottom:1px solid #343c4b}
            #dpmax-head strong{font-size:14px}
            #dpmax-close{color:#dce4ef;background:transparent;border:0;font-size:22px;cursor:pointer}
            #dpmax-tools{display:flex;gap:8px;padding:11px 12px;border-bottom:1px solid #303847;flex-wrap:wrap}
            #dpmax-search{min-width:0;padding:9px 10px;color:#e8edf5;background:#10141c;border:1px solid #394354;border-radius:7px;outline:none}
            #dpmax-search{flex:1;min-width:180px}#dpmax-copy-table{padding:8px 11px;color:#fff;background:#315fba;border:0;border-radius:7px;cursor:pointer;font-size:11px;font-weight:600;white-space:nowrap}#dpmax-copy-table:disabled{opacity:.45;cursor:not-allowed}
            #dpmax-summary{padding:8px 13px;color:#9eabbc;font-size:11px}
            #dpmax-list{overflow-y:auto;padding:0 10px 10px}
            .dpmax-item{padding:11px;margin-bottom:8px;background:#202633;border:1px solid #343e4e;border-radius:9px}
            .dpmax-top{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}
            .dpmax-name{font-weight:650;color:#f5f7fb;overflow-wrap:anywhere}
            .dpmax-bureau{flex-shrink:0;color:#9eacc0;font-size:10px}
            .dpmax-meta{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:6px;color:#aeb9c9;font-size:11px}
            .dpmax-bottom{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px}
            .dpmax-date{color:#dce5f2;font-variant-numeric:tabular-nums}
            .dpmax-copy{padding:6px 10px;color:#fff;background:#315fba;border:0;border-radius:6px;cursor:pointer;font-size:11px;font-weight:600}
            .dpmax-copy.dp-copied{background:#18794e}
            .dpmax-empty{padding:25px 12px;text-align:center;color:#9eabbc}
            #dpmax-foot{padding:9px 13px;border-top:1px solid #303847;color:#8491a3;font-size:10px}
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
            <div id="dpmax-head"><strong>DisputePro MAX · Negative Items</strong><button id="dpmax-close" type="button" aria-label="Close">×</button></div>
            <div id="dpmax-tools">
                <input id="dpmax-search" type="search" placeholder="Search account or number…">
                <button id="dpmax-copy-table" type="button">Copy All Accounts</button>
            </div>
            <div id="dpmax-summary">Waiting for API responses…</div>
            <div id="dpmax-list"></div>
            <div id="dpmax-foot">Copies every grouped account across all bureaus, including all displayed fields and full account numbers. Data stays in this tab.</div>
        `;
        document.body.append(panel, launcher);
        list = panel.querySelector('#dpmax-list');
        searchInput = panel.querySelector('#dpmax-search');
        panel.querySelector('#dpmax-copy-table').addEventListener('click', () => copyTable(getVisibleGroups()));
        countLabel = panel.querySelector('#dpmax-summary');
        panel.querySelector('#dpmax-close').addEventListener('click', () => panel.classList.remove('dp-open'));
        searchInput.addEventListener('input', render);
        updateStatus();
        render();
    }

    function accountKey(item) {
        const name = String(item.accountName || '').trim().toLowerCase().replace(/\s+/g, ' ');
        const number = String(item.accountNumber || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const type = String(item.itemType || '').trim().toUpperCase();
        return number ? [name, number, type].join('|') : [name, type].join('|');
    }

    function getVisibleGroups() {
        const query = (searchInput?.value || '').trim().toLowerCase();
        const groups = new Map();
        for (const item of STORE.values()) {
            const key = accountKey(item);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(item);
        }
        return [...groups.entries()].map(([key, records]) => ({ key, records }))
            .filter(group => {
                const first = group.records[0];
                const searchable = [
                    first.accountName, first.accountNumber, first.itemType,
                    ...group.records.map(item => [item.bureau, item.balance, item.dateReported, item.status].join(' '))
                ].join(' ').toLowerCase();
                return searchable.includes(query);
            })
            .sort((a,b) => String(b.records[0].dateReported || '').localeCompare(String(a.records[0].dateReported || '')));
    }

    function copyTable(groups) {
        if (!groups.length) return;
        const columns = ['Account Name','Bureaus','Account Number','Item Type','Bureau Details (Balance | Date Reported | Status)'];
        const cell = value => String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();
        const rows = groups.map(group => {
            const records = group.records;
            const first = records[0];
            const bureaus = [...new Set(records.map(item => String(item.bureau || '').trim()).filter(Boolean))].join(', ');
            const details = records.map(item => {
                const bureau = item.bureau || 'Unknown bureau';
                return bureau + ': ' + [
                    'Balance=' + (item.balance ?? ''),
                    'Date Reported=' + normalizeDate(item.dateReported),
                    'Status=' + (item.status ?? '')
                ].join(' | ');
            }).join(' ; ');
            return [first.accountName, bureaus, first.accountNumber, first.itemType, details];
        });
        const tsv = [columns, ...rows].map(row => row.map(cell).join('\t')).join('\n');
        const button = panel.querySelector('#dpmax-copy-table');
        copyText(tsv, button);
    }

    function render() {
        if (!list) return;
        const groups = getVisibleGroups();
        const tableCopyButton = panel.querySelector('#dpmax-copy-table');
        if (tableCopyButton) tableCopyButton.disabled = !groups.length;

        list.replaceChildren();
        if (!groups.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = 'No matching items captured. Check the capture counter above after the disputed-items page loads.';
            list.appendChild(empty);
            return;
        }

        for (const group of groups) {
            const records = group.records;
            const item = records[0];
            const card = document.createElement('article');
            card.className = 'dpmax-item';
            const top = document.createElement('div'); top.className = 'dpmax-top';
            const name = document.createElement('div'); name.className = 'dpmax-name'; name.textContent = item.accountName || 'Unnamed account';
            const bureauTag = document.createElement('div'); bureauTag.className = 'dpmax-bureau';
            bureauTag.textContent = [...new Set(records.map(record => record.bureau).filter(Boolean))].join(' / ');
            top.append(name,bureauTag);

            const meta = document.createElement('div'); meta.className = 'dpmax-meta';
            const type = document.createElement('span'); type.textContent = item.itemType || 'UNKNOWN';
            const number = document.createElement('span'); number.textContent = item.accountNumber ? 'Account: ' + String(item.accountNumber) : 'No account number';
            meta.append(type,number);
            for (const record of records) {
                const details = document.createElement('span');
                details.textContent = [record.bureau || 'Unknown bureau', 'Balance: ' + (record.balance ?? '—'), 'Reported: ' + (normalizeDate(record.dateReported) || '—'), 'Status: ' + (record.status ?? '—')].join(' · ');
                meta.append(details);
            }
            card.append(top,meta);
            list.append(card);
        }
    }

    function boot() {
        if (document.body) createUI();
        else new MutationObserver((_,observer) => {
            if (document.body) { createUI(); observer.disconnect(); }
        }).observe(document.documentElement,{childList:true,subtree:true});
    }
    boot();
})();
