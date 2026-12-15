// ==UserScript==
// @name         DisputePro MAX — Negatives Panel
// @namespace    doreso999-crypto
// @version      1.7.6
// @description  Reads the latest full credit report with bureau comparisons, history, and dispute metadata.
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
    let panel, list, searchInput, countLabel, latestDisputesUrl = '', latestCreditReportsUrl = '';
    const API_CACHE = new Map();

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
                    if (response.ok && /\/api\/clients\/[^/]+\/disputes(?:\?|$)/i.test(url)) latestDisputesUrl = url;
                    if (response.ok && /\/api\/clients\/[^/]+\/credit-reports(?:\?|$)/i.test(url)) latestCreditReportsUrl = url;
                    if (response.ok && /\/api\//i.test(url)) {
                        response.clone().text().then(text => {
                            try {
                                const payload = JSON.parse(text);
                                cacheApiPayload(url, payload);
                                collect(payload);
                            } catch (_) {}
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
                if (/\/api\/clients\/[^/]+\/disputes(?:\?|$)/i.test(url)) latestDisputesUrl = url;
                if (/\/api\/clients\/[^/]+\/credit-reports(?:\?|$)/i.test(url)) latestCreditReportsUrl = url;
                if (!/\/api\//i.test(url)) return;
                let body = this.responseType === 'json' ? this.response : this.responseText;
                body = maybeParse(body);
                if (body && typeof body === 'object') {
                    cacheApiPayload(url, body);
                    collect(body);
                }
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
            #dpmax-panel{position:fixed;right:22px;bottom:78px;z-index:2147483647;width:min(760px,calc(100vw - 28px));max-height:min(88vh,900px);display:none;flex-direction:column;overflow:hidden;color:#e8edf5;background:#171b24;border:1px solid #343c4b;border-radius:12px;box-shadow:0 12px 42px #0008;font:13px/1.45 system-ui,sans-serif}
            #dpmax-panel.dp-open{display:flex}
            #dpmax-head{display:flex;align-items:center;justify-content:space-between;padding:14px 15px;background:#202633;border-bottom:1px solid #343c4b}
            #dpmax-head strong{font-size:14px}
            #dpmax-close{color:#dce4ef;background:transparent;border:0;font-size:22px;cursor:pointer}
            #dpmax-tools{display:flex;gap:8px;padding:11px 12px;border-bottom:1px solid #303847;flex-wrap:wrap}
            #dpmax-search{min-width:0;padding:9px 10px;color:#e8edf5;background:#10141c;border:1px solid #394354;border-radius:7px;outline:none}
            #dpmax-search{flex:1;min-width:180px}#dpmax-copy-table{padding:8px 11px;color:#fff;background:#315fba;border:0;border-radius:7px;cursor:pointer;font-size:11px;font-weight:600;white-space:nowrap}#dpmax-copy-table:disabled{opacity:.45;cursor:not-allowed}
            #dpmax-summary{padding:8px 13px;color:#9eabbc;font-size:11px}
            #dpmax-simple-preview{display:none;margin:0 12px 10px;padding:11px;background:#10141c;border:1px solid #394354;border-radius:7px;overflow:auto;max-height:38vh}
            #dpmax-simple-preview.dp-visible{display:block}
            #dpmax-simple-preview pre{margin:0;color:#e8edf5;font:12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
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
            .dpmax-expand{margin-top:10px;padding:6px 9px;color:#dce7f7;background:#303b4d;border:1px solid #46546a;border-radius:6px;cursor:pointer;font-size:11px}
            .dpmax-fields{display:block;margin-top:10px;padding:9px;background:#121720;border:1px solid #303b4d;border-radius:7px}
            .dpmax-fields.dp-visible{display:block}
            .dpmax-field{display:grid;grid-template-columns:minmax(105px, .8fr) minmax(0, 1.5fr);gap:8px;padding:5px 0;border-bottom:1px solid #273140;overflow-wrap:anywhere}
            .dpmax-field:last-child{border-bottom:0}.dpmax-field-key{color:#91a4bd;font-size:10px}.dpmax-field-value{color:#e4eaf2;white-space:pre-wrap;word-break:break-word;font-size:11px}
            #dpmax-foot{padding:9px 13px;border-top:1px solid #303847;color:#8491a3;font-size:10px}
            #dpmax-api-table{padding:8px 11px;color:#fff;background:#18794e;border:0;border-radius:7px;cursor:pointer;font-size:11px;font-weight:600;white-space:nowrap}
            #dpmax-api-modal{position:fixed;inset:3vh 2vw;z-index:2147483647;display:none;flex-direction:column;overflow:hidden;background:#171b24;color:#e8edf5;border:1px solid #46546a;border-radius:12px;box-shadow:0 18px 60px #000b;font:12px/1.4 system-ui,sans-serif}
            #dpmax-api-modal.dp-visible{display:flex}#dpmax-api-modal header{display:flex;justify-content:space-between;align-items:center;padding:12px 15px;background:#202633;border-bottom:1px solid #343c4b}
            #dpmax-api-close{background:transparent;color:#fff;border:0;font-size:22px;cursor:pointer}#dpmax-api-status{padding:8px 14px;color:#aab8ca}
            #dpmax-api-content{overflow:auto;padding:12px} .dpmax-api-account{margin-bottom:18px;border:1px solid #384456;border-radius:8px;overflow:auto}
            .dpmax-api-title{padding:9px 11px;background:#252f3e;font-weight:700;min-width:600px}
            .dpmax-api-grid{border-collapse:collapse;width:100%;min-width:680px} .dpmax-api-grid th,.dpmax-api-grid td{padding:7px 9px;border:1px solid #303b4c;text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}
            .dpmax-api-grid th{background:#222b39;color:#cbd7e7;position:sticky;top:0}.dpmax-api-grid td:first-child{font-weight:600;color:#a9bad0;min-width:150px}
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
            <div id="dpmax-head"><strong>DisputePro MAX · Negative Items <span style="color:#91a4bd;font-size:11px;font-weight:500">v1.7.6</span></strong><button id="dpmax-close" type="button" aria-label="Close">×</button></div>
            <div id="dpmax-tools">
                <input id="dpmax-search" type="search" placeholder="Search account or number…">
                <button id="dpmax-copy-table" type="button">Copy Negative Items</button>
                <button id="dpmax-api-table" type="button">API Table (Temporary)</button>
            </div>
            <div id="dpmax-summary">Waiting for API responses…</div>
            <div id="dpmax-simple-preview" aria-live="polite"></div>
            <div id="dpmax-list"></div>
            <div id="dpmax-foot">Exports every field captured from the API, including nested values. One row per bureau record; data stays in this tab.</div>
        `;
        const apiModal = document.createElement('section');
        apiModal.id = 'dpmax-api-modal';
        apiModal.innerHTML = '<header><strong>API Account Table · Temporary</strong><button id="dpmax-api-close" type="button" aria-label="Close">×</button></header><div id="dpmax-api-status">Waiting for the DisputePro disputes API endpoint…</div><div id="dpmax-api-content"></div>';
        document.body.append(panel, launcher, apiModal);
        apiModal.querySelector('#dpmax-api-close').addEventListener('click', () => apiModal.classList.remove('dp-visible'));
        panel.querySelector('#dpmax-api-table').addEventListener('click', loadApiTable);
        list = panel.querySelector('#dpmax-list');
        searchInput = panel.querySelector('#dpmax-search');
        panel.querySelector('#dpmax-copy-table').addEventListener('click', () => copyNegativeItems());
        countLabel = panel.querySelector('#dpmax-summary');
        panel.querySelector('#dpmax-close').addEventListener('click', () => panel.classList.remove('dp-open'));
        searchInput.addEventListener('input', render);
        updateStatus();
        render();
    }

    function cacheApiPayload(url, payload) {
        // Keep JSON API responses in memory so detail data loaded by the app can
        // be joined to the negative-item list without opening each account.
        API_CACHE.set(url, payload);
    }

    function flattenObjects(value, output = [], seen = new WeakSet(), depth = 0) {
        value = maybeParse(value);
        if (!value || typeof value !== 'object' || depth > 18 || seen.has(value)) return output;
        seen.add(value);
        if (!Array.isArray(value)) output.push(value);
        for (const child of Array.isArray(value) ? value : Object.values(value)) {
            if (child && typeof child === 'object') flattenObjects(child, output, seen, depth + 1);
        }
        return output;
    }

    function normalizedIdentity(value) {
        return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    }

    function detailRecordsFor(record) {
        const accountNo = normalizedIdentity(record.accountNumber);
        const accountName = normalizedIdentity(record.accountName);
        const bureau = normalizedIdentity(record.bureau);
        const matches = [];
        for (const [url, payload] of API_CACHE) {
            for (const candidate of flattenObjects(payload)) {
                if (candidate === record) continue;
                const candidateNo = normalizedIdentity(candidate.accountNumber || candidate.account_number || candidate.account);
                const candidateName = normalizedIdentity(candidate.accountName || candidate.account_name || candidate.creditorName);
                const candidateBureau = normalizedIdentity(candidate.bureau || candidate.creditBureau);
                const sameAccount = accountNo && candidateNo && accountNo === candidateNo;
                const sameName = accountName && candidateName && accountName === candidateName;
                const sameBureau = !candidateBureau || !bureau || candidateBureau === bureau;
                if ((sameAccount || (!accountNo && sameName)) && sameBureau) {
                    matches.push({url, candidate});
                }
            }
        }
        return matches;
    }

    function mergedAccountRecord(record) {
        const merged = {...record};
        for (const match of detailRecordsFor(record)) {
            for (const [key, value] of Object.entries(match.candidate)) {
                if (merged[key] === undefined || merged[key] === null || merged[key] === '') merged[key] = value;
            }
        }
        return merged;
    }

    function findHistory(record) {
        const keys = ['paymentHistory','monthlyPaymentHistory','payment_history','history','monthlyHistory','paymentGrid'];
        for (const key of keys) if (record[key] !== undefined && record[key] !== null) return record[key];
        return null;
    }

    const API_ROW_DEFS = [
        ['Account #', ['accountNumber','account']],
        ['Type', ['accountType','type','itemType']],
        ['Condition', ['accountCondition','condition']],
        ['Pay status', ['payStatus','paymentStatus']],
        ['Worst status', ['worstStatus']],
        ['Balance', ['balance','currentBalance']],
        ['Limit', ['creditLimit','limit']],
        ['High balance', ['highBalance']],
        ['Past due', ['pastDue','pastDueAmount']],
        ['30/60/90 days late', ['daysLate','late30','late60','late90']],
        ['Monthly payment', ['monthlyPayment']],
        ['Terms', ['terms']],
        ['Opened', ['dateOpened','openedDate']],
        ['Closed', ['dateClosed','closedDate']],
        ['Reported', ['dateReported','reportedDate']],
        ['Last payment', ['lastPaymentDate','dateLastPayment']],
        ['Responsibility', ['responsibility','ownershipType']],
        ['Remarks', ['remarks','comments','notes']],
        ['Dispute reason', ['disputeReason']],
        ['Legal basis', ['legalBasis']],
        ['Letter reason', ['letterReason']],
        ['Letter instruction', ['letterInstruction']],
        ['Status', ['status']],
        ['Result', ['result']],
        ['Result date', ['resultDate']]
    ];

    function displayApiValue(value) {
        if (value === null || value === undefined || value === '') return '—';
        if (typeof value === 'object') return JSON.stringify(value, null, 2);
        return String(value);
    }

    async function loadApiTable() {
        const modal = document.getElementById('dpmax-api-modal');
        const status = document.getElementById('dpmax-api-status');
        const content = document.getElementById('dpmax-api-content');
        modal.classList.add('dp-visible');
        content.replaceChildren();

        if (!latestCreditReportsUrl) {
            status.textContent = 'No credit-reports request observed yet. Refresh the client report page, wait for it to load, then reopen this table.';
            return;
        }

        status.textContent = 'Fetching the full credit-report endpoint…';
        try {
            const response = await fetch(latestCreditReportsUrl, { credentials: 'include' });
            if (!response.ok) throw new Error('Credit reports HTTP ' + response.status);
            const payload = await response.json();
            const reports = Array.isArray(payload) ? payload : (Array.isArray(payload.reports) ? payload.reports : []);
            // The endpoint can return multiple historical imports containing the same
            // tradelines. Use only the newest report so historical snapshots are not
            // counted or displayed as additional accounts.
            const selectedReport = reports.slice().sort((a, b) =>
                new Date(b?.importedAt || 0).getTime() - new Date(a?.importedAt || 0).getTime()
            )[0] || null;
            const selectedReportAccounts = selectedReport?.analysis?.reportData?.accounts ||
                selectedReport?.reportData?.accounts || [];
            const accounts = selectedReportAccounts.map(account => ({
                ...account,
                __reportId: selectedReport.id || '',
                __importedAt: selectedReport.importedAt || '',
                __source: selectedReport.source || ''
            }));
            const negativeAccounts = accounts.filter(account => account.isNegative === true ||
                Object.values(account.bureaus || {}).some(bureau => bureau?.isNegative === true));
            window.__DP_MAX_NEGATIVE_ACCOUNTS__ = negativeAccounts;

            status.textContent = 'Full credit-report response: ' + reports.length + ' report(s) found; using newest import ' +
                (selectedReport?.importedAt || '(date unavailable)') + ' · ' +
                accounts.length + ' account(s), ' + negativeAccounts.length + ' negative account(s). ' +
                'Showing account-level and bureau-specific data from the selected report only.';

            if (!accounts.length) {
                content.textContent = 'The response loaded, but no accounts were found at reports[].analysis.reportData.accounts[].';
                return;
            }

            const bureauOrder = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
            const accountFields = [
                ['Account name', 'name'], ['Account number', 'accountNumber'],
                ['Account type', 'accountType'], ['Account category', 'accountCategory'],
                ['Open status', 'isOpen'], ['Negative flag', 'isNegative'],
                ['Creditor contact', 'creditorContact'], ['Report source', '__source'],
                ['Imported at', '__importedAt'], ['Credit report ID', '__reportId']
            ];
            const bureauFields = [
                ['Account name', 'accountName'], ['Account number', 'accountNumber'],
                ['Account type', 'accountType'], ['Type detail', 'typeDetail'],
                ['Condition', 'accountCondition'], ['Open/closed', 'openClosed'],
                ['Payment status', 'payStatusText'], ['Worst payment status', 'worstPayStatus'],
                ['Balance', 'balance'], ['Balance reported', 'balanceReported'],
                ['Credit limit', 'creditLimit'], ['Credit limit reported', 'creditLimitReported'],
                ['High balance', 'highBalance'], ['High credit reported', 'highCreditReported'],
                ['Past due', 'pastDue'], ['Past due reported', 'pastDueReported'],
                ['30-day lates', 'late30'], ['60-day lates', 'late60'], ['90-day lates', 'late90'],
                ['Monthly payment', 'monthlyPayment'], ['Monthly payment reported', 'monthlyPaymentReported'],
                ['Terms', 'terms'], ['Terms in months', 'termsMonths'],
                ['Date opened', 'dateOpened'], ['Date closed', 'dateClosed'],
                ['Date reported', 'dateReported'], ['Last payment date', 'lastPaymentDate'],
                ['Date of first delinquency', 'dateOfFirstDelinquency'],
                ['Responsibility', 'responsibility'], ['Designator', 'designator'],
                ['Portfolio type', 'portfolioType'], ['Original creditor', 'originalCreditor'],
                ['Subscriber code', 'subscriberCode'], ['Negative flag', 'isNegative'],
                ['Late history reported', 'latesReported'], ['Remarks', 'remarks']
            ];

            const makeTable = (headers, rows) => {
                const table = document.createElement('table');
                table.className = 'dpmax-api-grid';
                const thead = document.createElement('thead');
                const trh = document.createElement('tr');
                headers.forEach(label => { const th = document.createElement('th'); th.textContent = label; trh.appendChild(th); });
                thead.appendChild(trh); table.appendChild(thead);
                const tbody = document.createElement('tbody');
                rows.forEach(row => {
                    const tr = document.createElement('tr');
                    row.forEach(value => { const td = document.createElement('td'); td.textContent = displayApiValue(value); tr.appendChild(td); });
                    tbody.appendChild(tr);
                });
                table.appendChild(tbody);
                return table;
            };

            const renderFieldComparison = (definitions, account, bureaus) => {
                const rows = definitions.map(([label, key]) => [
                    label,
                    ...bureauOrder.map(code => {
                        const bureau = bureaus[code];
                        return bureau && Object.prototype.hasOwnProperty.call(bureau, key) ? bureau[key] : '—';
                    })
                ]);
                return makeTable(['Field', ...bureauOrder], rows);
            };

            negativeAccounts.forEach((account, index) => {
                const wrap = document.createElement('section');
                wrap.className = 'dpmax-api-account';
                const title = document.createElement('div');
                title.className = 'dpmax-api-title';
                title.textContent = (account.name || 'Unnamed account') +
                    (account.accountNumber ? ' · ' + account.accountNumber : '') +
                    ' · ' + (account.isOpen ? 'Open' : 'Not marked open');
                wrap.appendChild(title);

                const accountRows = accountFields.map(([label, key]) => [label, account[key]]);
                wrap.appendChild(makeTable(['Account-level field', 'Value'], accountRows));

                const bureaus = account.bureaus || {};
                wrap.appendChild(renderFieldComparison(bureauFields, account, bureaus));

                const historyTitle = document.createElement('div');
                historyTitle.className = 'dpmax-api-title';
                historyTitle.textContent = 'Monthly payment history';
                wrap.appendChild(historyTitle);
                const historyRows = [];
                bureauOrder.forEach(code => {
                    const history = Array.isArray(bureaus[code]?.history) ? bureaus[code].history : [];
                    if (!history.length) {
                        historyRows.push([code, 'No history supplied']);
                    } else {
                        history.forEach(entry => historyRows.push([code, entry.date || '—', entry.status ?? '—']));
                    }
                });
                wrap.appendChild(makeTable(['Bureau', 'Month', 'Reported status'], historyRows));

                content.appendChild(wrap);
            });

            if (!negativeAccounts.length) {
                const note = document.createElement('div');
                note.style.cssText = 'padding:12px;color:#aab8ca';
                note.textContent = 'No accounts were marked negative at account or bureau level. The response contains ' + accounts.length + ' accounts.';
                content.appendChild(note);
            }

            // Keep dispute-specific fields available as a separate data source.
            if (latestDisputesUrl) {
                try {
                    const disputeResponse = await fetch(latestDisputesUrl, { credentials: 'include' });
                    if (disputeResponse.ok) {
                        const disputePayload = await disputeResponse.json();
                        const disputeItems = Array.isArray(disputePayload.disputeItems) ? disputePayload.disputeItems : [];
                        status.textContent += ' Dispute metadata endpoint also returned ' + disputeItems.length + ' dispute record(s); it remains separate from the credit-report source.';
                    }
                } catch (_) {}
            }
        } catch (error) {
            status.textContent = 'Credit-report request failed: ' + error.message;
        }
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

    function exportValue(value) {
        if (value === null || value === undefined) return '';
        if (typeof value === 'object') return JSON.stringify(value);
        return String(value);
    }

    function bureauCode(value) {
        const raw = String(value || '').toUpperCase();
        if (raw.includes('EQUIFAX') || raw === 'EQU') return 'EQU';
        if (raw.includes('EXPERIAN') || raw === 'EXP' || raw === 'EX') return 'EXP';
        if (raw.includes('TRANSUNION') || raw === 'TU') return 'TU';
        return '';
    }

    function negativeType(account, bureauRecords) {
        const candidates = [
            account.itemType, account.negativeType, account.accountCategory,
            account.accountType,
            ...bureauRecords.flatMap(({data}) => [
                data.itemType, data.negativeType, data.accountCondition,
                data.typeDetail, data.accountCategory, data.accountType,
                data.payStatusText, data.worstPayStatus, data.remarks
            ])
        ].filter(Boolean).map(value => String(value).replace(/[_-]+/g, ' ').toLowerCase());
        const rules = [
            ['Bankruptcy', /bankrupt/],
            ['Foreclosure', /foreclos/],
            ['Repossession', /repossession|repossess/],
            ['Collection', /collection/],
            ['Charge Off', /charge.?off|charged.?off/],
            ['Late Payment', /late payment|past due|days late|delinquen/],
            ['Public Record', /public record|judgment|tax lien/]
        ];
        for (const [label, pattern] of rules) {
            if (candidates.some(value => pattern.test(value))) return label;
        }
        return 'Negative Item';
    }

    async function copyNegativeItems() {
        const button = panel.querySelector('#dpmax-copy-table');
        button.disabled = true;
        button.textContent = 'Preparing…';

        try {
            // Fetch the same full-report source directly. The user does not need
            // to open API Table (Temporary) before generating the simplified list.
            let accounts = window.__DP_MAX_NEGATIVE_ACCOUNTS__ || [];
            if (latestCreditReportsUrl) {
                const response = await fetch(latestCreditReportsUrl, { credentials: 'include' });
                if (!response.ok) throw new Error('Credit report request failed: HTTP ' + response.status);
                const payload = await response.json();
                const reports = Array.isArray(payload) ? payload : (Array.isArray(payload.reports) ? payload.reports : []);
                const newest = reports.slice().sort((a, b) =>
                    new Date(b?.importedAt || 0).getTime() - new Date(a?.importedAt || 0).getTime()
                )[0];
                const rows = newest?.analysis?.reportData?.accounts || newest?.reportData?.accounts || [];
                accounts = rows.filter(account => account.isNegative === true ||
                    Object.values(account.bureaus || {}).some(bureau => bureau?.isNegative === true));
                window.__DP_MAX_NEGATIVE_ACCOUNTS__ = accounts;
            }
            if (!accounts.length) throw new Error('No negative accounts found. Load the client credit report, then try again.');

            const bureauNames = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
        const blocks = accounts.map(account => {
            const bureaus = account.bureaus || {};
            const selected = bureauNames
                .filter(name => bureaus[name] &&
                    (account.isNegative === true || bureaus[name].isNegative === true))
                .map(name => ({code: bureauCode(name), data: bureaus[name]}))
                .filter(entry => entry.code);

            const byNumber = new Map();
            for (const entry of selected) {
                const number = String(entry.data.accountNumber || account.accountNumber || '').trim();
                if (!number) continue;
                if (!byNumber.has(number)) byNumber.set(number, []);
                byNumber.get(number).push(entry.code);
            }

            const numberLines = [...byNumber.entries()].map(([number, codes]) => {
                const uniqueCodes = [...new Set(codes)];
                // Only append bureau labels when the account number differs
                // between bureaus. A shared number is printed on its own line.
                return number + (byNumber.size > 1 ? ' (' + uniqueCodes.join(' - ') + ')' : '');
            });

            const rawBalance = account.balance ??
                selected.find(entry => entry.data.balance !== undefined && entry.data.balance !== null)?.data.balance;
            const balance = rawBalance === undefined || rawBalance === null || rawBalance === ''
                ? 'Balance unavailable'
                : (typeof rawBalance === 'number'
                    ? rawBalance.toLocaleString('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: 2})
                    : String(rawBalance));
            const type = negativeType(account, selected);
            const coverage = [...new Set(selected.map(entry => entry.code))];
            const bureauLabel = coverage.length === 3 ? '3BR' : coverage.join(' - ') || 'Unknown Bureau';

            return [
                account.name || selected.find(entry => entry.data.accountName)?.data.accountName || 'Unnamed creditor',
                ...numberLines,
                balance,
                bureauLabel + ' - ' + type
            ].join('\n');
        });

            const simplifiedText = blocks.join('\n\n').trim();
            const preview = panel.querySelector('#dpmax-simple-preview');
            preview.replaceChildren();
            accounts.forEach((account, index) => {
                const card = document.createElement('article');
                card.className = 'dpmax-simple-card';
                const name = document.createElement('div');
                name.className = 'dpmax-simple-name';
                name.textContent = account.name || 'Unnamed creditor';
                const lines = document.createElement('div');
                lines.className = 'dpmax-simple-lines';
                lines.textContent = blocks[index] || '';
                // Keep the creditor title separate from the copied detail block.
                lines.textContent = lines.textContent.split('\n').slice(1).join('\n');
                card.append(name, lines);
                preview.appendChild(card);
            });
            preview.classList.add('dp-visible');

            // Copy the same simplified account details shown in the individual cards.
            await navigator.clipboard.writeText(simplifiedText);
            button.textContent = 'Copied';
            button.classList.add('dp-copied');
            setTimeout(() => {
                button.textContent = 'Copy Negative Items';
                button.classList.remove('dp-copied');
                button.disabled = false;
            }, 1200);
        } catch (error) {
            button.textContent = 'Copy failed';
            const preview = panel.querySelector('#dpmax-simple-preview');
            preview.replaceChildren();
            const errorCard = document.createElement('article');
            errorCard.className = 'dpmax-simple-card';
            errorCard.textContent = error.message;
            preview.appendChild(errorCard);
            preview.classList.add('dp-visible');
            button.disabled = false;
        }
    }

    function copyTable(groups) {
        if (!groups.length) return;
        // One row per original bureau record prevents bureau-specific values from
        // being collapsed or overwritten when visually grouped by account.
        const records = groups.flatMap(group => group.records.map(record => ({
            groupKey: group.key,
            record
        })));
        const fieldNames = [...new Set(records.flatMap(entry => Object.keys(entry.record)))];
        const columns = ['accountGroupKey', ...fieldNames];
        const cell = value => exportValue(value).replace(/[\\t\\r\\n]+/g, ' ').trim();
        const rows = records.map(entry => [entry.groupKey, ...fieldNames.map(field => entry.record[field])]);
        const tsv = [columns, ...rows].map(row => row.map(cell).join('\\t')).join('\\n');
        const button = panel.querySelector('#dpmax-copy-table');
        copyText(tsv, button);
    }

    function render() {
        if (!list) return;
        const groups = getVisibleGroups();
        const tableCopyButton = panel.querySelector('#dpmax-copy-table');
        if (tableCopyButton) tableCopyButton.disabled = false;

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
            const name = document.createElement('div'); name.className = 'dpmax-name';
            name.textContent = item.accountName || 'Unnamed account';
            const bureauTag = document.createElement('div'); bureauTag.className = 'dpmax-bureau';
            bureauTag.textContent = [...new Set(records.map(record => record.bureau).filter(Boolean))].join(' / ');
            top.append(name,bureauTag);

            const meta = document.createElement('div'); meta.className = 'dpmax-meta';
            const type = document.createElement('span'); type.textContent = item.itemType || 'UNKNOWN';
            const number = document.createElement('span');
            number.textContent = item.accountNumber ? 'Account: ' + String(item.accountNumber) : 'No account number';
            meta.append(type,number);
            for (const record of records) {
                const details = document.createElement('span');
                details.textContent = [record.bureau || 'Unknown bureau',
                    'Balance: ' + (record.balance ?? '—'),
                    'Reported: ' + (normalizeDate(record.dateReported) || '—'),
                    'Status: ' + (record.status ?? '—')].join(' · ');
                meta.append(details);
            }

            const expand = document.createElement('button');
            expand.type = 'button';
            expand.className = 'dpmax-expand';
            expand.textContent = 'Show all captured fields (' + records.length + ' record' + (records.length === 1 ? '' : 's') + ')';
            const fields = document.createElement('div');
            fields.className = 'dpmax-fields dp-visible';
            for (const record of records) {
                const heading = document.createElement('div');
                heading.className = 'dpmax-field-key';
                heading.style.cssText = 'font-weight:700;margin:8px 0 4px';
                heading.textContent = (record.bureau || 'Unknown bureau') + ' · ' + (record.id || 'Record');
                fields.appendChild(heading);
                for (const key of Object.keys(record)) {
                    const line = document.createElement('div'); line.className = 'dpmax-field';
                    const fieldKey = document.createElement('div'); fieldKey.className = 'dpmax-field-key';
                    fieldKey.textContent = key;
                    const fieldValue = document.createElement('div'); fieldValue.className = 'dpmax-field-value';
                    fieldValue.textContent = record[key] === null ? 'null' :
                        (record[key] === undefined ? '' : (typeof record[key] === 'object'
                            ? JSON.stringify(record[key], null, 2) : String(record[key])));
                    line.append(fieldKey,fieldValue);
                    fields.appendChild(line);
                }
            }
            expand.addEventListener('click', () => {
                const isVisible = fields.classList.toggle('dp-visible');
                expand.textContent = (isVisible ? 'Hide' : 'Show') + ' all captured fields (' +
                    records.length + ' record' + (records.length === 1 ? '' : 's') + ')';
            });

            expand.textContent = 'All captured fields';
            expand.disabled = true;
            card.append(top,meta,fields);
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
