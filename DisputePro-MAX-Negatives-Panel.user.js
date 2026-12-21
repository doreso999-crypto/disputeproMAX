// ==UserScript==
// @name         DisputePro MAX — Negatives Panel
// @namespace    doreso999-crypto
// @version      1.9.1
// @description  MFSN credit-report capture for all accounts, negatives, and inquiries. Panel also opens on DisputePro without capturing its data.
// @match        https://*.myfreescorenow.com/*
// @match        https://myfreescorenow.com/*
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
    const IS_MFSN_HOST = /(^|\.)myfreescorenow\.com$/i.test(location.hostname);

    const STORE = new Map();
    const NEGATIVE_TYPES = new Set([
        'COLLECTION', 'CHARGE_OFF', 'LATE_PAYMENT', 'BANKRUPTCY',
        'REPOSSESSION', 'FORECLOSURE', 'PUBLIC_RECORD', 'OTHER', 'INQUIRY'
    ]);
    let responseCount = 0;
    let matchingPayloads = 0;
    let panel, list, searchInput, countLabel, latestDisputesUrl = '', latestCreditReportsUrl = '';
    let activeView = 'negatives';
    let latestInquiries = [];
    let latestMfsnData = null;
    let latestAllAccounts = [];
    let latestComparison = {items: [], warning: 'Load a report to compare MFSN snapshots.', metadata: null};
    let activeClientId = '';
    let clientGeneration = 0;
    let lastPageRoute = location.pathname + location.search + location.hash;

    // =========================================================================
    // MODULE 01 — API CONFIGURATION AND REQUEST LIFECYCLE
    // =========================================================================
    // Reuse the active DisputePro session. Never store credentials or tokens.
    const API_CONFIG = Object.freeze({
        creditReportsPath: /\/api\/clients\/[^/]+\/credit-reports\/?$/i,
        disputesPath: /\/api\/clients\/[^/]+\/disputes\/?$/i,
        requestTimeoutMs: 20000,
        maxStoredDisputeItems: 500
    });

    /**
     * Classify only same-origin API URLs. This is also the allow-list used by
     * requestApiJson(), preventing a captured URL from being replayed elsewhere.
     */
    function classifyApiEndpoint(rawUrl) {
        try {
            const url = new URL(rawUrl, location.href);
            if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return null;
            if (API_CONFIG.creditReportsPath.test(url.pathname)) return 'creditReports';
            if (API_CONFIG.disputesPath.test(url.pathname)) return 'disputes';
            return 'api';
        } catch (_) {
            return null;
        }
    }

    function clientIdFromApiUrl(rawUrl) {
        try {
            const url = new URL(rawUrl, location.href);
            if (url.origin !== location.origin) return '';
            const parts = url.pathname.split('/');
            if (parts[1]?.toLowerCase() !== 'api' || parts[2]?.toLowerCase() !== 'clients' || !parts[3]) return '';
            return decodeURIComponent(parts[3]);
        } catch (_) {
            return '';
        }
    }

    function resetClientScopedState(nextClientId = '') {
        activeClientId = nextClientId;
        clientGeneration++;
        latestCreditReportsUrl = '';
        latestDisputesUrl = '';
        STORE.clear();
        responseCount = 0;
        matchingPayloads = 0;
        latestInquiries = [];
        latestMfsnData = null;
        latestAllAccounts = [];
        window.__DP_MAX_ALL_ACCOUNTS__ = [];
        latestComparison = {items: [], warning: 'Client changed. Load the new client report to compare MFSN snapshots.', metadata: null};
        window.__DP_MAX_INQUIRIES__ = [];
        window.__DP_MAX_NEGATIVE_ACCOUNTS__ = [];
        updateInquiryCount();
        updateNegativeCounts([]);
        updateStatus();
    }

    function noteClientRequest(rawUrl, method = 'GET') {
        if (String(method).toUpperCase() !== 'GET' || !classifyApiEndpoint(rawUrl)) return '';
        const clientId = clientIdFromApiUrl(rawUrl);
        if (!clientId) return '';
        if (activeClientId && activeClientId !== clientId) resetClientScopedState(clientId);
        else if (!activeClientId) activeClientId = clientId;
        return clientId;
    }

    function isActiveClientUrl(rawUrl) {
        const clientId = clientIdFromApiUrl(rawUrl);
        return Boolean(clientId && activeClientId && clientId === activeClientId);
    }

    function captureApiEndpoint(rawUrl, method = 'GET', allowClientSwitch = true) {
        if (String(method).toUpperCase() !== 'GET') return;
        const type = classifyApiEndpoint(rawUrl);
        if (!type) return;
        const clientId = allowClientSwitch ? noteClientRequest(rawUrl, method) : clientIdFromApiUrl(rawUrl);
        if (!clientId || clientId !== activeClientId) return;
        const url = new URL(rawUrl, location.href).href;
        if (type === 'creditReports') latestCreditReportsUrl = url;
        if (type === 'disputes') latestDisputesUrl = url;
    }

    /**
     * Request JSON through the current authenticated tab session.
     * Provides distinct errors for HTTP rejection, timeout, and schema/JSON issues.
     */
    async function requestApiJson(rawUrl, purpose = 'API request') {
        const endpointType = classifyApiEndpoint(rawUrl);
        if (endpointType !== 'creditReports' && endpointType !== 'disputes') {
            throw new Error(purpose + ': URL is not an approved credit-report or disputes endpoint.');
        }
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), API_CONFIG.requestTimeoutMs);
        try {
            const response = await fetch(rawUrl, {
                method: 'GET',
                credentials: 'include',
                cache: 'no-store',
                signal: controller.signal,
                headers: {Accept: 'application/json'}
            });
            if (!response.ok) {
                throw new Error(purpose + ': HTTP ' + response.status +
                    (response.status === 401 || response.status === 403 ? ' (session or permission rejected)' :
                    response.status === 429 ? ' (rate limited)' : ''));
            }
            const body = await response.text();
            try {
                return JSON.parse(body);
            } catch (_) {
                throw new Error(purpose + ': server returned invalid JSON.');
            }
        } catch (error) {
            if (error.name === 'AbortError') {
                throw new Error(purpose + ': request timed out after ' + API_CONFIG.requestTimeoutMs + ' ms.');
            }
            throw error;
        } finally {
            clearTimeout(timeoutId);
        }
    }

    /**
     * Validate the observed credit-report response before processing any records.
     * Supports the known array and { reports: [...] } envelopes.
     */
    function validateCreditReportsPayload(payload) {
        const reports = Array.isArray(payload) ? payload :
            (Array.isArray(payload?.reports) ? payload.reports : null);
        if (!reports) throw new Error('Credit-report API schema changed: expected reports[].');
        if (!reports.length) throw new Error('Credit-report API returned no report records.');

        const reportRecords = reports.filter(report =>
            report && typeof report === 'object' && !Array.isArray(report));
        if (!reportRecords.length) {
            throw new Error('Credit-report API schema changed: report records must be objects.');
        }
        const newest = reportRecords.reduce((selected, candidate) => {
            const selectedTime = Date.parse(selected.importedAt || '');
            const candidateTime = Date.parse(candidate.importedAt || '');
            return Number.isFinite(candidateTime) &&
                (!Number.isFinite(selectedTime) || candidateTime > selectedTime)
                ? candidate
                : selected;
        }, reportRecords[0]);
        const rows = newest.analysis?.reportData?.accounts ??
            newest.reportData?.accounts ?? null;
        if (!Array.isArray(rows) || rows.some(account =>
            !account || typeof account !== 'object' || Array.isArray(account))) {
            throw new Error('Credit-report API schema changed: expected accounts[] containing account objects in the newest report.');
        }
        const nativeInquiries = Array.isArray(newest.inquiries) ? newest.inquiries : [];
        const nestedReportDataInquiries = Array.isArray(newest.analysis?.reportData?.inquiries)
            ? newest.analysis.reportData.inquiries : [];
        const rootReportDataInquiries = Array.isArray(newest.reportData?.inquiries)
            ? newest.reportData.inquiries : [];
        const inquiryDisputes = Array.isArray(newest.disputeItems)
            ? newest.disputeItems.filter(item =>
                item && String(item.itemType || '').toUpperCase() === 'INQUIRY')
            : [];

        // Native inquiry rows contain the bureau/date details. IdentityIQ also
        // creates separate disputeItems for those same inquiries, with their
        // own IDs and dispute status/reason. Merge those records instead of
        // displaying each inquiry twice.
        const inquiries = [];
        const inquiryIds = new Set();
        const nativeKeys = new Set();
        const getInquiryParts = item => ({
            creditor: String(item?.creditorName || item?.accountName || '').trim().toLowerCase(),
            bureau: String(item?.bureau || '').trim().toUpperCase(),
            date: String(item?.inquiryDate || item?.date || item?.dateReported || item?.createdAt || '').trim()
        });
        const getNativeKey = item => {
            const {creditor, bureau, date} = getInquiryParts(item);
            return creditor && bureau && date ? [creditor, bureau, date].join('|') : '';
        };
        for (const item of [...nativeInquiries, ...nestedReportDataInquiries, ...rootReportDataInquiries]) {
            if (!item || typeof item !== 'object') continue;
            const key = item.id ? 'id:' + String(item.id) : '';
            const tuple = getNativeKey(item);
            if ((key && inquiryIds.has(key)) || (tuple && nativeKeys.has(tuple))) continue;
            inquiries.push({...item});
            if (key) inquiryIds.add(key);
            if (tuple) nativeKeys.add(tuple);
        }

        const matchedDisputes = new Set();
        for (const dispute of inquiryDisputes) {
            const disputeId = dispute.id ? String(dispute.id) : '';
            if (disputeId && inquiryIds.has('id:' + disputeId)) continue;

            const {creditor, bureau, date} = getInquiryParts(dispute);
            let matchIndex = -1;
            if (creditor && bureau) {
                matchIndex = inquiries.findIndex((native, index) => {
                    if (matchedDisputes.has(index)) return false;
                    const parts = getInquiryParts(native);
                    return parts.creditor === creditor && parts.bureau === bureau &&
                        (!date || !parts.date || parts.date === date);
                });
            }

            if (matchIndex >= 0) {
                const native = inquiries[matchIndex];
                const merged = {...native, ...dispute};
                // Keep the native report's creditor/date fields when the
                // dispute record omits them; retain the dispute metadata.
                merged.creditorName = native.creditorName || dispute.creditorName || dispute.accountName;
                merged.accountName = dispute.accountName || native.accountName || native.creditorName;
                merged.inquiryDate = native.inquiryDate || dispute.inquiryDate;
                merged.date = native.date || dispute.date || native.inquiryDate;
                inquiries[matchIndex] = merged;
                matchedDisputes.add(matchIndex);
            } else {
                inquiries.push({...dispute});
            }
            if (disputeId) inquiryIds.add('id:' + disputeId);
        }
        return {reports, newest, rows, inquiries};
    }

    // =========================================================================
    // MODULE 02 — MFSN-ONLY CREDIT REPORT CAPTURE
    // =========================================================================
    const normalizeDate = value => {
        if (!value) return '';
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-US', {
            year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC'
        });
    };

    function mfsnMoney(value) {
        if (!value || typeof value.amount !== 'number') return '';
        return value.amount.toLocaleString('en-US', {style: 'currency', currency: value.currency || 'USD'});
    }

    function mfsnDate(value) {
        if (!value) return '';
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleDateString('en-US', {
            month: '2-digit', day: '2-digit', year: 'numeric', timeZone: 'UTC'
        });
    }

    function mfsnHistory(history) {
        const result = [];
        const months = 'january february march april may june july august september october november december'.split(' ');
        for (const year of Array.isArray(history) ? history : []) {
            months.forEach((month, index) => {
                const entry = year?.[month];
                if (!entry) return;
                const status = String(entry.value || entry.monthType || '');
                if (/NEGATIVE|COLLECTION|CHARGE|LATE|DELINQUENT/i.test(status) ||
                    /NEGATIVE|COLLECTION|CHARGE/i.test(String(entry.monthType || ''))) {
                    result.push({date: String(year.year || '') + '-' + String(index + 1).padStart(2, '0'), status});
                }
            });
        }
        return result.sort((a, b) => b.date.localeCompare(a.date));
    }

    function mfsnBureauRecord(raw, code, group) {
        const get = key => raw?.[key]?.[code] ?? null;
        if (!get('accountName') && !get('accountNumber')) return null;
        const status = String(get('accountStatus') || '');
        const pastDue = Number(get('pastDueAmount')?.amount || 0);
        const flag = String(get('isNegative') || '').toLowerCase();
        const history = mfsnHistory(get('paymentHistory'));
        const negative = flag === 'negative' || history.length > 0 ||
            (!!status && status !== 'PAYS_AS_AGREED') || pastDue > 0;
        return {
            accountName: get('accountName'), accountNumber: get('accountNumber'),
            accountType: get('accountType'), accountCondition: status, status,
            isNegative: negative, balance: mfsnMoney(get('balanceAmount')),
            pastDue: mfsnMoney(get('pastDueAmount')), creditLimit: mfsnMoney(get('creditLimitAmount')),
            highBalance: mfsnMoney(get('highCreditAmount')), monthlyPayment: mfsnMoney(get('monthlyPayment')),
            dateOpened: mfsnDate(get('dateOpened')), dateReported: mfsnDate(get('reportedDate')),
            dateClosed: mfsnDate(get('dateClosed')),
            comments: (get('comments') || []).map(comment => comment?.description).filter(Boolean), history
        };
    }

    function parseMfsnReport(payload) {
        const data = payload?.data || payload;
        const groups = data?.finalAccountDetails;
        if (!groups || typeof groups !== 'object') return null;
        const all = [];
        const seen = new Set();
        for (const group of ['negative', 'positive']) {
            for (const state of ['open', 'closed', 'mixed']) {
                for (const raw of groups[group]?.[state] || []) {
                    const bureaus = {};
                    for (const [code, name] of [['EFX', 'EQUIFAX'], ['EXP', 'EXPERIAN'], ['TU', 'TRANSUNION']]) {
                        const record = mfsnBureauRecord(raw, code, group);
                        if (record) bureaus[name] = record;
                    }
                    const records = Object.values(bureaus);
                    if (!records.length) continue;
                    const name = records.find(record => record.accountName)?.accountName || 'Unnamed account';
                    const number = records.find(record => record.accountNumber)?.accountNumber || '';
                    const key = [String(name).toLowerCase(), String(number).toLowerCase()].join('|');
                    if (seen.has(key)) continue;
                    seen.add(key);
                    all.push({
                        name, accountNumber: number, itemType: group === 'negative' ? 'NEGATIVE' : 'POSITIVE',
                        isOpen: state === 'open', state,
                        negative: group === 'negative' || records.some(record => record.isNegative),
                        __mfsnGroupNegative: group === 'negative', bureaus
                    });
                }
            }
        }
        return {data, accounts: all};
    }

    function handleMfsnPayload(payload) {
        if (!IS_MFSN_HOST) return;
        const parsed = parseMfsnReport(payload);
        if (!parsed) return;
        latestMfsnData = parsed.data;
        latestAllAccounts = parsed.accounts;
        const negatives = parsed.accounts.filter(account => account.negative);
        latestInquiries = Array.isArray(parsed.data.allInquiries) ? parsed.data.allInquiries.map(item => ({
            ...item,
            bureau: item?.provider === 'EFX' ? 'EQUIFAX' : item?.provider === 'EXP' ? 'EXPERIAN' :
                item?.provider === 'TU' ? 'TRANSUNION' : (item?.provider || item?.bureau || ''),
            accountName: item?.accountName || item?.creditorName || item?.contactInformation?.contactName || 'Unknown creditor',
            inquiryDate: item?.inquiryDate || item?.reportedDate || item?.date || '',
            inquiryType: item?.inquiryType || item?.type || ''
        })) : [];
        latestComparison = {items: [], warning: 'Historical comparison is not loaded from this response. Select a report date to retrieve another snapshot.', metadata: null};
        window.__DP_MAX_ALL_ACCOUNTS__ = latestAllAccounts;
        window.__DP_MAX_NEGATIVE_ACCOUNTS__ = negatives;
        window.__DP_MAX_INQUIRIES__ = latestInquiries;
        updateInquiryCount();
        updateNegativeCounts(negatives);
        if (countLabel) {
            const reportDate = parsed.data.ReportDate ? new Date(Number(parsed.data.ReportDate)).toLocaleDateString('en-US') : 'unavailable';
            countLabel.textContent = 'Source: MyFreeScoreNow · Report date: ' + reportDate +
                ' · ' + latestAllAccounts.length + ' accounts · ' + negatives.length + ' negative accounts';
        }
        updateStatus();
        if (panel?.classList.contains('dp-open')) render();
    }

    function inspectMfsnResponse(body) {
        try { handleMfsnPayload(typeof body === 'string' ? JSON.parse(body) : body); } catch (_) {}
    }

    // The panel is available on both sites, but only MyFreeScoreNow traffic is observed.
    if (IS_MFSN_HOST) {
        const originalFetch = window.fetch;
        if (typeof originalFetch === 'function') {
            window.fetch = function (...args) {
                return originalFetch.apply(this, args).then(response => {
                    try {
                        if (response.ok) response.clone().text().then(inspectMfsnResponse).catch(() => {});
                    } catch (_) {}
                    return response;
                });
            };
        }
        const originalXhrSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.send = function (...args) {
            this.addEventListener('load', function () {
                try {
                    if (this.status < 200 || this.status >= 300) return;
                    const payload = this.responseType === 'json' ? this.response :
                        (this.responseType === '' || this.responseType === 'text' ? this.responseText : null);
                    if (payload) inspectMfsnResponse(payload);
                } catch (_) {}
            });
            return originalXhrSend.apply(this, args);
        };
    }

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
            if (!IS_MFSN_HOST) countLabel.textContent = 'Panel available here; automatic data capture is disabled on DisputePro. Open MyFreeScoreNow to load accounts and inquiries.';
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
            #dpmax-tabs{display:flex;gap:7px;padding:9px 12px 0}
            .dpmax-tab{padding:7px 12px;color:#aeb9c9;background:#202633;border:1px solid #394354;border-radius:7px 7px 0 0;cursor:pointer;font-size:11px;font-weight:650}
            .dpmax-tab.dp-active{color:#fff;background:#303b4d;border-color:#52627a}
            #dpmax-search{min-width:0;padding:9px 10px;color:#e8edf5;background:#10141c;border:1px solid #394354;border-radius:7px;outline:none}
            #dpmax-search{flex:1;min-width:180px}#dpmax-copy-table{padding:8px 11px;color:#fff;background:#315fba;border:0;border-radius:7px;cursor:pointer;font-size:11px;font-weight:600;white-space:nowrap}#dpmax-copy-table:disabled{opacity:.45;cursor:not-allowed}
            #dpmax-summary{padding:8px 13px;color:#9eabbc;font-size:11px;line-height:1.6}#dpmax-counts{display:flex;gap:9px;padding:10px 13px 2px} .dpmax-count-card{flex:1;min-width:0;padding:10px 12px;background:#202633;border:1px solid #343e4e;border-radius:8px}.dpmax-count-value{display:block;color:#f5f7fb;font-size:22px;font-weight:750;line-height:1.2;font-variant-numeric:tabular-nums}.dpmax-count-label{display:block;margin-top:4px;color:#9eabbc;font-size:10px;text-transform:uppercase;letter-spacing:.05em}
            #dpmax-list{overflow-y:auto;padding:0 10px 10px}
            .dpmax-simple-card{margin:0 0 9px;padding:12px;background:#202633;border:1px solid #343e4e;border-radius:9px}
            .dpmax-simple-name{margin:0 0 7px;color:#f5f7fb;font-size:13px;font-weight:700}
            .dpmax-simple-lines{color:#dce5f2;font:12px/1.65 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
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
            const opening = !panel.classList.contains('dp-open');
            panel.classList.toggle('dp-open', opening);
            if (opening) loadNegativeItems();
        });

        panel = document.createElement('section');
        panel.id = 'dpmax-panel';
        panel.innerHTML = `
            <div id="dpmax-head"><strong>DisputePro MAX · Credit Report Items <span style="color:#91a4bd;font-size:11px;font-weight:500">v1.9.1</span></strong><button id="dpmax-close" type="button" aria-label="Close">×</button></div>
            <div id="dpmax-tools">
                <input id="dpmax-search" type="search" placeholder="Search account or number…">
                <button id="dpmax-copy-table" type="button">Copy Negative Items</button>
            </div>
            <div id="dpmax-tabs" role="tablist" aria-label="Data categories">
                <button class="dpmax-tab" id="dpmax-tab-all" type="button" role="tab" aria-selected="false">All Accounts</button>
                <button class="dpmax-tab dp-active" id="dpmax-tab-negatives" type="button" role="tab" aria-selected="true">Negatives</button>
                <button class="dpmax-tab" id="dpmax-tab-inquiries" type="button" role="tab" aria-selected="false">Inquiries (0)</button>
                <button class="dpmax-tab" id="dpmax-tab-collections" type="button" role="tab" aria-selected="false">Collections</button>
                <button class="dpmax-tab" id="dpmax-tab-info" type="button" role="tab" aria-selected="false">Info</button>
                <button class="dpmax-tab" id="dpmax-tab-changes" type="button" role="tab" aria-selected="false">MFSN Changes</button>
            </div>
            <div id="dpmax-counts" aria-live="polite">
                <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-account-count">—</span><span class="dpmax-count-label">Negative Accounts</span></div>
                <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-item-count">—</span><span class="dpmax-count-label">Negative Items</span></div>
                <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-inquiry-count">—</span><span class="dpmax-count-label">Inquiries</span></div>
            </div>
            <div id="dpmax-summary">Waiting for API responses…</div>
            <div id="dpmax-list" aria-live="polite"><div class="dpmax-empty">Opening the panel loads the latest negative accounts automatically.</div></div>
            <div id="dpmax-foot">Exports every field captured from the API, including nested values. One row per bureau record; data stays in this tab.</div>
        `;
        document.body.append(panel, launcher);
        list = panel.querySelector('#dpmax-list');
        searchInput = panel.querySelector('#dpmax-search');
        panel.querySelector('#dpmax-copy-table').addEventListener('click', () => copyActiveView());
        panel.querySelector('#dpmax-tab-all').addEventListener('click', () => switchView('all'));
        panel.querySelector('#dpmax-tab-negatives').addEventListener('click', () => switchView('negatives'));
        panel.querySelector('#dpmax-tab-inquiries').addEventListener('click', () => switchView('inquiries'));
        panel.querySelector('#dpmax-tab-changes').addEventListener('click', () => switchView('changes'));
        panel.querySelector('#dpmax-tab-collections').addEventListener('click', () => switchView('collections'));
        panel.querySelector('#dpmax-tab-info').addEventListener('click', () => switchView('info'));
        countLabel = panel.querySelector('#dpmax-summary');
        panel.querySelector('#dpmax-close').addEventListener('click', () => panel.classList.remove('dp-open'));
        searchInput.addEventListener('input', render);
        updateStatus();
        render();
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
        const requestUrl = latestCreditReportsUrl;
        const requestGeneration = clientGeneration;
        try {
            const payload = await requestApiJson(requestUrl, 'Credit reports');
            if (requestGeneration !== clientGeneration || !isActiveClientUrl(requestUrl)) return;
            const {reports, newest: selectedReport} = validateCreditReportsPayload(payload);
            // The endpoint can return multiple historical imports containing the same
            // tradelines. Use only the newest report so historical snapshots are not
            // counted or displayed as additional accounts.
            const selectedReportAccounts = selectedReport?.analysis?.reportData?.accounts ||
                selectedReport?.reportData?.accounts || [];
            const accounts = selectedReportAccounts.map(account => ({
                ...account,
                __reportId: selectedReport.id || '',
                __importedAt: selectedReport.importedAt || '',
                __source: selectedReport.source || ''
            }));
            const negativeAccounts = accounts.filter(account => getNegativeBureauEntries(account).length > 0);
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
                note.textContent = 'No bureau records contained negative indicators. The response contains ' + accounts.length + ' accounts.';
                content.appendChild(note);
            }

            // Keep dispute-specific fields available as a separate data source.
            if (latestDisputesUrl) {
                const disputeUrl = latestDisputesUrl;
                try {
                    const disputePayload = await requestApiJson(disputeUrl, 'Dispute metadata');
                    if (requestGeneration !== clientGeneration || !isActiveClientUrl(requestUrl)) return;
                    const disputeItems = Array.isArray(disputePayload.disputeItems) ? disputePayload.disputeItems : [];
                    status.textContent += ' Dispute metadata endpoint also returned ' + disputeItems.length + ' dispute record(s); it remains separate from the credit-report source.';
                } catch (_) {}
            }
        } catch (error) {
            if (requestGeneration !== clientGeneration) return;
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
        if (raw.includes('EQUIFAX') || raw === 'EQU' || raw === 'EFX') return 'EQU';
        if (raw.includes('EXPERIAN') || raw === 'EXP' || raw === 'EX') return 'EXP';
        if (raw.includes('TRANSUNION') || raw === 'TU') return 'TU';
        return '';
    }

    function negativeType(account, bureauRecords) {
        const candidates = [
            ...bureauRecords.flatMap(({data}) => [
                data.itemType, data.negativeType, data.accountCondition,
                data.condition, data.accountCategory,
                data.accountType, data.payStatusText, data.payStatus,
                data.paymentStatus, data.worstPayStatus, data.worstStatus,
                data.remarks, data.comments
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


    // =========================================================================
    // MODULE 03 — CONSERVATIVE DOM FALLBACK
    // =========================================================================
    /**
     * Fallback for cases where the API is unavailable or its schema is unknown.
     * It intentionally reads only semantic HTML tables with:
     * - recognizable account-name and account-number column headings; AND
     * - an explicit negative flag or a recognizable negative status/type.
     *
     * It does not scrape arbitrary text or infer that an account is negative
     * from balance, age, or creditor name. It cannot see rows not rendered in DOM.
     */
    function extractNegativeAccountsFromDom() {
        const output = [];
        const seen = new Set();
        const negativePattern = /collection|charge.?off|charged.?off|late payment|past due|delinquen|bankrupt|foreclos|repossession|public record|judgment|tax lien/i;
        const truthyPattern = /^(?:true|yes|y|1|negative)$/i;

        for (const table of document.querySelectorAll('table')) {
            const headerRow = table.querySelector('thead tr') || table.querySelector('tr');
            if (!headerRow) continue;
            const headers = [...headerRow.querySelectorAll('th,td')].map(cell =>
                String(cell.textContent || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ')
            );
            const findColumn = patterns => headers.findIndex(header =>
                patterns.some(pattern => pattern.test(header))
            );
            const nameIndex = findColumn([/account name/, /creditor name/, /^creditor$/, /^account$/]);
            const numberIndex = findColumn([/account number/, /account no/, /account #/, /^acct number$/]);
            const balanceIndex = findColumn([/^balance$/, /current balance/]);
            const bureauIndex = findColumn([/^bureau$/, /credit bureau/]);
            const typeIndex = findColumn([/negative type/, /account type/, /account condition/, /^status$/, /remarks/]);
            const negativeIndex = findColumn([/^negative$/, /is negative/, /negative flag/]);
            if (nameIndex < 0 || numberIndex < 0 || (typeIndex < 0 && negativeIndex < 0)) continue;

            for (const row of table.querySelectorAll('tbody tr')) {
                const cells = [...row.querySelectorAll('th,td')];
                if (cells.length <= Math.max(nameIndex, numberIndex)) continue;
                const valueAt = index => index >= 0 ? String(cells[index]?.textContent || '').trim() : '';
                const name = valueAt(nameIndex);
                const accountNumber = valueAt(numberIndex);
                const typeText = valueAt(typeIndex);
                const negativeText = valueAt(negativeIndex);
                const explicitNegative = truthyPattern.test(negativeText);
                const matchedType = negativePattern.test(typeText) ? typeText :
                    (negativePattern.test(negativeText) ? negativeText : '');
                if (!name || !accountNumber || (!explicitNegative && !matchedType)) continue;

                const bureau = bureauCode(valueAt(bureauIndex));
                const key = [normalizedIdentity(name), normalizedIdentity(accountNumber), bureau].join('|');
                if (seen.has(key)) continue;
                seen.add(key);

                const record = {
                    name,
                    accountNumber,
                    balance: valueAt(balanceIndex),
                    isNegative: true,
                    __source: 'DOM fallback',
                    __domNegativeType: matchedType || (explicitNegative ? 'Negative Item' : ''),
                    bureaus: {}
                };
                if (bureau) {
                    const fullName = bureau === 'EQU' ? 'EQUIFAX' :
                        bureau === 'EXP' ? 'EXPERIAN' : 'TRANSUNION';
                    record.bureaus[fullName] = {
                        accountName: name,
                        accountNumber,
                        balance: valueAt(balanceIndex),
                        isNegative: true,
                        accountCondition: typeText
                    };
                }
                output.push(record);
            }
        }
        return output;
    }

    /**
     * Classify each bureau independently. An account-level negative flag is
     * deliberately not inherited by bureau records because one tradeline can
     * be positive at one bureau and negative at another.
     */
    function bureauHasNegativeEvidence(bureau) {
        if (!bureau || typeof bureau !== 'object') return false;

        // The API's bureau-level boolean is authoritative in both directions.
        // Do not override an explicit false with ambiguous descriptive fields.
        if (typeof bureau.isNegative === 'boolean') return bureau.isNegative;

        const statusFields = [
            bureau.itemType, bureau.negativeType, bureau.accountCondition,
            bureau.condition, bureau.payStatusText,
            bureau.payStatus, bureau.paymentStatus, bureau.worstPayStatus,
            bureau.worstStatus, bureau.remarks, bureau.comments
        ];
        const negativePattern = /collection|charge.?off|charged.?off|late payment|past due|days late|delinquen|bankrupt|foreclos|repossession|public record|judgment|tax lien/i;
        if (statusFields.some(value => value !== null && value !== undefined &&
            negativePattern.test(String(value)))) return true;

        // Positive late-count fields are bureau-specific evidence.
        const lateFields = ['late30', 'late60', 'late90', 'daysLate', 'pastDue', 'pastDueAmount'];
        if (lateFields.some(key => {
            const value = bureau[key];
            if (typeof value === 'number') return value > 0;
            if (typeof value === 'string' && value.trim() !== '') {
                const numeric = Number(value.replace(/[$,]/g, ''));
                return Number.isFinite(numeric) && numeric > 0;
            }
            return false;
        })) return true;

        // Payment-history evidence is also evaluated only within this bureau.
        const history = Array.isArray(bureau.history) ? bureau.history : [];
        return history.some(entry => {
            const status = String(entry?.status ?? '').trim();
            return status !== '' && negativePattern.test(status);
        });
    }

    function getNegativeBureauEntries(account) {
        const bureauNames = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
        const bureaus = account?.bureaus || {};
        const detected = bureauNames
            .filter(name => bureauHasNegativeEvidence(bureaus[name]))
            .map(name => ({code: bureauCode(name), data: bureaus[name]}))
            .filter(entry => entry.code);
        // MFSN's negative/open/closed/mixed grouping is account-level. If it
        // marks an account negative but supplies no bureau-level negative flag,
        // retain its available bureau records rather than dropping the account.
        if (!detected.length && account?.__mfsnGroupNegative) {
            return bureauNames.filter(name => bureaus[name])
                .map(name => ({code: bureauCode(name), data: bureaus[name]}))
                .filter(entry => entry.code);
        }
        return detected;
    }

    function getNegativeAccounts(payload) {
        const {reports, newest, rows, inquiries} = validateCreditReportsPayload(payload);
        const accounts = rows.filter(account => getNegativeBureauEntries(account).length > 0);
        return {reports, newest, rows, accounts, inquiries, source: 'API'};
    }

    // =========================================================================
    // MODULE 04 — NEGATIVE-ACCOUNT CLASSIFICATION AND PRESENTATION
    // =========================================================================
    function formatNegativeAccount(account) {
        const selected = getNegativeBureauEntries(account);

        const bureauNumbers = selected.map(entry => ({
            code: entry.code,
            number: String(entry.data.accountNumber || account.accountNumber || '').trim()
        })).filter(entry => entry.number);
        const uniqueNumbers = new Set(bureauNumbers.map(entry => entry.number));
        const numberLines = uniqueNumbers.size > 1
            ? bureauNumbers.map(entry => entry.number + ' (' + entry.code + ')')
            : [...uniqueNumbers];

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
        const name = account.name || selected.find(entry => entry.data.accountName)?.data.accountName || 'Unnamed creditor';

        return {
            name,
            text: [name, ...numberLines, balance, bureauLabel + ' - ' + type].join('\n'),
            details: [...numberLines, balance, bureauLabel + ' - ' + type].join('\n')
        };
    }


    // =========================================================================
    // MODULE 03 — MFSN HISTORICAL REPORT COMPARISON
    // =========================================================================
    // Provider-scoped comparison using DisputePro's existing saved reports.
    // No browser database, Apps Script tracker, or separate persistence.
    function isMfsnReport(report) {
        const source = String(report?.source || '').toLowerCase().replace(/[^a-z]/g, '');
        return source === 'myfreescorenow' || source === 'mfsn';
    }

    function reportAccounts(report) {
        const accounts = report?.analysis?.reportData?.accounts ?? report?.reportData?.accounts ?? null;
        return Array.isArray(accounts) &&
            accounts.every(account => account && typeof account === 'object' && !Array.isArray(account))
            ? accounts : null;
    }

    function selectMfsnReportPair(payload) {
        const reports = Array.isArray(payload) ? payload :
            (Array.isArray(payload?.reports) ? payload.reports : []);
        const mfsnReports = reports.filter(report => isMfsnReport(report) && reportAccounts(report));
        if (mfsnReports.length < 2) {
            return {error: 'MFSN comparison needs two saved MyFreeScoreNow reports with analysis.reportData.accounts[]. Found ' +
                mfsnReports.length + '.'};
        }

        const byId = new Map(mfsnReports.filter(report => report.id).map(report => [String(report.id), report]));
        const progressReports = Array.isArray(payload?.progressReports) ? payload.progressReports : [];
        const linkedPair = progressReports
            .filter(progress => progress?.currentReportId && progress?.previousReportId)
            .sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0))
            .map(progress => ({
                current: byId.get(String(progress.currentReportId)),
                previous: byId.get(String(progress.previousReportId))
            }))
            .find(pair => pair.current && pair.previous);
        if (linkedPair) return {...linkedPair, pairSource: 'DisputePro progress report'};

        const sorted = [...mfsnReports].sort((a, b) =>
            (Date.parse(b.importedAt || '') || 0) - (Date.parse(a.importedAt || '') || 0));
        return {current: sorted[0], previous: sorted[1], pairSource: 'Most recent two MFSN imports'};
    }

    function normalizedAccountText(value) {
        return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    }

    function mfsnBureauRecords(report) {
        const output = [];
        const accounts = reportAccounts(report) || [];
        for (const account of accounts) {
            const bureaus = account?.bureaus && typeof account.bureaus === 'object' ? account.bureaus : {};
            for (const bureauName of ['EQUIFAX', 'EXPERIAN', 'TRANSUNION']) {
                const data = bureaus[bureauName];
                if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
                const name = String(data.accountName || account.name || '').trim();
                const number = String(data.accountNumber || account.accountNumber || '').trim();
                const dateOpened = String(data.dateOpened || account.dateOpened || '').trim();
                const accountType = String(data.accountType || account.accountType || account.accountCategory || '').trim();
                const normalizedNumber = normalizedAccountText(number);
                const maskedNumber = /[x*]/i.test(number);
                let identityKey = '';
                let identityQuality = 'insufficient';
                if (normalizedNumber && !maskedNumber && normalizedNumber.replace(/[^0-9]/g, '').length >= 7) {
                    identityKey = ['FULL', bureauName, normalizedNumber].join('|');
                    identityQuality = 'strong';
                } else if (normalizedNumber && name && dateOpened && accountType) {
                    identityKey = ['MASKED', bureauName, normalizedAccountText(name), normalizedNumber,
                        normalizedAccountText(dateOpened), normalizedAccountText(accountType)].join('|');
                    identityQuality = 'composite';
                } else if (!normalizedNumber && name && dateOpened && accountType) {
                    identityKey = ['NO_NUMBER', bureauName, normalizedAccountText(name),
                        normalizedAccountText(dateOpened), normalizedAccountText(accountType)].join('|');
                    identityQuality = 'composite';
                }
                output.push({
                    bureau: bureauName, name: name || 'Unnamed creditor', accountNumber: number,
                    dateOpened, accountType, identityKey, identityQuality,
                    isNegative: bureauHasNegativeEvidence(data),
                    negativeState: typeof data.isNegative === 'boolean'
                        ? data.isNegative
                        : (bureauHasNegativeEvidence(data) ? true : null),
                    data, account
                });
            }
        }
        return output;
    }

    function buildUniqueRecordMap(records) {
        const grouped = new Map();
        for (const record of records) {
            if (!record.identityKey) continue;
            if (!grouped.has(record.identityKey)) grouped.set(record.identityKey, []);
            grouped.get(record.identityKey).push(record);
        }
        const unique = new Map();
        const ambiguous = new Set();
        for (const [key, entries] of grouped) {
            if (entries.length === 1) unique.set(key, entries[0]);
            else ambiguous.add(key);
        }
        return {unique, ambiguous};
    }

    const MFSN_COMPARE_FIELDS = [
        ['Balance', 'balance'], ['Past due', 'pastDue'],
        ['30-day late count', 'late30'], ['60-day late count', 'late60'],
        ['90-day late count', 'late90'], ['Credit limit', 'creditLimit'],
        ['High balance', 'highBalance'], ['Monthly payment', 'monthlyPayment'],
        ['Payment status', 'paymentStatus'], ['Pay status text', 'payStatusText'],
        ['Worst payment status', 'worstPayStatus'], ['Account condition', 'accountCondition'],
        ['Open/closed', 'openClosed'], ['Date opened', 'dateOpened'],
        ['Date closed', 'dateClosed'], ['First delinquency', 'dateOfFirstDelinquency'],
        ['Negative flag', 'isNegative'], ['Payment history', 'history']
    ];

    function comparableValue(value) {
        if (value === undefined || value === null || value === '') return '';
        if (typeof value === 'object') return JSON.stringify(value);
        return String(value).trim();
    }

    function compareMfsnReports(payload) {
        const pair = selectMfsnReportPair(payload);
        if (pair.error) return {items: [], warning: pair.error, metadata: null};
        const currentRecords = mfsnBureauRecords(pair.current);
        const previousRecords = mfsnBureauRecords(pair.previous);
        const currentMap = buildUniqueRecordMap(currentRecords);
        const previousMap = buildUniqueRecordMap(previousRecords);
        const items = [];
        const matchedPrevious = new Set();
        const currentCoverage = new Set(currentRecords.map(record => record.bureau));
        const previousCoverage = new Set(previousRecords.map(record => record.bureau));

        for (const current of currentRecords) {
            if (!current.identityKey) {
                items.push({...current, changeType: 'Identity needs review', changes: [],
                    detail: 'Not compared: a reliable account number or unique name + opening date + account type key is unavailable.'});
                continue;
            }
            if (currentMap.ambiguous.has(current.identityKey) || previousMap.ambiguous.has(current.identityKey)) {
                items.push({...current, changeType: 'Identity is ambiguous', changes: [],
                    detail: 'Not compared: this identity key appears more than once in a bureau snapshot.'});
                continue;
            }
            const previous = previousMap.unique.get(current.identityKey);
            if (!previous) {
                if (!previousCoverage.has(current.bureau)) {
                    items.push({...current, changeType: 'Bureau not covered in previous snapshot',
                        changes: [], detail: 'Cannot classify this as new because the previous snapshot contains no records for this bureau.'});
                } else {
                    items.push({...current, changeType: 'New in current snapshot', changes: [],
                        detail: 'No matching identity was found in the previous MFSN snapshot. This does not mean the account was newly opened.'});
                }
                continue;
            }
            matchedPrevious.add(previous);
            const changes = [];
            for (const [label, field] of MFSN_COMPARE_FIELDS) {
                const before = comparableValue(previous.data[field]);
                const after = comparableValue(current.data[field]);
                if (before !== after) changes.push({label, before, after});
            }
            if (previous.negativeState === false && current.negativeState === true) {
                items.push({...current, changeType: 'Newly negative', changes});
            } else if (previous.negativeState === true && current.negativeState === false) {
                items.push({...current, changeType: 'Resolved negative', changes});
            } else if (changes.length) {
                items.push({...current, changeType: 'Updated', changes});
            }
        }

        for (const previous of previousRecords) {
            if (!previous.identityKey || matchedPrevious.has(previous)) continue;
            if (previousMap.ambiguous.has(previous.identityKey) || currentMap.ambiguous.has(previous.identityKey)) {
                items.push({...previous, changeType: 'Identity is ambiguous', changes: [],
                    detail: 'Previous record could not be matched uniquely in the current snapshot.'});
                continue;
            }
            if (!currentMap.unique.has(previous.identityKey) && currentCoverage.has(previous.bureau)) {
                items.push({...previous, changeType: 'Missing from current snapshot', changes: [],
                    detail: 'Not confirmed removed. The response does not expose a reliable per-bureau completeness flag.'});
            }
        }

        const missingCoverage = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'].filter(bureau =>
            !currentCoverage.has(bureau) || !previousCoverage.has(bureau));
        const warning = missingCoverage.length
            ? 'Comparison warning: bureau records are missing from one or both snapshots for ' +
                missingCoverage.join(', ') + '. Missing records cannot be treated as removals.'
            : 'Bureau-specific comparison. “Missing from current snapshot” is not a confirmed deletion; no per-bureau completeness flag was supplied.';
        const order = ['Newly negative', 'Resolved negative', 'New in current snapshot', 'Updated',
            'Bureau not covered in previous snapshot', 'Missing from current snapshot',
            'Identity is ambiguous', 'Identity needs review'];
        items.sort((a, b) => order.indexOf(a.changeType) - order.indexOf(b.changeType) ||
            a.bureau.localeCompare(b.bureau) || a.name.localeCompare(b.name));
        return {
            items, warning,
            metadata: {
                source: 'MyFreeScoreNow',
                currentId: pair.current.id || '', previousId: pair.previous.id || '',
                currentDate: pair.current.importedAt || '', previousDate: pair.previous.importedAt || '',
                pairSource: pair.pairSource,
                currentAccounts: (reportAccounts(pair.current) || []).length,
                previousAccounts: (reportAccounts(pair.previous) || []).length,
                currentBureauRecords: currentRecords.length, previousBureauRecords: previousRecords.length,
                currentCoverage: [...currentCoverage], previousCoverage: [...previousCoverage]
            }
        };
    }

    function renderMfsnComparison() {
        list.replaceChildren();
        const result = latestComparison;
        if (!result?.metadata) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = result?.warning || 'No MFSN comparison is available.';
            list.appendChild(empty);
            return;
        }
        const meta = result.metadata;
        const summary = document.createElement('div');
        summary.className = 'dpmax-simple-card';
        summary.textContent = 'MyFreeScoreNow · Current: ' + normalizeDate(meta.currentDate) +
            ' · Previous: ' + normalizeDate(meta.previousDate) +
            ' · Accounts: ' + meta.previousAccounts + ' → ' + meta.currentAccounts +
            ' · Bureau records: ' + meta.previousBureauRecords + ' → ' + meta.currentBureauRecords +
            ' · Pair: ' + meta.pairSource;
        list.appendChild(summary);
        const warning = document.createElement('div');
        warning.className = 'dpmax-empty';
        warning.style.cssText = 'padding:8px 12px;text-align:left;color:#e4c98a';
        warning.textContent = result.warning;
        list.appendChild(warning);

        const query = (searchInput?.value || '').trim().toLowerCase();
        const visible = result.items.filter(item => [
            item.name, item.accountNumber, item.bureau, item.changeType,
            ...(item.changes || []).flatMap(change => [change.label, change.before, change.after])
        ].join(' ').toLowerCase().includes(query));
        if (!visible.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = result.items.length ? 'No changes match your search.' :
                'No account-level changes were detected between these MFSN snapshots.';
            list.appendChild(empty);
            return;
        }
        for (const item of visible) {
            const card = document.createElement('article');
            card.className = 'dpmax-simple-card';
            const title = document.createElement('div');
            title.className = 'dpmax-simple-name';
            title.textContent = item.changeType + ' · ' + item.name + ' · ' + item.bureau;
            const identity = document.createElement('div');
            identity.className = 'dpmax-simple-lines';
            identity.textContent = (item.accountNumber || 'Account number unavailable') +
                (item.dateOpened ? ' · Opened ' + item.dateOpened : '') +
                (item.accountType ? ' · ' + item.accountType : '') +
                (item.negativeState === true ? ' · Negative' :
                    item.negativeState === false ? ' · Not negative' : ' · Negative status unknown');
            card.append(title, identity);
            if (item.detail) {
                const detail = document.createElement('div');
                detail.className = 'dpmax-meta';
                detail.textContent = item.detail;
                card.appendChild(detail);
            }
            for (const change of item.changes || []) {
                const row = document.createElement('div');
                row.className = 'dpmax-field';
                const label = document.createElement('span');
                label.className = 'dpmax-field-key';
                label.textContent = change.label;
                const values = document.createElement('span');
                values.className = 'dpmax-field-value';
                values.textContent = 'Previous: ' + (change.before || '—') +
                    '  →  Current: ' + (change.after || '—');
                row.append(label, values);
                card.appendChild(row);
            }
            list.appendChild(card);
        }
    }

    function updateInquiryCount() {
        const count = latestInquiries.length;
        const node = panel?.querySelector('#dpmax-inquiry-count');
        if (node) node.textContent = String(count);
        const tab = panel?.querySelector('#dpmax-tab-inquiries');
        if (tab) tab.textContent = 'Inquiries (' + count + ')';
    }

    function switchView(view) {
        activeView = ['all', 'inquiries', 'changes', 'collections', 'info'].includes(view) ? view : 'negatives';
        const allTab = panel.querySelector('#dpmax-tab-all');
        const negativeTab = panel.querySelector('#dpmax-tab-negatives');
        const inquiryTab = panel.querySelector('#dpmax-tab-inquiries');
        const changesTab = panel.querySelector('#dpmax-tab-changes');
        const collectionsTab = panel.querySelector('#dpmax-tab-collections');
        const infoTab = panel.querySelector('#dpmax-tab-info');
        allTab.classList.toggle('dp-active', activeView === 'all');
        negativeTab.classList.toggle('dp-active', activeView === 'negatives');
        inquiryTab.classList.toggle('dp-active', activeView === 'inquiries');
        changesTab.classList.toggle('dp-active', activeView === 'changes');
        collectionsTab.classList.toggle('dp-active', activeView === 'collections');
        infoTab.classList.toggle('dp-active', activeView === 'info');
        allTab.setAttribute('aria-selected', String(activeView === 'all'));
        negativeTab.setAttribute('aria-selected', String(activeView === 'negatives'));
        inquiryTab.setAttribute('aria-selected', String(activeView === 'inquiries'));
        changesTab.setAttribute('aria-selected', String(activeView === 'changes'));
        collectionsTab.setAttribute('aria-selected', String(activeView === 'collections'));
        infoTab.setAttribute('aria-selected', String(activeView === 'info'));
        const copyButton = panel.querySelector('#dpmax-copy-table');
        copyButton.style.display = ['changes', 'collections', 'info'].includes(activeView) ? 'none' : '';
        copyButton.textContent = activeView === 'inquiries' ? 'Copy Inquiries' : activeView === 'all' ? 'Copy All Accounts' : 'Copy Negative Items';
        render();
    }

    function inquiryType(item) {
        const hardFlag = item?.aiRecommendation?.isHardInquiry ?? item?.isHardInquiry ?? item?.isHard;
        if (typeof hardFlag === 'boolean') return hardFlag ? 'Hard Inquiry' : 'Soft Inquiry';
        const raw = String(item?.inquiryType || item?.type || '').toLowerCase();
        if (raw.includes('hard')) return 'Hard Inquiry';
        if (raw.includes('soft')) return 'Soft Inquiry';
        return 'Type unavailable';
    }

    function renderInquiries(inquiries) {
        list.replaceChildren();
        const query = (searchInput?.value || '').trim().toLowerCase();
        const visible = (Array.isArray(inquiries) ? inquiries : []).filter(item => {
            const searchable = [
                item?.accountName, item?.creditorName, item?.bureau,
                item?.inquiryDate, item?.date, item?.dateReported, item?.createdAt
            ].join(' ').toLowerCase();
            return searchable.includes(query);
        });

        if (!visible.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = inquiries.length
                ? 'No inquiries match your search.'
                : 'No inquiry records found in the newest report\'s inquiries or inquiry dispute records.';
            list.appendChild(empty);
            return;
        }

        const bureauOrder = ['EXPERIAN', 'EQUIFAX', 'TRANSUNION'];
        const groups = new Map();
        visible.forEach(item => {
            const bureau = String(item?.bureau || 'BUREAU UNAVAILABLE').trim().toUpperCase();
            if (!groups.has(bureau)) groups.set(bureau, []);
            groups.get(bureau).push(item);
        });

        const orderedBureaus = [
            ...bureauOrder.filter(bureau => groups.has(bureau)),
            ...[...groups.keys()].filter(bureau => !bureauOrder.includes(bureau)).sort()
        ];

        orderedBureaus.forEach(bureau => {
            const section = document.createElement('section');
            section.className = 'dpmax-inquiry-group';

            const heading = document.createElement('div');
            heading.className = 'dpmax-simple-name';
            heading.textContent = bureau + ' (' + groups.get(bureau).length + ')';
            heading.style.cssText = 'margin:12px 2px 7px;padding-bottom:6px;border-bottom:1px solid #394354;color:#aebfd5;';
            section.appendChild(heading);

            groups.get(bureau).forEach(item => {
                const card = document.createElement('article');
                card.className = 'dpmax-simple-card';

                const name = document.createElement('div');
                name.className = 'dpmax-simple-name';
                name.textContent = item.accountName || item.creditorName || 'Unknown creditor';

                const date = item.inquiryDate || item.date || item.dateReported || item.createdAt || '';
                const dateLine = document.createElement('div');
                dateLine.className = 'dpmax-simple-lines';
                dateLine.textContent = date ? 'Date: ' + normalizeDate(date) : 'Date unavailable';

                card.append(name, dateLine);
                section.appendChild(card);
            });

            list.appendChild(section);
        });
    }

    function copyActiveView() {
        if (activeView === 'all') {
            const text = latestAllAccounts.map(account => {
                const rows = [account.name, account.accountNumber || '', account.negative ? 'Negative' : 'Positive'];
                for (const [bureau, record] of Object.entries(account.bureaus || {})) rows.push(bureau + ': ' + (record.status || '—') + ' ' + (record.balance || ''));
                return rows.filter(Boolean).join('\n');
            }).join('\n\n');
            if (text) copyText(text, panel.querySelector('#dpmax-copy-table'));
            return;
        }
        if (activeView === 'inquiries') {
            if (!latestInquiries.length) return;

            const bureauOrder = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
            const grouped = new Map(bureauOrder.map(bureau => [bureau, []]));

            latestInquiries.forEach(item => {
                const rawBureau = String(item?.bureau || '').trim();
                const code = bureauCode(rawBureau);
                const bureau = code === 'EQU' ? 'EQUIFAX' :
                    code === 'EXP' ? 'EXPERIAN' :
                    code === 'TU' ? 'TRANSUNION' : rawBureau.toUpperCase();
                if (!bureau) return;
                if (!grouped.has(bureau)) grouped.set(bureau, []);
                const creditor = String(item?.accountName || item?.creditorName || '').trim();
                const rawDate = item?.inquiryDate || item?.date || item?.dateReported || item?.createdAt || '';
                const date = normalizeDate(rawDate);
                if (creditor) grouped.get(bureau).push(creditor + (date ? ' ' + date : ''));
            });

            const sections = [...grouped.entries()]
                .filter(([, entries]) => entries.length)
                .map(([bureau, entries]) => bureau + ':\n' + entries.join('\n'));
            if (!sections.length) return;

            copyText(sections.join('\n\n'), panel.querySelector('#dpmax-copy-table'));
            return;
        }
        copyNegativeItems();
    }

    function updateNegativeCounts(accounts) {
        const safeAccounts = Array.isArray(accounts) ? accounts : [];
        const accountCount = safeAccounts.length;
        const itemCount = safeAccounts.reduce((total, account) =>
            total + getNegativeBureauEntries(account).length, 0);
        const accountNode = panel?.querySelector('#dpmax-account-count');
        const itemNode = panel?.querySelector('#dpmax-item-count');
        if (accountNode) accountNode.textContent = String(accountCount);
        if (itemNode) itemNode.textContent = String(itemCount);
    }

    /** Render normalized records only; presentation code does not parse source data. */
    function renderNegativeAccounts(accounts) {
        list.replaceChildren();
        if (!accounts.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = 'No negative accounts were found in the latest credit report.';
            list.appendChild(empty);
            return;
        }

        accounts.forEach(account => {
            const formatted = formatNegativeAccount(account);
            const card = document.createElement('article');
            card.className = 'dpmax-simple-card';

            const name = document.createElement('div');
            name.className = 'dpmax-simple-name';
            name.textContent = formatted.name;

            const details = document.createElement('div');
            details.className = 'dpmax-simple-lines';
            details.textContent = formatted.details;

            card.append(name, details);
            list.appendChild(card);
        });
    }

    /**
     * Main extraction coordinator.
     * API is authoritative when valid. DOM fallback is used only when API
     * discovery/request/validation fails; the two sources are never merged.
     */
    function loadNegativeItems() {
        if (!list) return;
        if (!IS_MFSN_HOST) {
            list.replaceChildren();
            const message = document.createElement('div');
            message.className = 'dpmax-empty';
            message.textContent = 'Automatic capture is disabled on DisputePro. Open MyFreeScoreNow to load credit accounts and inquiries.';
            list.appendChild(message);
            return;
        }
        if (!latestMfsnData) {
            list.replaceChildren();
            const message = document.createElement('div');
            message.className = 'dpmax-empty';
            message.textContent = 'No MyFreeScoreNow report captured yet. Open or refresh the credit report, then reopen this panel.';
            list.appendChild(message);
            return;
        }
        render();
    }

    // Copy is deliberately downstream of loading: export the exact normalized list shown.
    async function copyNegativeItems() {
        const button = panel.querySelector('#dpmax-copy-table');
        const accounts = window.__DP_MAX_NEGATIVE_ACCOUNTS__ || [];
        if (!accounts.length) {
            button.textContent = 'No items loaded';
            setTimeout(() => { button.textContent = 'Copy Negative Items'; }, 1200);
            return;
        }

        button.disabled = true;
        button.textContent = 'Copying…';
        try {
            const simplifiedText = accounts.map(account => formatNegativeAccount(account).text).join('\n\n');
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(simplifiedText);
            } else {
                legacyCopy(simplifiedText, () => {});
            }
            button.textContent = 'Copied';
            button.classList.add('dp-copied');
        } catch (error) {
            button.textContent = 'Copy failed';
        } finally {
            setTimeout(() => {
                button.textContent = 'Copy Negative Items';
                button.classList.remove('dp-copied');
                button.disabled = false;
            }, 1200);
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
        const cell = value => exportValue(value).replace(/[\t\r\n]+/g, ' ').trim();
        const rows = records.map(entry => [entry.groupKey, ...fieldNames.map(field => entry.record[field])]);
        const tsv = [columns, ...rows].map(row => row.map(cell).join('\t')).join('\n');
        const button = panel.querySelector('#dpmax-copy-table');
        copyText(tsv, button);
    }

    function renderAllMfsnAccounts(accounts) {
        list.replaceChildren();
        const query = (searchInput?.value || '').trim().toLowerCase();
        const visible = (Array.isArray(accounts) ? accounts : []).filter(account =>
            [account.name, account.accountNumber, account.state, account.itemType].join(' ').toLowerCase().includes(query));
        if (!visible.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = accounts.length ? 'No accounts match your search.' : 'No accounts were found in finalAccountDetails.';
            list.appendChild(empty);
            return;
        }
        visible.forEach(account => {
            const card = document.createElement('article');
            card.className = 'dpmax-simple-card';
            const title = document.createElement('div');
            title.className = 'dpmax-simple-name';
            title.textContent = account.name || 'Unnamed account';
            const details = document.createElement('div');
            details.className = 'dpmax-simple-lines';
            const lines = [];
            if (account.accountNumber) lines.push('Account: ' + account.accountNumber);
            lines.push((account.negative ? 'Negative' : 'Positive') + ' · ' + (account.state || 'status unavailable'));
            for (const [bureau, record] of Object.entries(account.bureaus || {})) {
                lines.push(bureau + ': ' + (record.status || 'Status unavailable') +
                    (record.balance ? ' · Balance ' + record.balance : '') +
                    (record.pastDue ? ' · Past due ' + record.pastDue : '') +
                    (record.creditLimit ? ' · Limit ' + record.creditLimit : '') +
                    (record.highBalance ? ' · High credit ' + record.highBalance : '') +
                    (record.monthlyPayment ? ' · Monthly ' + record.monthlyPayment : '') +
                    (record.dateOpened ? ' · Opened ' + record.dateOpened : '') +
                    (record.dateClosed ? ' · Closed ' + record.dateClosed : '') +
                    (record.dateReported ? ' · Reported ' + record.dateReported : ''));
                if (record.history?.length) lines.push('  Late history: ' + record.history.map(item => item.date + ' ' + item.status).join(', '));
                if (record.comments?.length) lines.push('  Remarks: ' + record.comments.join('; '));
            }
            details.textContent = lines.join('\n');
            card.append(title, details);
            list.appendChild(card);
        });
    }

    function appendMfsnSimpleCard(titleText, lines) {
        const card = document.createElement('article');
        card.className = 'dpmax-simple-card';
        const title = document.createElement('div');
        title.className = 'dpmax-simple-name';
        title.textContent = titleText;
        const details = document.createElement('div');
        details.className = 'dpmax-simple-lines';
        details.textContent = lines.filter(Boolean).join('\n');
        card.append(title, details);
        list.appendChild(card);
    }

    function renderMfsnCollections() {
        list.replaceChildren();
        const collections = latestMfsnData?.collections || {};
        let count = 0;
        for (const [code, bureau] of [['EFX', 'EQUIFAX'], ['EXP', 'EXPERIAN'], ['TU', 'TRANSUNION']]) {
            for (const item of collections[code] || []) {
                count++;
                appendMfsnSimpleCard((item.agencyClient || 'Collection') + ' · ' + bureau, [
                    'Account: ' + (item.accountNumber || '—'),
                    'Amount: ' + (mfsnMoney(item.amount) || '—'),
                    'Status: ' + (item.status || '—'),
                    'Assigned: ' + (mfsnDate(item.assignedDate) || '—'),
                    'Reported: ' + (mfsnDate(item.reportedDate) || '—')
                ]);
            }
        }
        if (!count) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = 'No collection records were found in this report.';
            list.appendChild(empty);
        }
    }

    function renderMfsnInfo() {
        list.replaceChildren();
        const data = latestMfsnData || {};
        const eachBureau = (value, format = item => item) =>
            ['EFX', 'EXP', 'TU'].map(code => {
                const bureau = code === 'EFX' ? 'EQUIFAX' : code === 'EXP' ? 'EXPERIAN' : 'TRANSUNION';
                return bureau + ': ' + (format(value?.[code]) || '—');
            });
        appendMfsnSimpleCard('Credit scores', eachBureau(data.RiskScore, value => value));
        appendMfsnSimpleCard('Consumer information', [
            ...eachBureau(data.Borrower?.Primary, value => value),
            ...eachBureau(data.dob, value => value),
            ...eachBureau(data.currentAddress, address => address && [address.line1, address.city, address.state, address.zip].filter(Boolean).join(', '))
        ]);
        const usage = [];
        for (const [code, bureau] of [['EFX', 'EQUIFAX'], ['EXP', 'EXPERIAN'], ['TU', 'TRANSUNION']]) {
            let balance = 0, limit = 0;
            for (const group of ['positive', 'negative']) for (const account of latestMfsnData?.finalAccountDetails?.[group]?.open || []) {
                if (account.accountType?.[code] !== 'REVOLVING') continue;
                balance += account.balanceAmount?.[code]?.amount || 0;
                limit += account.creditLimitAmount?.[code]?.amount || 0;
            }
            usage.push(bureau + ': $' + balance.toLocaleString('en-US') + ' of $' + limit.toLocaleString('en-US') +
                (limit ? ' (' + Math.round(balance / limit * 100) + '%)' : ''));
        }
        appendMfsnSimpleCard('Open revolving utilization', usage);
        appendMfsnSimpleCard('Consumer statements', (data.consumerStatements || []).map(item =>
            (item.provider || 'Provider') + ': ' + (item.statement || '')));
        appendMfsnSimpleCard('Public records and report totals', [
            ...eachBureau(data.totalPublicRecords, value => value),
            'Total accounts: ' + (data.TotalAccounts ?? data.allAccountCount ?? '—'),
            'Total collections: ' + (data.totalCollections ?? '—'),
            'Total inquiries: ' + (data.totalInquires ?? latestInquiries.length)
        ]);
    }

    function render() {
        if (!list) return;
        if (!IS_MFSN_HOST) {
            list.replaceChildren();
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = 'This panel is available on DisputePro, but data capture is intentionally limited to MyFreeScoreNow.';
            list.appendChild(empty);
        } else if (activeView === 'all') {
            renderAllMfsnAccounts(latestAllAccounts);
        } else if (activeView === 'collections') {
            renderMfsnCollections();
        } else if (activeView === 'info') {
            renderMfsnInfo();
        } else if (activeView === 'changes') {
            renderMfsnComparison();
        } else if (activeView === 'inquiries') {
            renderInquiries(latestInquiries);
        } else if (Array.isArray(window.__DP_MAX_NEGATIVE_ACCOUNTS__)) {
            renderNegativeAccounts(window.__DP_MAX_NEGATIVE_ACCOUNTS__);
        } else if (!list.children.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = 'Open the panel to load the latest negative accounts.';
            list.appendChild(empty);
        }
        const button = panel.querySelector('#dpmax-copy-table');
        if (button) {
            button.style.display = ['changes', 'collections', 'info'].includes(activeView) ? 'none' : '';
            button.disabled = activeView === 'inquiries'
                ? latestInquiries.length === 0
                : activeView === 'all' ? latestAllAccounts.length === 0
                : !(window.__DP_MAX_NEGATIVE_ACCOUNTS__ || []).length;
        }
    }

    function handlePageNavigation() {
        const route = location.pathname + location.search + location.hash;
        if (route === lastPageRoute) return;
        lastPageRoute = route;
        resetClientScopedState('');
    }

    if (window.history) {
        for (const method of ['pushState', 'replaceState']) {
            const original = window.history[method];
            if (typeof original !== 'function') continue;
            window.history[method] = function (...args) {
                const result = original.apply(this, args);
                handlePageNavigation();
                return result;
            };
        }
    }
    window.addEventListener?.('popstate', handlePageNavigation);
    window.addEventListener?.('hashchange', handlePageNavigation);

    // =========================================================================
    // MODULE 05 — APPLICATION BOOTSTRAP
    // =========================================================================
    function boot() {
        if (document.body) createUI();
        else new MutationObserver((_,observer) => {
            if (document.body) { createUI(); observer.disconnect(); }
        }).observe(document.documentElement,{childList:true,subtree:true});
    }
    boot();
})();
