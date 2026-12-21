// ==UserScript==
// @name         DisputePro MAX — Negatives Panel
// @namespace    doreso999-crypto
// @version      1.9.84
// @description  API-first credit-report extraction with response validation and conservative DOM fallback.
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
    let activeView = 'negatives';
    let latestInquiries = [];
    let latestComparison = {items: [], warning: 'Load a report to compare MFSN snapshots.', metadata: null};
    let latestInquiryComparison = {available:false, items:[], warning:'Load a credit report to compare inquiry history.', metadata:null};
    let inquiryExcludeFromDate = '';
    let inquiryStatusFilter = 'all';
    let selectedNewHardInquirySince = '';
    let latestNegativeAccounts = [];
    let apiAccountsCache = [];
    let openAccountMatchIndex = [];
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
        maxStoredDisputeItems: 500,
        maxResponseBytes: 25 * 1024 * 1024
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
            return null;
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
            const clientId = decodeURIComponent(parts[3]);
            if (!clientId || clientId === '.' || clientId === '..' || /[\\/\\\\]/.test(clientId)) return '';
            return clientId;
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
        latestComparison = {items: [], warning: 'Client changed. Load the new client report to compare MFSN snapshots.', metadata: null};
        latestInquiryComparison = {available:false, items:[], warning:'Client changed. Load the new client report to compare inquiry history.', metadata:null};
        latestNegativeAccounts = [];
        apiAccountsCache = [];
        openAccountMatchIndex = [];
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
        if (!isActiveClientUrl(rawUrl)) {
            throw new Error(purpose + ': request does not belong to the currently selected client.');
        }
        const requestUrl = new URL(rawUrl, location.href);
        if (requestUrl.origin !== location.origin || requestUrl.username || requestUrl.password) {
            throw new Error(purpose + ': request URL failed same-origin validation.');
        }
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), API_CONFIG.requestTimeoutMs);
        try {
            const response = await fetch(requestUrl.href, {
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
            const declaredLength = Number(response.headers.get('content-length') || 0);
            if (declaredLength > API_CONFIG.maxResponseBytes) {
                throw new Error(purpose + ': response exceeded the 25 MB safety limit.');
            }
            let body = '';
            if (response.body?.getReader) {
                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let receivedBytes = 0;
                try {
                    while (true) {
                        const {done, value} = await reader.read();
                        if (done) break;
                        receivedBytes += value.byteLength;
                        if (receivedBytes > API_CONFIG.maxResponseBytes) {
                            await reader.cancel();
                            throw new Error(purpose + ': response exceeded the 25 MB safety limit.');
                        }
                        body += decoder.decode(value, {stream: true});
                    }
                    body += decoder.decode();
                } finally {
                    reader.releaseLock();
                }
            } else {
                body = await response.text();
                if (new TextEncoder().encode(body).byteLength > API_CONFIG.maxResponseBytes) {
                    throw new Error(purpose + ': response exceeded the 25 MB safety limit.');
                }
            }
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
    // MODULE 02 — API RESPONSE OBSERVATION
    // =========================================================================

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
        while (STORE.size > API_CONFIG.maxStoredDisputeItems) {
            STORE.delete(STORE.keys().next().value);
        }
        if (foundInThisPayload) matchingPayloads++;
        updateStatus();
    }

    function handleObservedApiResponse(url, payload) {
        const endpointType = classifyApiEndpoint(url);
        if (!endpointType || !isActiveClientUrl(url)) return;
        if (endpointType === 'disputes') collect(payload);
        else {
            responseCount++;
            updateStatus();
        }
    }

    // Observe the application's fetch/XHR traffic without altering its results.
    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
        window.fetch = function (...args) {
            const request = args[0];
            const requestUrl = request?.url || String(request || '');
            const requestMethod = args[1]?.method || request?.method || 'GET';
            noteClientRequest(requestUrl, requestMethod);
            return originalFetch.apply(this, args).then(response => {
                try {
                    const url = response.url || requestUrl;
                    if (response.ok && isActiveClientUrl(url)) {
                        captureApiEndpoint(url, requestMethod, false);
                        response.clone().text().then(body => {
                            try { handleObservedApiResponse(url, JSON.parse(body)); }
                            catch (_) { /* The explicit request path reports invalid payloads. */ }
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
        this.__dpMaxMethod = String(method || 'GET');
        noteClientRequest(this.__dpMaxUrl, this.__dpMaxMethod);
        return originalXhrOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (...args) {
        noteClientRequest(this.__dpMaxUrl, this.__dpMaxMethod);
        this.addEventListener('load', function () {
            try {
                if (this.status < 200 || this.status >= 300) return;
                const url = this.responseURL || this.__dpMaxUrl || '';
                if (!isActiveClientUrl(url)) return;
                captureApiEndpoint(url, this.__dpMaxMethod, false);
                const payload = this.responseType === 'json' ? this.response : maybeParse(this.responseText);
                if (payload && typeof payload === 'object') handleObservedApiResponse(url, payload);
            } catch (_) {}
        });
        return originalXhrSend.apply(this, args);
    };

    function copyText(value, button, html = '') {
        if (!value) return;
        const done = () => {
            const previousTitle = button.title;
            button.title = 'Copied';
            button.classList.add('dp-copied');
            setTimeout(() => {
                button.title = previousTitle || button.getAttribute('aria-label') || 'Copy';
                button.classList.remove('dp-copied');
            }, 1000);
        };
        if (html && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
            const item = new ClipboardItem({
                'text/plain': new Blob([value], {type: 'text/plain'}),
                'text/html': new Blob([html], {type: 'text/html'})
            });
            navigator.clipboard.write([item]).then(done).catch(() => {
                if (navigator.clipboard?.writeText) navigator.clipboard.writeText(value).then(done).catch(() => legacyCopy(value, done));
                else legacyCopy(value, done);
            });
        } else if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(value).then(done).catch(() => legacyCopy(value, done));
        } else legacyCopy(value, done);
    }

    function escapeClipboardHtml(value) {
        return String(value).replace(/[&<>"']/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[character]);
    }

    function negativeAccountsClipboard(accounts, extraLine = '') {
        const plain = [];
        const rich = [];
        accounts.forEach(account => {
            const formatted = formatNegativeAccount(account);
            const lines = [formatted.name, ...(extraLine ? [extraLine(account)] : []), ...formatted.details.split('\n')];
            plain.push(lines.join('\n'));
            rich.push('<p><strong>' + escapeClipboardHtml(formatted.name) + '</strong><br>' +
                lines.slice(1).map(escapeClipboardHtml).join('<br>') + '</p>');
        });
        return {plain: plain.join('\n\n'), html: '<html><body>' + rich.join('') + '</body></html>'};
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
        if (launcher) launcher.textContent = 'DP MAX';
        if (panel?.classList.contains('dp-open')) render();
    }

    function createUI() {
        if (!document.body || document.getElementById('dpmax-launcher')) return;
        const style = document.createElement('style');
        style.textContent = `
            #dpmax-launcher{position:fixed!important;top:auto!important;right:22px!important;bottom:22px!important;left:auto!important;z-index:2147483646;box-sizing:border-box;width:76px;height:44px;display:flex;align-items:center;justify-content:center;border:2px solid transparent;border-radius:999px;padding:0;background:linear-gradient(135deg,#2563eb,#6d28d9) padding-box,linear-gradient(110deg,#7dd3fc 0%,#fff 18%,#c084fc 38%,#f9a8d4 58%,#7dd3fc 78%,#fff 100%) border-box;background-size:100% 100%,240% 100%;background-position:0 0,0% 50%;color:#fff;font:750 13px system-ui,sans-serif;letter-spacing:.04em;box-shadow:0 5px 22px #0005,0 0 14px #8b5cf655;cursor:pointer;animation:dpmax-border-shimmer 2.8s linear infinite;transition:box-shadow .18s ease}#dpmax-launcher:hover{box-shadow:0 8px 26px #0006,0 0 20px #a78bfa99}#dpmax-launcher:active{filter:brightness(.94)}@keyframes dpmax-border-shimmer{to{background-position:0 0,240% 50%}}@media(prefers-reduced-motion:reduce){#dpmax-launcher{animation:none}}
            #dpmax-panel{position:fixed;right:22px;bottom:78px;z-index:2147483647;width:min(760px,calc(100vw - 28px));height:min(860px,92vh);display:none;flex-direction:column;overflow:hidden;color:#e8edf5;background:#171b24;border:1px solid #343c4b;border-radius:12px;box-shadow:0 12px 42px #0008;font:13px/1.45 system-ui,sans-serif}
            #dpmax-panel.dp-open{display:flex}
            #dpmax-head{display:flex;align-items:center;justify-content:space-between;padding:14px 15px;background:#202633;border-bottom:1px solid #343c4b}
            #dpmax-head strong{font-size:14px}
            #dpmax-close{color:#dce4ef;background:transparent;border:0;font-size:22px;cursor:pointer}
            #dpmax-tools{display:flex;gap:8px;padding:11px 12px;border-bottom:1px solid #303847;flex-wrap:wrap}
            #dpmax-tabs{position:relative;display:flex;gap:7px;padding:9px 12px 0}
            #dpmax-tabs::after{content:"";position:absolute;left:0;right:0;bottom:0;height:2px;background:#394354}
            .dpmax-tab{position:relative;z-index:1;padding:7px 12px;color:#aeb9c9;background:#202633;border:1px solid #394354;border-radius:7px 7px 0 0;cursor:pointer;font-size:11px;font-weight:650}
            .dpmax-tab.dp-active{color:#fff;background:#303b4d;border-color:#52627a}
            #dpmax-search{min-width:0;padding:9px 10px;color:#e8edf5;background:#10141c;border:1px solid #394354;border-radius:7px;outline:none}
            #dpmax-search{flex:1;min-width:180px}#dpmax-copy-table{padding:8px 11px;color:#fff;background:#315fba;border:0;border-radius:7px;cursor:pointer;font-size:11px;font-weight:600;white-space:nowrap}#dpmax-copy-table:disabled{opacity:.45;cursor:not-allowed}
            #dpmax-summary{padding:8px 13px;color:#9eabbc;font-size:11px;line-height:1.6}#dpmax-counts{display:flex;gap:9px;padding:10px 13px 2px} .dpmax-count-card{flex:1;min-width:0;padding:10px 12px;background:#202633;border:1px solid #343e4e;border-radius:8px}.dpmax-count-value{display:block;color:#f5f7fb;font-size:22px;font-weight:750;line-height:1.2;font-variant-numeric:tabular-nums}.dpmax-count-label{display:block;margin-top:4px;color:#9eabbc;font-size:10px;text-transform:uppercase;letter-spacing:.05em}
            #dpmax-list{flex:1;min-height:0;overflow-y:auto;padding:0 10px 10px}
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
            .dpmax-inquiry-date-input[aria-invalid="true"]{border-color:#ef4444!important;box-shadow:0 0 0 2px #ef444455!important;color:#fecaca!important;background:#2a171b!important}
            .dpmax-inquiry-date-input.dp-date-shake{animation:dpmax-date-shake .32s ease-in-out}
            @keyframes dpmax-date-shake{0%,100%{transform:translateX(0)}20%,60%{transform:translateX(-5px)}40%,80%{transform:translateX(5px)}}
            @media(prefers-reduced-motion:reduce){.dpmax-inquiry-date-input.dp-date-shake{animation:none}}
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
            .dpmax-api-grid{border-collapse:collapse;width:100%;min-width:680px;table-layout:fixed} .dpmax-api-grid th,.dpmax-api-grid td{padding:7px 9px;border:1px solid #303b4c;text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}
            .dpmax-api-grid th{background:#222b39;color:#cbd7e7;position:sticky;top:0}.dpmax-api-grid td:first-child{font-weight:600;color:#a9bad0;min-width:130px;width:22%}.dpmax-api-grid th:not(:first-child),.dpmax-api-grid td:not(:first-child){width:26%}.dpmax-inquiry-match{display:inline-block;margin-top:7px;padding:4px 7px;border-radius:5px;font-size:9px;font-weight:750;letter-spacing:.035em}.dpmax-match-connected{background:#18372d;color:#8fd5b2}.dpmax-match-unconnected{background:#252d39;color:#aab8c9}

            /* Focused overlay and centered application window */
            #dpmax-launcher{z-index:2147483644}
            #dpmax-backdrop{position:fixed;inset:0;z-index:2147483645;background:rgba(5,8,14,.40);backdrop-filter:blur(3px) saturate(.9);-webkit-backdrop-filter:blur(3px) saturate(.9);opacity:0;visibility:hidden;transition:opacity .18s ease,visibility .18s ease}
            #dpmax-backdrop.dp-visible{opacity:1;visibility:visible}
            #dpmax-panel{left:50%;top:50%;right:auto;bottom:auto;transform:translate(-50%,-50%);width:min(820px,calc(100vw - 32px));max-height:min(88vh,920px);border-radius:14px;border-color:#394456;box-shadow:0 28px 90px rgba(0,0,0,.58)}
            #dpmax-head{padding:16px 18px;background:#1d2430}
            #dpmax-head strong{letter-spacing:.01em}
            #dpmax-tools{padding:12px 14px;gap:9px}
            #dpmax-search{background:#111722;border-color:#3b4658}
            #dpmax-search:focus{border-color:#7298d4;box-shadow:0 0 0 3px rgba(87,133,202,.16)}
            #dpmax-copy-table,#dpmax-api-table,.dpmax-copy{transition:filter .15s ease,transform .15s ease}
            #dpmax-copy-table:hover,#dpmax-api-table:hover,.dpmax-copy:hover{filter:brightness(1.12)}
            #dpmax-tabs{padding-left:14px;gap:6px}
            #dpmax-tabs::after{left:0;right:0}
            .dpmax-tab{border-radius:7px 7px 0 0;padding:8px 13px}
            #dpmax-counts{padding:12px 14px 3px;gap:10px}
            .dpmax-count-card{background:#1c2430;border-color:#354154}
            #dpmax-list{padding:2px 14px 14px}
            .dpmax-simple-card,.dpmax-item{background:#1c2430;border-color:#354154}
            #dpmax-api-modal{inset:auto;left:50%;top:50%;right:auto;bottom:auto;transform:translate(-50%,-50%);width:min(1120px,calc(100vw - 32px));height:min(88vh,900px);border-radius:14px;box-shadow:0 28px 90px rgba(0,0,0,.62)}
            #dpmax-api-modal header{padding:15px 18px;background:#1d2430}
            #dpmax-api-actions{display:flex;align-items:center;gap:8px}
            #dpmax-api-compare{padding:7px 11px;border:1px solid #526b8c;border-radius:7px;background:#263951;color:#e3edfa;font:600 11px system-ui;cursor:pointer}
            #dpmax-api-compare:hover{background:#304968}
            .dpmax-diff-summary{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px}
            .dpmax-diff-stat{padding:9px 12px;border:1px solid #354154;border-radius:8px;background:#1b2431;min-width:120px}
            .dpmax-diff-stat strong{display:block;font-size:19px;color:#e7eef8}
            .dpmax-diff-stat span{font-size:10px;color:#9aabc0}
            .dpmax-diff-card{margin:0 0 12px;border:1px solid #39475b;border-radius:9px;background:#151d28;overflow:hidden}
            .dpmax-diff-card header{display:flex;justify-content:space-between;gap:10px;padding:10px 13px;background:#202b3a;border-bottom:1px solid #354154}
            .dpmax-diff-name{font-weight:700;color:#e4ecf7;overflow-wrap:anywhere}
            .dpmax-diff-tag{flex:none;color:#e9c98a;font-size:10px;font-weight:700}
            /* Shared comparison-table design used by every data table. */
            .dpmax-diff-table,.dpmax-api-grid{width:100%;border-collapse:collapse;font-size:11px}
            .dpmax-diff-table th,.dpmax-diff-table td,.dpmax-api-grid th,.dpmax-api-grid td{padding:9px 11px;border:0;border-bottom:1px solid #2c3849;text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}
            .dpmax-diff-table th,.dpmax-api-grid th{color:#9fb2ca;background:#1a2431;font-size:10px;text-transform:uppercase;letter-spacing:.04em;position:sticky;top:0}
            .dpmax-diff-table tr:last-child td,.dpmax-api-grid tr:last-child td{border-bottom:0}
            .dpmax-diff-field,.dpmax-api-grid td:first-child{color:#b9c9dc;font-weight:650;min-width:145px}
            .dpmax-diff-value,.dpmax-api-grid td:not(:first-child){color:#edf2f8}
            .dpmax-api-grid{min-width:680px;table-layout:fixed}
            .dpmax-api-grid td:first-child{width:22%}
            .dpmax-api-grid th:not(:first-child),.dpmax-api-grid td:not(:first-child){width:26%}
            .dpmax-diff-note{padding:12px;color:#9aaabd;font-size:11px;line-height:1.5;border:1px solid #354154;border-radius:8px;margin-bottom:12px}
            #dpmax-api-status{padding:10px 18px;border-bottom:1px solid #303b4c;font-size:11px;line-height:1.6}
            #dpmax-api-content{padding:16px 18px 22px}
            .dpmax-api-account{margin:0 0 18px;background:#151b25;border:1px solid #354154;border-radius:10px;overflow:hidden}
            .dpmax-api-title{min-width:0;padding:12px 14px;background:#202a39;font-size:13px;letter-spacing:.01em}
            .dpmax-api-section{padding:12px 14px 14px;border-top:1px solid #303b4c}
            .dpmax-api-section-title{margin:0 0 9px;color:#cbd7e7;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.07em}
            .dpmax-api-grid{min-width:0;width:100%;border:1px solid #303b4c;border-radius:7px;overflow:hidden;font-size:11px}
            .dpmax-api-grid th,.dpmax-api-grid td{padding:8px 10px;border:0;border-bottom:1px solid #2a3545;border-right:1px solid #2a3545;white-space:normal;overflow-wrap:anywhere}
            .dpmax-api-grid tr:last-child td{border-bottom:0}
            .dpmax-api-grid th:last-child,.dpmax-api-grid td:last-child{border-right:0}
            .dpmax-api-grid th{position:static;background:#222d3d;color:#d5dfed;font-weight:650}
            .dpmax-api-grid td:first-child{width:28%;min-width:130px;background:#1b2431;color:#aebed2;font-weight:650}
            .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#19212c}
            .dpmax-api-empty{padding:10px 12px;color:#8998ab;font-size:11px}
            .dpmax-api-grid th{background:#263448!important;color:#e2ebf7;border-bottom:1px solid #50617a}
            .dpmax-api-grid tbody tr:nth-child(odd) td{background:#182230}
            .dpmax-api-grid tbody tr:nth-child(even) td{background:#222e3d}
            .dpmax-api-grid tbody tr:hover td{background:#2a3a4e}
            .dpmax-api-grid td:first-child{background:#202c3b;color:#d3dfed}
            .dpmax-api-grid tbody tr:nth-child(even) td:first-child{background:#29384a}
            .dpmax-inquiry-controls{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;column-gap:16px;row-gap:0;flex-wrap:nowrap;min-width:560px;box-sizing:border-box;margin:10px 0 16px;padding:14px 16px;background:linear-gradient(145deg,#192536,#141e2b);border:1px solid #34465d;border-radius:13px;box-shadow:0 5px 18px rgba(0,0,0,.14)}
            .dpmax-inquiry-controls-flat{margin:10px 0 16px;padding:12px 0 0;background:none;border:0;border-radius:0;box-shadow:none}
            .dpmax-inquiry-cutoff{display:grid;grid-template-columns:max-content;grid-template-rows:auto 14px;align-items:center;justify-content:start;justify-items:start;column-gap:10px;row-gap:4px;min-width:0;white-space:nowrap;color:#dce7f5;font-size:12px;font-weight:650}
            .dpmax-inquiry-date-wrap{display:flex;align-items:center;justify-self:start;margin:0;gap:7px;position:relative;flex-wrap:nowrap;white-space:nowrap}
            .dpmax-inquiry-date-input{box-sizing:border-box;flex:0 0 142px;width:142px;min-width:142px;min-height:36px;padding:8px 11px;color:#f2f6fc;background:#0e1723;border:1px solid #42566f;border-radius:9px;font:13px system-ui;letter-spacing:.2px;outline:none;transition:border-color .15s,box-shadow .15s}
            .dpmax-inquiry-date-input:focus{border-color:#80a9d5;box-shadow:0 0 0 3px rgba(110,159,211,.16)}
            .dpmax-inquiry-date-input[aria-invalid="true"]{border-color:#d87979;box-shadow:0 0 0 3px rgba(216,121,121,.13)}
            .dpmax-inquiry-date-input::placeholder{color:#71839a}
            .dpmax-inquiry-date-button,.dpmax-inquiry-date-clear{box-sizing:border-box;flex:0 0 auto;min-height:36px;padding:0 10px;border:1px solid #3c5068;border-radius:9px;background:#202e40;color:#dce8f6;font:600 12px system-ui;cursor:pointer}
            .dpmax-inquiry-date-button{width:78px}
            .dpmax-inquiry-date-clear{width:54px}
            .dpmax-inquiry-date-button:hover,.dpmax-inquiry-date-clear:hover{background:#2a3d54;border-color:#607c9d}
            .dpmax-inquiry-date-native{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;left:0;bottom:0}
            .dpmax-inquiry-date-help{display:block;grid-column:1/-1;height:14px;min-height:14px;max-height:14px;margin:0;overflow:hidden;color:#8498b0;font-size:10px;font-weight:450;line-height:14px;white-space:nowrap}
            .dpmax-inquiry-help-wrap{position:relative;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;justify-self:start}
            .dpmax-inquiry-help-button{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;width:19px;height:19px;padding:0;border:1px solid #60758f;border-radius:50%;background:#202e40;color:#dce8f6;font:700 12px/1 system-ui;cursor:help}
            .dpmax-inquiry-help-button:hover,.dpmax-inquiry-help-button:focus-visible,.dpmax-inquiry-help-wrap[data-open="true"] .dpmax-inquiry-help-button{background:#2a3d54;border-color:#91aac8;outline:none}
            .dpmax-inquiry-help-tooltip{position:absolute;z-index:30;top:calc(100% + 8px);left:0;width:290px;max-width:min(290px,calc(100vw - 56px));padding:11px 12px;border:1px solid #526780;border-radius:9px;background:#1b2635;color:#dce7f5;box-shadow:0 8px 24px rgba(0,0,0,.38);font:400 11px/1.55 system-ui;white-space:normal;text-align:left}
            .dpmax-inquiry-help-tooltip[hidden]{display:none}
            .dpmax-inquiry-sort{position:relative;display:flex;align-items:center;gap:7px;flex-wrap:nowrap;justify-self:end;align-self:start;white-space:nowrap;color:#9eafc4;font-size:10px}
            .dpmax-inquiry-sort-button{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:0 0 154px;width:154px;min-width:154px;height:36px;min-height:36px;padding:0 11px;border:1px solid #3c5068;border-radius:9px;background:#202e40;color:#dce8f6;font:600 12px system-ui;cursor:pointer}
            .dpmax-inquiry-sort-button:hover,.dpmax-inquiry-sort-button[aria-expanded="true"]{background:#2a3a4e;border-color:#7188a5}
            .dpmax-inquiry-sort-menu{position:absolute;z-index:20;right:0;top:calc(100% + 5px);min-width:180px;padding:5px;background:#1b2635;border:1px solid #46566c;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.35)}
            .dpmax-inquiry-sort-menu[hidden]{display:none}
            .dpmax-inquiry-sort-option{display:block;width:100%;padding:9px 10px;border:0;border-radius:5px;background:transparent;color:#dce6f3;text-align:left;font:600 11px system-ui;cursor:pointer}
            .dpmax-inquiry-sort-option:hover{background:#2a3a4e}
            .dpmax-inquiry-sort-option[aria-checked="true"]{color:#a9d8c1;background:#203b34}
            .dpmax-open-row{display:block;min-width:0;margin:0 0 7px;padding:12px 13px;border:1px solid;border-radius:8px;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
            .dpmax-open-row-positive{background:#142a25;border-color:#28684f;color:#bcebd3}
            .dpmax-open-row-negative{background:#301f25;border-color:#78404a;color:#ffd0d5}

            .dpmax-inquiry-card-connected{background:#142a25!important;border-color:#28684f!important}
            .dpmax-inquiry-card-unconnected{background:#301f25!important;border-color:#78404a!important}
            .dpmax-match-connected{background:#1d6548;color:#c0f3d9}
            .dpmax-match-unconnected{background:#773440;color:#ffd0d5}
            @media(max-width:640px){#dpmax-panel{width:calc(100vw - 20px);max-height:92vh}#dpmax-counts{gap:6px}.dpmax-count-card{padding:8px}.dpmax-count-value{font-size:19px}#dpmax-api-modal{width:calc(100vw - 16px);height:94vh}#dpmax-api-content{padding:10px}}
            @media(prefers-reduced-motion:reduce){#dpmax-backdrop{transition:none}}


            /* v1.9.59 — cohesive production UI system */
            :root{color-scheme:dark}
            #dpmax-launcher{width:88px;height:42px;border:1px solid #5d8d9b;background:linear-gradient(135deg,#173746,#24596a);background-size:100% 100%;color:#e9fbff;font:750 12px/1 system-ui,sans-serif;letter-spacing:.08em;box-shadow:0 8px 24px rgba(2,10,18,.38),inset 0 1px rgba(255,255,255,.08);animation:none;transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease}
            #dpmax-launcher:hover{transform:translateY(-2px);border-color:#83b9c3;box-shadow:0 12px 30px rgba(2,10,18,.48),0 0 0 3px rgba(85,164,177,.12)}
            #dpmax-panel{width:min(940px,calc(100vw - 36px));height:min(900px,91vh);max-height:91vh;border:1px solid #34495a;border-radius:18px;background:#0d1520;color:#e8f0f7;box-shadow:0 32px 100px rgba(0,0,0,.68),0 0 0 1px rgba(140,180,205,.04);font:13px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
            #dpmax-head{min-height:54px;padding:12px 18px;background:linear-gradient(110deg,#172637,#14212e 58%,#172a35);border-bottom:1px solid #293c4d}
            #dpmax-head strong{display:flex;align-items:center;gap:10px;font-size:14px;letter-spacing:0}
            .dpmax-brand-mark{display:inline-flex;width:27px;height:27px;align-items:center;justify-content:center;border-radius:8px;background:linear-gradient(145deg,#2d7380,#28516b);color:#eaffff;font-size:14px;font-weight:800;box-shadow:inset 0 1px rgba(255,255,255,.18)}
            .dpmax-brand-name{color:#e9f2f8;font-size:14px;font-weight:750;letter-spacing:-.025em}
            .dpmax-brand-name span{color:#79c3c3}
            .dpmax-version{padding:3px 7px;border:1px solid #34495b;border-radius:5px;color:#8fa7b8;font-size:9px;font-weight:600;letter-spacing:.04em}
            #dpmax-close,#dpmax-api-close{display:inline-flex;width:30px;height:30px;align-items:center;justify-content:center;border:1px solid transparent;border-radius:8px;color:#a9bac8;font-size:20px;transition:background .15s,border-color .15s,color .15s}
            #dpmax-close:hover,#dpmax-api-close:hover{background:#263746;border-color:#3d5869;color:#fff}
            #dpmax-tools{display:flex;align-items:center;gap:8px;padding:11px 16px;background:#101b27;border-bottom:1px solid #263849}
            #dpmax-search{height:37px;flex:1;min-width:150px;padding:0 12px;border:1px solid #33495b;border-radius:9px;background:#0b131d;color:#eaf2f8;font:12px system-ui;transition:border-color .15s,box-shadow .15s}
            #dpmax-search::placeholder{color:#71879a}
            #dpmax-search:focus{border-color:#5a9ba5;box-shadow:0 0 0 3px rgba(78,157,166,.13);outline:none}
            #dpmax-copy-table,#dpmax-api-table{height:36px;padding:0 12px;border:1px solid #3b596a;border-radius:9px;background:#1c3948;color:#dff6f4;font:650 11px system-ui;letter-spacing:.01em;transition:background .15s,border-color .15s,transform .15s}
            #dpmax-copy-table{background:linear-gradient(135deg,#286a73,#245c6c);border-color:#397d86;color:#f2ffff}
            #dpmax-copy-table:hover,#dpmax-api-table:hover{filter:none;background:#2c6571;border-color:#6ba6ac}
            #dpmax-copy-table:active,#dpmax-api-table:active{transform:translateY(1px)}
            #dpmax-copy-table:disabled{opacity:.4;cursor:not-allowed}
            #dpmax-counts{gap:9px;padding:12px 16px 10px;background:#0f1924}
            .dpmax-count-card{position:relative;overflow:hidden;min-height:66px;padding:9px 12px 8px;border:1px solid #2b4051;border-radius:10px;background:linear-gradient(145deg,#182736,#14212d);box-shadow:inset 0 1px rgba(255,255,255,.025)}
            .dpmax-count-card::before{content:"";position:absolute;top:0;left:0;width:3px;height:100%;background:#4d929a;opacity:.9}
            .dpmax-count-value{color:#f0f7fb;font-size:23px;font-weight:760;letter-spacing:-.045em;line-height:1.15}
            .dpmax-count-label{margin-top:5px;color:#8ea5b5;font-size:9px;font-weight:700;letter-spacing:.09em}
            #dpmax-tabs{display:flex;gap:4px;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin;scrollbar-color:#385365 transparent;padding:0 16px;background:#0f1924;white-space:nowrap}
            #dpmax-tabs::after{height:1px;background:#2c4353}
            .dpmax-tab{flex:0 0 auto;padding:10px 12px 11px;border:1px solid transparent;border-bottom:0;border-radius:8px 8px 0 0;background:transparent;color:#8fa5b5;font-size:11px;font-weight:650;transition:background .15s,color .15s,border-color .15s}
            .dpmax-tab:hover{background:#172735;color:#dceaf1}
            .dpmax-tab.dp-active{border-color:#35596a;background:#1a2c39;color:#eaf8f7;box-shadow:inset 0 2px #65aeb1}
            #dpmax-summary{min-height:0;padding:7px 17px 6px;background:#101b26;color:#8198a9;font-size:10px;line-height:1.4}
            #dpmax-list{padding:8px 16px 16px;background:#0d1520;scrollbar-width:thin;scrollbar-color:#344b5d transparent}
            .dpmax-simple-card,.dpmax-item{margin:0 0 7px;padding:11px 13px;border:1px solid #2b4051;border-radius:10px;background:linear-gradient(145deg,#172633,#14212c);box-shadow:0 2px 7px rgba(0,0,0,.10);transition:border-color .15s,background .15s,transform .15s}
            .dpmax-simple-card:hover,.dpmax-item:hover{border-color:#426477;background:linear-gradient(145deg,#1a2c3a,#172633)}
            .dpmax-simple-name,.dpmax-name{margin:0 0 5px;color:#eff6fa;font-size:12px;font-weight:720;letter-spacing:.005em;line-height:1.4}
            .dpmax-simple-lines{color:#b4c5d1;font:11px/1.55 ui-sans-serif,system-ui,sans-serif;white-space:pre-wrap;overflow-wrap:anywhere}
            .dpmax-meta{gap:5px 13px;margin-top:5px;color:#91a7b7;font-size:10px}
            .dpmax-bureau{padding:3px 7px;border:1px solid #334b5c;border-radius:5px;background:#1b2d3a;color:#a9c0ce;font-size:9px;font-weight:700;letter-spacing:.04em}
            .dpmax-top{align-items:center}
            .dpmax-bottom{margin-top:8px;padding-top:7px;border-top:1px solid #293d4c}
            .dpmax-date{color:#d2e2eb;font-size:11px}
            .dpmax-fields{margin-top:8px;padding:8px 10px;border:1px solid #2d4353;border-radius:8px;background:#101a24}
            .dpmax-field{gap:10px;padding:5px 0;border-color:#263947}
            .dpmax-field-key{color:#829bad;font-size:10px}
            .dpmax-field-value{color:#d9e6ed;font-size:10px}
            .dpmax-empty{margin:8px 0;padding:30px 16px;border:1px dashed #344b5b;border-radius:11px;background:#111d28;color:#91a8b8;font-size:12px;line-height:1.6}
            .dpmax-inquiry-section{margin:0 0 12px}
            .dpmax-inquiry-section-title,.dpmax-simple-name.dpmax-section-title{margin:10px 0 7px;color:#91c2c4;font-size:10px;font-weight:800;letter-spacing:.11em}
            .dpmax-inquiry-counts{margin:0 0 9px;padding:7px 10px;border:1px solid #2b4252;border-radius:8px;background:#132330;color:#9bb1bf;font-size:10px;line-height:1.5}
            .dpmax-inquiry-controls{min-width:0;margin:0 0 10px;padding:9px 0 10px;border-bottom:1px solid #293e4d;background:transparent}
            .dpmax-inquiry-controls-flat{margin:0 0 10px;padding:2px 0 10px;border:0}
            .dpmax-inquiry-cutoff{color:#b9cbd5;font-size:11px}
            .dpmax-inquiry-date-wrap{gap:6px}
            .dpmax-inquiry-date-input{height:34px;min-height:34px;border-color:#354d5f;border-radius:8px;background:#0b141e;font:12px system-ui}
            .dpmax-inquiry-date-button,.dpmax-inquiry-date-clear,.dpmax-inquiry-sort-button{height:34px;min-height:34px;border-color:#354d5f;border-radius:8px;background:#1a2b38;color:#c9dce5;font-size:11px}
            .dpmax-inquiry-date-button:hover,.dpmax-inquiry-date-clear:hover,.dpmax-inquiry-sort-button:hover{border-color:#5a8996;background:#213b49}
            .dpmax-inquiry-help-button{border-color:#4b7180;background:#1b3441;color:#c5e7e8}
            .dpmax-inquiry-help-tooltip,.dpmax-inquiry-sort-menu{border-color:#3c596a;border-radius:9px;background:#152431;color:#d9e8ef;box-shadow:0 14px 36px rgba(0,0,0,.48)}
            .dpmax-inquiry-sort-option{border-radius:6px;color:#c2d4df}
            .dpmax-inquiry-sort-option:hover{background:#203746}
            .dpmax-inquiry-sort-option[aria-checked="true"]{background:#1c3b3e;color:#a9dddd}
            .dpmax-inquiry-card-connected{background:linear-gradient(145deg,#142d2b,#142722)!important;border-color:#2c6257!important}
            .dpmax-inquiry-card-unconnected{background:linear-gradient(145deg,#2a2229,#241d25)!important;border-color:#62404a!important}
            .dpmax-match-connected{border:1px solid #397e68;background:#1d493d;color:#b8ead6}
            .dpmax-match-unconnected{border:1px solid #80515a;background:#4a2d36;color:#f0c4cb}
            .dpmax-open-row{margin-bottom:6px;padding:9px 11px;border-radius:8px;font-size:11px}
            #dpmax-foot{padding:7px 16px;border-color:#293d4c;background:#101a24;color:#7890a1;font-size:9px}
            #dpmax-api-modal{border:1px solid #344b5c;border-radius:16px;background:#0d1520;color:#e8f0f7;font-family:Inter,ui-sans-serif,system-ui,sans-serif}
            #dpmax-api-modal header{background:#172635;border-color:#2b4051}
            #dpmax-api-status{background:#101b26;color:#8fa7b7;border-color:#293d4c}
            #dpmax-api-content{background:#0d1520}
            .dpmax-api-account{border-color:#2d4353;border-radius:10px;background:#131f2a}
            .dpmax-api-title{background:#1b2d3b;color:#e3edf3}
            .dpmax-api-section{border-color:#293d4c}
            .dpmax-api-grid{border-color:#2d4353;background:#14212c}
            .dpmax-api-grid th{background:#1d3040!important;color:#a9c1cf!important;border-color:#30495a!important}
            .dpmax-api-grid td{color:#d6e3eb;border-color:#2a3f4e!important}
            .dpmax-api-grid td:first-child{background:#192b39!important;color:#a9c0ce!important}
            .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#172633}
            .dpmax-api-grid tbody tr:hover td{background:#203746!important}
            .dpmax-diff-card{border-color:#304859;border-radius:10px;background:#131f2a}
            .dpmax-diff-card header{background:#1b2d3b;border-color:#304859}
            .dpmax-diff-stat{border-color:#304859;border-radius:9px;background:#172633}
            .dpmax-diff-note{border-color:#304859;border-radius:9px;background:#14212c}
            #dpmax-api-compare{border-color:#476779;border-radius:8px;background:#1c3948;color:#dceef4}
            #dpmax-api-compare:hover{background:#285364}
            #dpmax-panel button:focus-visible,#dpmax-api-modal button:focus-visible{outline:2px solid #78c2c5;outline-offset:2px}
            #dpmax-panel input:focus-visible{outline:none}
            @media(max-width:680px){
                #dpmax-panel{width:calc(100vw - 18px);max-height:94vh;border-radius:13px}
                #dpmax-tools{gap:6px;padding:9px 10px}
                #dpmax-search{flex-basis:100%;width:100%;height:35px}
                #dpmax-copy-table,#dpmax-api-table{flex:1;height:34px;padding:0 8px;font-size:10px}
                #dpmax-counts{gap:6px;padding:9px 10px 8px}
                .dpmax-count-card{min-height:58px;padding:8px 9px}
                .dpmax-count-value{font-size:20px}
                .dpmax-count-label{font-size:8px;letter-spacing:.06em}
                #dpmax-tabs{padding:0 10px}
                .dpmax-tab{padding:9px 10px;font-size:10px}
                #dpmax-summary{padding:6px 11px}
                #dpmax-list{padding:7px 10px 12px}
                .dpmax-inquiry-controls{grid-template-columns:minmax(0,1fr);row-gap:8px}
                .dpmax-inquiry-sort{justify-self:start}
            }
            @media(max-width:390px){
                #dpmax-counts{gap:4px}
                .dpmax-count-card{padding:7px 6px}
                .dpmax-count-label{font-size:7px}
                .dpmax-inquiry-date-wrap{gap:4px}
                .dpmax-inquiry-date-input{flex-basis:126px;width:126px;min-width:126px}
                .dpmax-inquiry-date-button{width:68px}
            }
            @media(prefers-reduced-motion:reduce){
                #dpmax-launcher,#dpmax-copy-table,#dpmax-api-table,.dpmax-simple-card,.dpmax-item{transition:none}
            }

            /* v1.9.59 — warm, quiet planner-style application */
            #dpmax-launcher{width:88px;height:42px;border:1px solid #718675;border-radius:12px;background:#687d6b;color:#fffdf7;font:650 12px/1 system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:.035em;box-shadow:0 5px 14px rgba(52,65,49,.18);animation:none;transition:background .16s,box-shadow .16s,transform .16s}
            #dpmax-launcher:hover{background:#596f5d;border-color:#596f5d;transform:translateY(-1px);box-shadow:0 7px 18px rgba(52,65,49,.22)}
            #dpmax-panel{width:min(940px,calc(100vw - 36px));height:min(900px,91vh);max-height:91vh;border:1px solid #e4dfd4;border-radius:16px;background:#f7f6f1;color:#343b34;box-shadow:0 24px 70px rgba(49,48,39,.22);font:13px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
            #dpmax-backdrop{background:rgba(43,45,37,.26);backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px)}
            #dpmax-head{min-height:58px;padding:13px 19px;background:#fbfaf6;border-bottom:1px solid #e8e4da}
            #dpmax-head strong{gap:10px;font-size:14px}
            .dpmax-brand-mark{width:29px;height:29px;border-radius:9px;background:#e5ebe1;color:#526b56;box-shadow:none;font-size:13px}
            .dpmax-brand-name{color:#39443a;font-size:14px;font-weight:750;letter-spacing:-.025em}
            .dpmax-brand-name span{color:#718675}
            .dpmax-version{padding:3px 7px;border:1px solid #e7e2d8;border-radius:6px;background:#f5f3ed;color:#8b8b7f;font-size:9px}
            #dpmax-close,#dpmax-api-close{color:#777d72;border-radius:8px}
            #dpmax-close:hover,#dpmax-api-close:hover{background:#efeee7;border-color:#e2dfd5;color:#343b34}
            #dpmax-tools{gap:8px;padding:12px 16px;background:#fbfaf6;border-bottom:1px solid #e8e4da}
            #dpmax-search{height:38px;padding:0 12px;border:1px solid #e2ded3;border-radius:9px;background:#fffefa;color:#3c443c;font:12px system-ui;box-shadow:inset 0 1px 2px rgba(65,60,46,.025)}
            #dpmax-search::placeholder{color:#a4a295}
            #dpmax-search:focus{border-color:#9aaa91;box-shadow:0 0 0 3px rgba(117,141,111,.14);outline:none}
            #dpmax-copy-table,#dpmax-api-table{height:36px;padding:0 12px;border:1px solid #d9e0d4;border-radius:9px;background:#edf1e9;color:#526b56;font:650 11px system-ui;letter-spacing:0;box-shadow:none;transition:background .15s,border-color .15s,transform .15s}
            #dpmax-copy-table{background:#687d6b;border-color:#687d6b;color:#fffdf7}
            #dpmax-copy-table:hover{background:#596f5d;border-color:#596f5d}
            #dpmax-api-table:hover{background:#e2e9dd;border-color:#c8d3c2}
            #dpmax-copy-table:active,#dpmax-api-table:active{transform:translateY(1px)}
            #dpmax-copy-table:disabled{opacity:.42}
            #dpmax-counts{gap:10px;padding:13px 16px 11px;background:#f7f6f1}
            .dpmax-count-card{min-height:66px;padding:10px 13px;border:1px solid #e7e3d9;border-radius:10px;background:#fffefa;box-shadow:0 1px 2px rgba(57,53,42,.035)}
            .dpmax-count-card::before{width:3px;background:#91a28a;opacity:.9}
            .dpmax-count-value{color:#3c493e;font-size:23px;font-weight:730;letter-spacing:-.04em}
            .dpmax-count-label{margin-top:5px;color:#929184;font-size:9px;font-weight:700;letter-spacing:.075em}
            #dpmax-tabs{gap:3px;padding:0 16px;background:#f7f6f1;scrollbar-color:#d6d2c7 transparent}
            #dpmax-tabs::after{height:1px;background:#e3dfd5}
            .dpmax-tab{padding:10px 12px 11px;border:1px solid transparent;border-bottom:0;border-radius:8px 8px 0 0;background:transparent;color:#85877c;font-size:11px;font-weight:620}
            .dpmax-tab:hover{background:#efeee7;color:#4e5a4e}
            .dpmax-tab.dp-active{border-color:#e3dfd5;background:#fffefa;color:#4c654f;box-shadow:inset 0 2px #879b80}
            #dpmax-summary{padding:8px 17px 7px;background:#fffefa;color:#929184;font-size:10px}
            #dpmax-list{padding:12px 16px 17px;background:#fffefa;scrollbar-color:#d9d5ca transparent}
            .dpmax-simple-card,.dpmax-item{margin:0 0 8px;padding:12px 14px;border:1px solid #e8e4da;border-radius:10px;background:#fffefa;box-shadow:0 1px 3px rgba(57,53,42,.035);transition:border-color .15s,background .15s,box-shadow .15s}
            .dpmax-simple-card:hover,.dpmax-item:hover{border-color:#d4dccc;background:#fffefa;box-shadow:0 2px 7px rgba(57,53,42,.055)}
            .dpmax-simple-name,.dpmax-name{color:#3e483e;font-size:12px;font-weight:700;letter-spacing:0;line-height:1.45}
            .dpmax-simple-lines{color:#62695f;font:11px/1.6 ui-sans-serif,system-ui,sans-serif}
            .dpmax-meta{gap:5px 13px;margin-top:6px;color:#85877d;font-size:10px}
            .dpmax-bureau{padding:3px 7px;border:1px solid #e5e1d7;border-radius:5px;background:#f4f2ec;color:#77796e;font-size:9px;font-weight:700}
            .dpmax-top{align-items:center}
            .dpmax-bottom{margin-top:9px;padding-top:8px;border-top:1px solid #efede6}
            .dpmax-date{color:#62695f;font-size:11px}
            .dpmax-copy,.dpmax-expand{padding:6px 10px;border:1px solid #dfe5da;border-radius:7px;background:#f0f3ec;color:#5c705e;font:620 11px system-ui}
            .dpmax-copy:hover,.dpmax-expand:hover{background:#e7ede2;border-color:#cbd7c5}
            .dpmax-copy.dp-copied{background:#e4eee5;color:#4e7658}
            .dpmax-fields{margin-top:9px;padding:9px 11px;border:1px solid #e9e5dc;border-radius:8px;background:#f8f7f2}
            .dpmax-field{gap:10px;padding:6px 0;border-color:#ece9e1}
            .dpmax-field-key{color:#85877d;font-size:10px}
            .dpmax-field-value{color:#4e574e;font-size:10px}
            .dpmax-empty{margin:8px 0;padding:30px 16px;border:1px dashed #dedacf;border-radius:11px;background:#faf9f5;color:#898a7e;font-size:12px;line-height:1.65}
            .dpmax-inquiry-section{margin:0 0 13px}
            .dpmax-inquiry-section-title,.dpmax-simple-name.dpmax-section-title{margin:11px 0 8px;color:#7b8d78;font-size:10px;font-weight:800;letter-spacing:.09em}
            .dpmax-inquiry-counts{margin:0 0 9px;padding:8px 11px;border:1px solid #e7e4da;border-radius:8px;background:#f7f6f1;color:#7c8075;font-size:10px}
            .dpmax-inquiry-controls{margin:0 0 11px;padding:9px 0 11px;border-bottom:1px solid #ece9e1;background:transparent}
            .dpmax-inquiry-controls-flat{margin:0 0 11px;padding:2px 0 10px;border:0}
            .dpmax-inquiry-cutoff{color:#62695f;font-size:11px}
            .dpmax-inquiry-date-input{border-color:#e0ddd2;background:#fffefa;color:#3d463d;border-radius:8px;font:12px system-ui}
            .dpmax-inquiry-date-input:focus{border-color:#9aaa91;box-shadow:0 0 0 3px rgba(117,141,111,.14)}
            .dpmax-inquiry-date-input::placeholder{color:#aaa99d}
            .dpmax-inquiry-date-button,.dpmax-inquiry-date-clear,.dpmax-inquiry-sort-button{border-color:#e1ded4;border-radius:8px;background:#f5f4ee;color:#596657;font-size:11px}
            .dpmax-inquiry-date-button:hover,.dpmax-inquiry-date-clear:hover,.dpmax-inquiry-sort-button:hover{border-color:#cbd6c5;background:#edf1e9}
            .dpmax-inquiry-help-button{border-color:#cbd5c6;background:#f1f4ed;color:#627760}
            .dpmax-inquiry-help-button:hover,.dpmax-inquiry-help-button:focus-visible,.dpmax-inquiry-help-wrap[data-open="true"] .dpmax-inquiry-help-button{border-color:#9aaa91;background:#e8eee4}
            .dpmax-inquiry-help-tooltip,.dpmax-inquiry-sort-menu{border-color:#e2ded4;border-radius:9px;background:#fffefa;color:#4e574e;box-shadow:0 10px 28px rgba(54,52,43,.15)}
            .dpmax-inquiry-sort-option{border-radius:6px;color:#596257}
            .dpmax-inquiry-sort-option:hover{background:#f1f2eb}
            .dpmax-inquiry-sort-option[aria-checked="true"]{background:#eaf0e6;color:#587158}
            .dpmax-inquiry-card-connected{background:#f0f5ef!important;border-color:#cbdcc9!important}
            .dpmax-inquiry-card-unconnected{background:#fbf1ed!important;border-color:#ead4ca!important}
            .dpmax-match-connected{border:1px solid #c6d9c5;background:#e4eee2;color:#58765b}
            .dpmax-match-unconnected{border:1px solid #e7cfc4;background:#f6e8e1;color:#94624f}
            .dpmax-open-row-positive{background:#eff5ed;border-color:#cfddca;color:#567356}
            .dpmax-open-row-negative{background:#fbefeb;border-color:#ead1c7;color:#925f50}
            #dpmax-foot{padding:8px 16px;border-color:#e8e4da;background:#f7f6f1;color:#9a998d;font-size:9px}
            #dpmax-api-modal{border:1px solid #e4dfd4;border-radius:15px;background:#f7f6f1;color:#343b34;box-shadow:0 24px 70px rgba(49,48,39,.24);font-family:Inter,ui-sans-serif,system-ui,sans-serif}
            #dpmax-api-modal header{background:#fbfaf6;border-color:#e8e4da;color:#3e483e}
            #dpmax-api-status{background:#f7f6f1;color:#85877d;border-color:#e8e4da}
            #dpmax-api-content{background:#f7f6f1}
            .dpmax-api-account{border-color:#e5e1d7;border-radius:10px;background:#fffefa}
            .dpmax-api-title{background:#f0f1e9;color:#465347}
            .dpmax-api-section{border-color:#ece9e1}
            .dpmax-api-grid{border-color:#e7e3d9;background:#fffefa}
            .dpmax-api-grid th{background:#f0f1e9!important;color:#687568!important;border-color:#e4e1d7!important}
            .dpmax-api-grid td{background:#fffefa!important;color:#4e574e;border-color:#ece9e1!important}
            .dpmax-api-grid td:first-child{background:#f8f7f2!important;color:#73796d!important}
            .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#fbfaf6!important}
            .dpmax-api-grid tbody tr:hover td{background:#f1f3ec!important}
            .dpmax-diff-card{border-color:#e5e1d7;border-radius:10px;background:#fffefa}
            .dpmax-diff-card header{background:#f0f1e9;border-color:#e5e1d7}
            .dpmax-diff-stat{border-color:#e5e1d7;border-radius:9px;background:#fffefa}
            .dpmax-diff-stat strong{color:#465347}
            .dpmax-diff-stat span{color:#85877d}
            .dpmax-diff-note{border-color:#e5e1d7;border-radius:9px;background:#fffefa;color:#74796e}
            #dpmax-api-compare{border-color:#d9e0d4;border-radius:8px;background:#edf1e9;color:#596f5d}
            #dpmax-api-compare:hover{background:#e2e9dd}
            #dpmax-panel button:focus-visible,#dpmax-api-modal button:focus-visible{outline:2px solid #8da287;outline-offset:2px}
            #dpmax-panel input:focus-visible{outline:none}
            /* Preserve strong invalid-date feedback and its existing shake behavior. */
            .dpmax-inquiry-date-input[aria-invalid="true"]{border-color:#c84f48!important;box-shadow:0 0 0 2px rgba(200,79,72,.16)!important;color:#8f342e!important;background:#fff5f2!important}
            @media(max-width:680px){
                #dpmax-panel{width:calc(100vw - 18px);max-height:94vh;border-radius:13px}
                #dpmax-tools{gap:6px;padding:9px 10px}
                #dpmax-search{flex-basis:100%;width:100%;height:35px}
                #dpmax-copy-table,#dpmax-api-table{flex:1;height:34px;padding:0 8px;font-size:10px}
                #dpmax-counts{gap:6px;padding:9px 10px 8px}
                .dpmax-count-card{min-height:58px;padding:8px 9px}
                .dpmax-count-value{font-size:20px}
                .dpmax-count-label{font-size:8px;letter-spacing:.06em}
                #dpmax-tabs{padding:0 10px}
                .dpmax-tab{padding:9px 10px;font-size:10px}
                #dpmax-summary{padding:6px 11px}
                #dpmax-list{padding:7px 10px 12px}
                .dpmax-inquiry-controls{grid-template-columns:minmax(0,1fr);row-gap:8px}
                .dpmax-inquiry-sort{justify-self:start}
            }
            @media(max-width:390px){
                #dpmax-counts{gap:4px}
                .dpmax-count-card{padding:7px 6px}
                .dpmax-count-label{font-size:7px}
                .dpmax-inquiry-date-wrap{gap:4px}
                .dpmax-inquiry-date-input{flex-basis:126px;width:126px;min-width:126px}
                .dpmax-inquiry-date-button{width:68px}
            }
            @media(prefers-reduced-motion:reduce){
                #dpmax-launcher,#dpmax-copy-table,#dpmax-api-table,.dpmax-simple-card,.dpmax-item,#dpmax-backdrop{transition:none}
            }

            /* v1.9.59 — cozy gray, editorial planner system; flat surfaces and deliberate spacing */
            #dpmax-panel{
                --dp-bg:#e9e8e3;--dp-surface:#f2f1ec;--dp-paper:#f8f7f3;--dp-paper-alt:#eeede7;
                --dp-line:#ddddd5;--dp-line-soft:#e5e4dc;--dp-ink:#414541;--dp-muted:#85877f;
                --dp-sage:#758779;--dp-sage-pale:#e4eae3;--dp-blue:#788b9b;--dp-blue-pale:#e5eaee;
                --dp-clay:#b47f70;--dp-clay-pale:#f1e6e1;--dp-plum:#928493;--dp-plum-pale:#ece7ed;
                background:var(--dp-bg);color:var(--dp-ink);border:0;border-radius:17px;
                box-shadow:none;font-family:Inter,"Aptos",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
                line-height:1.55;letter-spacing:.005em
            }
            #dpmax-panel *,#dpmax-api-modal *{box-shadow:none!important;text-shadow:none!important}
            #dpmax-panel button,#dpmax-api-modal button{font-family:inherit;letter-spacing:0}
            #dpmax-backdrop{background:rgba(54,56,52,.22);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px)}
            #dpmax-head{
                min-height:68px;padding:16px 22px;background:var(--dp-bg);
                border:0;border-bottom:1px solid var(--dp-line);gap:16px
            }
            #dpmax-head strong{gap:12px;font-size:14px;font-weight:720;letter-spacing:-.025em}
            .dpmax-brand-mark{
                width:32px;height:32px;border-radius:11px;background:#dce3dc;color:#5e7464;
                font-size:14px;font-weight:800
            }
            .dpmax-brand-name{color:#454b46;font-size:15px;font-weight:760;letter-spacing:-.04em}
            .dpmax-brand-name span{color:#788b9b}
            .dpmax-version{padding:3px 8px;border:0;border-radius:20px;background:#deded8;color:#777b73;font-size:9px;font-weight:650}
            #dpmax-close,#dpmax-api-close{width:31px;height:31px;border:0;border-radius:50%;background:transparent;color:#777c75}
            #dpmax-close:hover,#dpmax-api-close:hover{background:#ddded8;color:#414541}
            #dpmax-tools{gap:10px;padding:15px 22px;background:var(--dp-bg);border:0}
            #dpmax-search{
                height:39px;padding:0 14px;border:1px solid transparent;border-radius:10px;
                background:var(--dp-paper);color:var(--dp-ink);font:12px inherit
            }
            #dpmax-search::placeholder{color:#a1a29a}
            #dpmax-search:focus{border-color:#aebbb0;background:#fbfaf7;outline:0}
            #dpmax-copy-table,#dpmax-api-table{
                height:38px;padding:0 15px;border:0;border-radius:10px;background:var(--dp-sage-pale);
                color:#52695a;font-size:11px;font-weight:680;transition:background .16s,color .16s
            }
            #dpmax-copy-table{background:#718576;color:#fff}
            #dpmax-copy-table:hover{background:#627869}
            #dpmax-api-table:hover{background:#dce5dc;color:#465e4d}
            #dpmax-copy-table:disabled{opacity:.4}
            #dpmax-counts{gap:12px;padding:3px 22px 17px;background:var(--dp-bg)}
            .dpmax-count-card{
                min-height:78px;padding:12px 15px 11px;border:0;border-radius:11px;
                background:var(--dp-surface);position:relative
            }
            .dpmax-count-card::before{content:none!important}
            .dpmax-count-card:nth-child(1){background:#e1e7e1}
            .dpmax-count-card:nth-child(2){background:#e2e7eb}
            .dpmax-count-card:nth-child(3){background:#ece5e1}
            .dpmax-count-card:nth-child(4){background:#e9e5eb}
            .dpmax-count-value{color:#414943;font-size:25px;font-weight:740;letter-spacing:-.055em;line-height:1.1}
            .dpmax-count-label{margin-top:8px;color:#777d75;font-size:9px;font-weight:720;letter-spacing:.095em}
            #dpmax-tabs{
                gap:5px;padding:0 22px;background:var(--dp-bg);border:0;
                scrollbar-width:thin;scrollbar-color:#c7c8c0 transparent
            }
            #dpmax-tabs::after{height:1px;background:var(--dp-line)}
            .dpmax-tab{
                padding:11px 14px 12px;border:0;border-radius:9px 9px 0 0;
                background:transparent;color:#85877f;font-size:11px;font-weight:650
            }
            .dpmax-tab:hover{background:#e1e2dc;color:#525b54}
            .dpmax-tab.dp-active{
                background:var(--dp-paper);color:#526a59;
                box-shadow:inset 0 -2px #829687!important
            }
            #dpmax-summary{padding:11px 23px 8px;background:var(--dp-paper);color:#92938b;font-size:10px}
            #dpmax-list{
                flex:1;min-height:0;overflow-y:auto;padding:15px 22px 22px;
                background:var(--dp-paper);scrollbar-width:thin;scrollbar-color:#d0d0c8 transparent
            }
            .dpmax-simple-card,.dpmax-item{
                margin:0 0 10px;padding:15px 17px;border:0;border-bottom:1px solid var(--dp-line-soft);
                border-radius:0;background:transparent;transition:background .15s
            }
            .dpmax-simple-card:hover,.dpmax-item:hover{border-color:var(--dp-line-soft);background:#f1f0eb}
            .dpmax-simple-card:first-child,.dpmax-item:first-child{border-top:1px solid var(--dp-line-soft)}
            .dpmax-simple-name,.dpmax-name{color:#454b46;font-size:12px;font-weight:720;letter-spacing:-.01em;line-height:1.5}
            .dpmax-simple-lines{color:#5f665f;font:11px/1.75 ui-monospace,SFMono-Regular,Consolas,monospace}
            .dpmax-meta{gap:7px 17px;margin-top:8px;color:#85877f;font-size:10px}
            .dpmax-bureau{padding:3px 8px;border:0;border-radius:5px;background:#e6e7e1;color:#70776f;font-size:9px;font-weight:730;letter-spacing:.035em}
            .dpmax-top{align-items:center;gap:14px}
            .dpmax-bottom{margin-top:11px;padding-top:9px;border-top:1px solid #e7e6df}
            .dpmax-date{color:#626b63;font-size:11px;font-variant-numeric:tabular-nums}
            .dpmax-copy,.dpmax-expand{
                padding:7px 11px;border:0;border-radius:8px;background:#e3e9e2;color:#58705d;
                font-size:10px;font-weight:700
            }
            .dpmax-copy:hover,.dpmax-expand:hover{background:#d8e2d7;color:#49624f}
            .dpmax-copy.dp-copied{background:#dce9dc;color:#4c7253}
            .dpmax-fields{margin-top:12px;padding:10px 13px;border:0;border-radius:9px;background:#eeeee8}
            .dpmax-field{gap:15px;padding:7px 0;border-color:#dedfd7}
            .dpmax-field-key{color:#85877f;font-size:10px}
            .dpmax-field-value{color:#505851;font-size:10px}
            .dpmax-empty{
                margin:10px 0;padding:42px 20px;border:0;border-radius:12px;
                background:#eeeee8;color:#85877f;font-size:12px;line-height:1.8;text-align:center
            }
            .dpmax-inquiry-section{margin:0 0 18px}
            .dpmax-inquiry-section-title,.dpmax-simple-name.dpmax-section-title{
                margin:17px 0 9px;color:#788a7b;font-size:10px;font-weight:800;letter-spacing:.13em
            }
            .dpmax-inquiry-counts{margin:0 0 12px;padding:9px 12px;border:0;border-radius:8px;background:#e9eae4;color:#777e76;font-size:10px}
            .dpmax-inquiry-controls{margin:0 0 14px;padding:10px 0 13px;border:0;border-bottom:1px solid var(--dp-line);background:transparent}
            .dpmax-inquiry-controls-flat{margin:0 0 14px;padding:3px 0 12px;border:0}
            .dpmax-inquiry-cutoff{color:#626b63;font-size:11px}
            .dpmax-inquiry-date-input{border:1px solid transparent;background:#eeeee8;color:#414943;border-radius:9px;font:12px inherit}
            .dpmax-inquiry-date-input:focus{border-color:#aab9ac;box-shadow:none!important;background:#f8f7f3}
            .dpmax-inquiry-date-input::placeholder{color:#a1a29a}
            .dpmax-inquiry-date-button,.dpmax-inquiry-date-clear,.dpmax-inquiry-sort-button{
                border:0;border-radius:9px;background:#e4e6e0;color:#5d6d61;font-size:11px
            }
            .dpmax-inquiry-date-button:hover,.dpmax-inquiry-date-clear:hover,.dpmax-inquiry-sort-button:hover{background:#dce3dc;color:#4e6755}
            .dpmax-inquiry-help-button{border:0;border-radius:50%;background:#dfe6df;color:#5c7462}
            .dpmax-inquiry-help-button:hover,.dpmax-inquiry-help-button:focus-visible,.dpmax-inquiry-help-wrap[data-open="true"] .dpmax-inquiry-help-button{background:#cfdccf}
            .dpmax-inquiry-help-tooltip,.dpmax-inquiry-sort-menu{border:1px solid #dedfd7;border-radius:11px;background:#f9f8f4;color:#4e574f;box-shadow:0 8px 20px rgba(55,58,51,.08)!important}
            .dpmax-inquiry-sort-option{border-radius:7px;color:#59645b}
            .dpmax-inquiry-sort-option:hover{background:#e9ebe5}
            .dpmax-inquiry-sort-option[aria-checked="true"]{background:#e0e8df;color:#587158}
            .dpmax-inquiry-card-connected{background:#e8eee7!important;border:0!important;border-bottom:1px solid #d5dfd3!important}
            .dpmax-inquiry-card-unconnected{background:#f1e8e4!important;border:0!important;border-bottom:1px solid #e6d6ce!important}
            .dpmax-match-connected{border:0;background:#dce8db;color:#557259}
            .dpmax-match-unconnected{border:0;background:#efdfd8;color:#966653}
            .dpmax-open-row-positive{background:#e4ebe1;border-color:#d5dfd1;color:#567356}
            .dpmax-open-row-negative{background:#f0e3dd;border-color:#e5d3ca;color:#925f50}
            #dpmax-foot{padding:10px 22px;border:0;border-top:1px solid var(--dp-line);background:var(--dp-bg);color:#92938b;font-size:9px}
            #dpmax-api-modal{
                border:0;border-radius:16px;background:var(--dp-bg,#e9e8e3);color:#414541;
                box-shadow:none;font-family:Inter,"Aptos",ui-sans-serif,system-ui,sans-serif
            }
            #dpmax-api-modal header{background:#e9e8e3;border:0;border-bottom:1px solid #ddddd5;color:#454b46}
            #dpmax-api-status{background:#e9e8e3;color:#85877f;border:0;border-bottom:1px solid #ddddd5}
            #dpmax-api-content{background:#e9e8e3}
            .dpmax-api-account{border:0;border-bottom:1px solid #ddddd5;border-radius:0;background:#f2f1ec}
            .dpmax-api-title{background:#e2e6df;color:#4c5e50}
            .dpmax-api-section{border-color:#ddddd5}
            .dpmax-api-grid{border:0;background:#f8f7f3}
            .dpmax-api-grid th{background:#e2e6df!important;color:#596b5c!important;border-color:#ddddd5!important}
            .dpmax-api-grid td{background:#f8f7f3!important;color:#4e574e;border-color:#e5e4dc!important}
            .dpmax-api-grid td:first-child{background:#eeede7!important;color:#73796d!important}
            .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#f1f0eb!important}
            .dpmax-api-grid tbody tr:hover td{background:#e9ece5!important}
            .dpmax-diff-card{border:0;border-bottom:1px solid #ddddd5;border-radius:0;background:#f2f1ec}
            .dpmax-diff-card header{background:#e2e6df;border:0;border-bottom:1px solid #ddddd5}
            .dpmax-diff-stat{border:0;border-radius:9px;background:#e2e7e1}
            .dpmax-diff-stat strong{color:#465347}
            .dpmax-diff-stat span{color:#85877f}
            .dpmax-diff-note{border:0;border-radius:9px;background:#e9e8e2;color:#74796e}
            #dpmax-api-compare{border:0;border-radius:8px;background:#dfe7de;color:#596f5d}
            #dpmax-api-compare:hover{background:#d3dfd2}
            #dpmax-panel button:focus-visible,#dpmax-api-modal button:focus-visible{outline:2px solid #819685;outline-offset:3px}
            #dpmax-panel input:focus-visible{outline:2px solid #819685;outline-offset:1px}
            .dpmax-inquiry-date-input[aria-invalid="true"]{
                border:1px solid #c86b60!important;background:#f7e9e5!important;color:#8e4039!important;
                box-shadow:none!important
            }
            #dpmax-launcher{
                width:86px;height:42px;border:0;border-radius:13px;background:#718576;color:#fff;
                font:700 11px system-ui,sans-serif;letter-spacing:.06em;box-shadow:none;
                animation:none;transition:background .16s,transform .16s
            }
            #dpmax-launcher:hover{background:#5f7565;transform:translateY(-1px);box-shadow:none}
            @media(max-width:680px){
                #dpmax-panel{width:calc(100vw - 18px);max-height:94vh;border-radius:14px}
                #dpmax-head{min-height:59px;padding:12px 14px}
                #dpmax-tools{gap:7px;padding:11px 13px}
                #dpmax-search{flex-basis:100%;width:100%;height:37px}
                #dpmax-copy-table,#dpmax-api-table{flex:1;height:36px;padding:0 9px;font-size:10px}
                #dpmax-counts{gap:7px;padding:2px 13px 12px}
                .dpmax-count-card{min-height:64px;padding:9px 10px}
                .dpmax-count-value{font-size:21px}
                .dpmax-count-label{font-size:8px;letter-spacing:.06em}
                #dpmax-tabs{padding:0 13px}
                .dpmax-tab{padding:10px 10px 11px;font-size:10px}
                #dpmax-summary{padding:9px 14px 7px}
                #dpmax-list{padding:10px 13px 15px}
                .dpmax-inquiry-controls{grid-template-columns:minmax(0,1fr);row-gap:9px}
                .dpmax-inquiry-sort{justify-self:start}
                #dpmax-foot{padding:9px 14px}
            }
            @media(max-width:390px){
                #dpmax-counts{gap:5px}
                .dpmax-count-card{padding:8px 6px}
                .dpmax-count-label{font-size:7px}
                .dpmax-inquiry-date-wrap{gap:4px}
                .dpmax-inquiry-date-input{flex-basis:126px;width:126px;min-width:126px}
                .dpmax-inquiry-date-button{width:68px}
            }
            @media(prefers-reduced-motion:reduce){
                #dpmax-launcher,#dpmax-copy-table,#dpmax-api-table,.dpmax-simple-card,.dpmax-item,#dpmax-backdrop{transition:none}
            }

            /* v1.9.59 — restrained neutral-gray system with a single accessible accent */
            #dpmax-panel{
                --dp-bg:#f0f2f0;--dp-surface:#f8f9f7;--dp-paper:#fbfcfa;--dp-paper-alt:#e9ede9;
                --dp-line:#d9dfda;--dp-line-soft:#e5e9e5;--dp-ink:#2f3833;--dp-muted:#5f6a63;
                --dp-accent:#49675a;--dp-accent-hover:#3e5a4e;--dp-accent-soft:#e5ece7;
                --dp-positive:#42634d;--dp-positive-bg:#e8efe9;
                --dp-warning:#805f35;--dp-warning-bg:#f3eee4;
                --dp-negative:#874f48;--dp-negative-bg:#f3eae8;
                background:var(--dp-bg);color:var(--dp-ink);border-color:var(--dp-line)
            }
            #dpmax-panel *,#dpmax-api-modal *{text-shadow:none!important}
            #dpmax-head,#dpmax-tools,#dpmax-counts,#dpmax-tabs,#dpmax-foot{background:var(--dp-bg);border-color:var(--dp-line)}
            #dpmax-head{border-bottom:1px solid var(--dp-line)}
            .dpmax-brand-mark{background:#e1e8e2;color:var(--dp-accent)}
            .dpmax-brand-name{color:var(--dp-ink)}
            .dpmax-brand-name span{color:var(--dp-accent)}
            .dpmax-version{background:#e4e8e4;color:#536159}
            #dpmax-close,#dpmax-api-close{color:#59655e}
            #dpmax-close:hover,#dpmax-api-close:hover{background:#e3e8e3;color:#2f3833}
            #dpmax-search{background:var(--dp-paper);border:1px solid var(--dp-line);color:var(--dp-ink)}
            #dpmax-search::placeholder{color:#737e77}
            #dpmax-search:focus{border-color:#789184;background:var(--dp-paper);box-shadow:0 0 0 2px rgba(73,103,90,.13)!important}
            #dpmax-copy-table,#dpmax-api-table{background:var(--dp-accent-soft);color:#385445;border:0}
            #dpmax-copy-table{background:var(--dp-accent);color:#fff}
            #dpmax-copy-table:hover{background:var(--dp-accent-hover)}
            #dpmax-api-table:hover{background:#dce6df;color:#304c3c}
            #dpmax-counts{background:var(--dp-bg)}
            .dpmax-count-card,.dpmax-count-card:nth-child(1),.dpmax-count-card:nth-child(2),.dpmax-count-card:nth-child(3),.dpmax-count-card:nth-child(4){
                background:var(--dp-surface);border:0;border-radius:10px
            }
            .dpmax-count-value{color:#34443a}
            .dpmax-count-label{color:#59675f}
            #dpmax-tabs{background:var(--dp-bg)}
            #dpmax-tabs::after{background:var(--dp-line)}
            .dpmax-tab{color:#59665e}
            .dpmax-tab:hover{background:#e7ebe7;color:#34483b}
            .dpmax-tab.dp-active{background:var(--dp-paper);color:#355744;box-shadow:inset 0 -2px var(--dp-accent)!important}
            #dpmax-summary,#dpmax-list{background:var(--dp-paper);color:var(--dp-muted)}
            #dpmax-list{scrollbar-color:#cbd3cc transparent}
            .dpmax-simple-card,.dpmax-item{border-color:var(--dp-line-soft)}
            .dpmax-simple-card:hover,.dpmax-item:hover{background:#f1f4f1;border-color:var(--dp-line-soft)}
            .dpmax-simple-name,.dpmax-name{color:#303b34}
            .dpmax-simple-lines{color:#46544b}
            .dpmax-meta,.dpmax-date,.dpmax-field-key{color:#59665e}
            .dpmax-bureau{background:#e9ede9;color:#4e5d53}
            .dpmax-bottom{border-color:var(--dp-line)}
            .dpmax-copy,.dpmax-expand{background:var(--dp-accent-soft);color:#385445}
            .dpmax-copy:hover,.dpmax-expand:hover{background:#dbe6de;color:#304c3c}
            .dpmax-copy.dp-copied{background:#e0ebe2;color:#345b3e}
            .dpmax-fields{background:#f0f3f0}
            .dpmax-field{border-color:#dfe5df}
            .dpmax-field-value{color:#39463e}
            .dpmax-empty{background:#eef1ee;color:#536158}
            .dpmax-inquiry-section-title,.dpmax-simple-name.dpmax-section-title{color:#4c6958}
            .dpmax-inquiry-counts{background:#edf1ed;color:#526057}
            .dpmax-inquiry-controls{border-color:var(--dp-line)}
            .dpmax-inquiry-cutoff{color:#46544b}
            .dpmax-inquiry-date-input{background:#fbfcfa;border-color:#d5ddd6;color:#303b34}
            .dpmax-inquiry-date-input::placeholder{color:#737e77}
            .dpmax-inquiry-date-input:focus{border-color:#789184;background:#fbfcfa}
            .dpmax-inquiry-date-button,.dpmax-inquiry-date-clear,.dpmax-inquiry-sort-button{background:#e9eeea;color:#40594a}
            .dpmax-inquiry-date-button:hover,.dpmax-inquiry-date-clear:hover,.dpmax-inquiry-sort-button:hover{background:#dce6df;color:#304c3c}
            .dpmax-inquiry-help-button{background:#e5ece7;color:#3f5e4b}
            .dpmax-inquiry-help-button:hover,.dpmax-inquiry-help-button:focus-visible,.dpmax-inquiry-help-wrap[data-open="true"] .dpmax-inquiry-help-button{background:#d8e4db}
            .dpmax-inquiry-help-tooltip,.dpmax-inquiry-sort-menu{border:1px solid #d8dfd9;background:#fbfcfa;color:#344139;box-shadow:0 6px 16px rgba(39,51,43,.07)!important}
            .dpmax-inquiry-sort-option{color:#405047}
            .dpmax-inquiry-sort-option:hover{background:#edf1ed}
            .dpmax-inquiry-sort-option[aria-checked="true"]{background:#e3ebe5;color:#355744}
            .dpmax-inquiry-card-connected{background:var(--dp-positive-bg)!important;border:0!important;border-bottom:1px solid #d6e2d8!important}
            .dpmax-inquiry-card-unconnected{background:var(--dp-negative-bg)!important;border:0!important;border-bottom:1px solid #e7d8d5!important}
            .dpmax-match-connected{background:#dce9df;color:#345b3e}
            .dpmax-match-unconnected{background:#eddfdc;color:#79453f}
            .dpmax-open-row-positive{background:var(--dp-positive-bg);border-color:#d6e2d8;color:#365b40}
            .dpmax-open-row-negative{background:var(--dp-negative-bg);border-color:#e7d8d5;color:#794740}
            #dpmax-foot{border-top:1px solid var(--dp-line);color:#59665e}
            #dpmax-api-modal{background:var(--dp-bg);color:var(--dp-ink);border:1px solid var(--dp-line)}
            #dpmax-api-modal header,#dpmax-api-status{background:var(--dp-bg);color:var(--dp-ink);border-color:var(--dp-line)}
            #dpmax-api-content{background:var(--dp-bg)}
            .dpmax-api-account{background:var(--dp-surface);border-color:var(--dp-line)}
            .dpmax-api-title{background:#e7ece8;color:#354b3c}
            .dpmax-api-section{border-color:var(--dp-line)}
            .dpmax-api-grid{background:var(--dp-paper);border-color:var(--dp-line)}
            .dpmax-api-grid th{background:#e8ede9!important;color:#3f5547!important;border-color:var(--dp-line)!important}
            .dpmax-api-grid td{background:var(--dp-paper)!important;color:#354139;border-color:var(--dp-line-soft)!important}
            .dpmax-api-grid td:first-child{background:#eff2ef!important;color:#4d5b52!important}
            .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#f4f6f3!important}
            .dpmax-api-grid tbody tr:hover td{background:#eaf0eb!important}
            .dpmax-diff-card{background:var(--dp-surface);border-color:var(--dp-line)}
            .dpmax-diff-card header{background:#e8ede9;border-color:var(--dp-line)}
            .dpmax-diff-stat{background:#e9efea}
            .dpmax-diff-stat strong{color:#354b3c}
            .dpmax-diff-stat span{color:#59665e}
            .dpmax-diff-note{background:#edf1ed;color:#4e5d53}
            #dpmax-api-compare{background:var(--dp-accent-soft);color:#385445}
            #dpmax-api-compare:hover{background:#dce6df}
            #dpmax-panel button:focus-visible,#dpmax-api-modal button:focus-visible{outline:2px solid #49675a;outline-offset:3px}
            #dpmax-panel input:focus-visible{outline:2px solid #49675a;outline-offset:2px}
            .dpmax-inquiry-date-input[aria-invalid="true"]{border:1px solid #a94f45!important;background:#f8ece9!important;color:#783b35!important;box-shadow:none!important}
            #dpmax-launcher{background:#49675a;color:#fff;border:0;box-shadow:none}
            #dpmax-launcher:hover{background:#3e5a4e;box-shadow:none}
            #dpmax-api-modal .dpmax-api-empty{background:#edf1ed;color:#4e5d53}
        
            /* v1.9.60 — medieval adventure palette: parchment, forest, walnut and aged brass */
            #dpmax-panel{
                --dp-bg:#e7dfcf;--dp-surface:#eee6d6;--dp-paper:#f5efdf;--dp-paper-alt:#e9dfcb;
                --dp-line:#d2c4aa;--dp-line-soft:#e3d8c4;--dp-ink:#382f25;--dp-muted:#685b49;
                --dp-accent:#536849;--dp-accent-hover:#43573b;--dp-accent-soft:#e2e8d9;
                --dp-positive:#405d3c;--dp-positive-bg:#e5eadc;
                --dp-warning:#795727;--dp-warning-bg:#f1e6cd;
                --dp-negative:#793f39;--dp-negative-bg:#efe0d9;
                background:var(--dp-bg);color:var(--dp-ink);border-color:var(--dp-line)
            }
            #dpmax-head,#dpmax-tools,#dpmax-counts,#dpmax-tabs,#dpmax-foot{background:var(--dp-bg);border-color:var(--dp-line)}
            #dpmax-summary,#dpmax-list{background:var(--dp-paper);color:var(--dp-muted)}
            #dpmax-head{border-bottom:1px solid var(--dp-line)}
            .dpmax-brand-mark{background:#d9ddca;color:#4e6244}
            .dpmax-brand-name,.dpmax-simple-name,.dpmax-name{color:#382f25}
            .dpmax-brand-name span{color:#806335}
            .dpmax-version{background:#e1d5bd;color:#655239}
            #dpmax-close,#dpmax-api-close{color:#685b49}
            #dpmax-close:hover,#dpmax-api-close:hover{background:#ded2bd;color:#382f25}
            #dpmax-search{background:var(--dp-paper);border:1px solid var(--dp-line);color:var(--dp-ink)}
            #dpmax-search::placeholder{color:#82745f}
            #dpmax-search:focus{border-color:#8b966e;background:var(--dp-paper);outline:2px solid rgba(83,104,73,.18)}
            #dpmax-copy-table,#dpmax-api-table{background:#e4d8bd;color:#604a27;border:0}
            #dpmax-copy-table{background:#536849;color:#fff}
            #dpmax-copy-table:hover{background:#43573b}
            #dpmax-api-table:hover{background:#d9c9a7;color:#4f3d20}
            .dpmax-count-card,.dpmax-count-card:nth-child(1),.dpmax-count-card:nth-child(2),.dpmax-count-card:nth-child(3),.dpmax-count-card:nth-child(4){
                background:var(--dp-surface);border:0;border-radius:10px
            }
            .dpmax-count-value{color:#3f3528}
            .dpmax-count-label,.dpmax-meta,.dpmax-date,.dpmax-field-key{color:#685b49}
            #dpmax-tabs::after{background:var(--dp-line)}
            .dpmax-tab{color:#685b49}
            .dpmax-tab:hover{background:#ded5c4;color:#3f3528}
            .dpmax-tab.dp-active{background:var(--dp-paper);color:#43573b;box-shadow:inset 0 -2px #806335!important}
            .dpmax-simple-card,.dpmax-item{border-color:var(--dp-line-soft)}
            .dpmax-simple-card:hover,.dpmax-item:hover{background:#eee7d8;border-color:var(--dp-line-soft)}
            .dpmax-simple-lines{color:#514638}
            .dpmax-bureau{background:#e6dece;color:#5c503e}
            .dpmax-bottom,.dpmax-field{border-color:var(--dp-line)}
            .dpmax-copy,.dpmax-expand{background:#e2e8d9;color:#43573b}
            .dpmax-copy:hover,.dpmax-expand:hover{background:#d6dfca;color:#354b31}
            .dpmax-copy.dp-copied{background:#e1eadb;color:#405d3c}
            .dpmax-fields,.dpmax-empty{background:#eee6d6;color:#685b49}
            .dpmax-field-value{color:#44392c}
            .dpmax-inquiry-section-title,.dpmax-simple-name.dpmax-section-title{color:#536849}
            .dpmax-inquiry-counts{background:#eee7d8;color:#685b49}
            .dpmax-inquiry-controls{border-color:var(--dp-line)}
            .dpmax-inquiry-cutoff{color:#514638}
            .dpmax-inquiry-date-input{background:var(--dp-paper);border-color:#d2c4aa;color:#382f25}
            .dpmax-inquiry-date-input::placeholder{color:#82745f}
            .dpmax-inquiry-date-input:focus{border-color:#84936f;background:var(--dp-paper)}
            .dpmax-inquiry-date-button,.dpmax-inquiry-date-clear,.dpmax-inquiry-sort-button{background:#e5ddcd;color:#4d6043}
            .dpmax-inquiry-date-button:hover,.dpmax-inquiry-date-clear:hover,.dpmax-inquiry-sort-button:hover{background:#d9e0cf;color:#3c5236}
            .dpmax-inquiry-help-button{background:#e1e7d8;color:#4b6141}
            .dpmax-inquiry-help-button:hover,.dpmax-inquiry-help-button:focus-visible,.dpmax-inquiry-help-wrap[data-open="true"] .dpmax-inquiry-help-button{background:#d2ddc8}
            .dpmax-inquiry-help-tooltip,.dpmax-inquiry-sort-menu{border:1px solid var(--dp-line);background:#f5efdf;color:#44392c;box-shadow:none!important}
            .dpmax-inquiry-sort-option{color:#514638}
            .dpmax-inquiry-sort-option:hover{background:#eee6d6}
            .dpmax-inquiry-sort-option[aria-checked="true"]{background:#e2e8d9;color:#43573b}
            .dpmax-inquiry-card-connected{background:var(--dp-positive-bg)!important;border:0!important;border-bottom:1px solid #d2dcc9!important}
            .dpmax-inquiry-card-unconnected{background:var(--dp-negative-bg)!important;border:0!important;border-bottom:1px solid #e2cfc7!important}
            .dpmax-match-connected{background:#d8e3d1;color:#405d3c}
            .dpmax-match-unconnected{background:#ead6cf;color:#793f39}
            .dpmax-open-row-positive{background:var(--dp-positive-bg);border-color:#d2dcc9;color:#405d3c}
            .dpmax-open-row-negative{background:var(--dp-negative-bg);border-color:#e2cfc7;color:#793f39}
            #dpmax-foot{border-top:1px solid var(--dp-line);color:#685b49}
            #dpmax-api-modal{background:var(--dp-bg);color:var(--dp-ink);border-color:var(--dp-line)}
            #dpmax-api-modal header,#dpmax-api-status{background:var(--dp-bg);border-color:var(--dp-line);color:#514638}
            #dpmax-api-content{background:var(--dp-bg)}
            .dpmax-api-account,.dpmax-diff-card{background:var(--dp-surface);border-color:var(--dp-line)}
            .dpmax-api-title,.dpmax-diff-card header,.dpmax-api-grid th{background:#e4dccb!important;color:#4e5f42!important;border-color:var(--dp-line)!important}
            .dpmax-api-grid{background:var(--dp-paper);border:0}
            .dpmax-api-grid td{background:var(--dp-paper)!important;color:#44392c;border-color:var(--dp-line-soft)!important}
            .dpmax-api-grid td:first-child{background:#eee6d6!important;color:#685b49!important}
            .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#f0e9da!important}
            .dpmax-api-grid tbody tr:hover td{background:#e9e2d2!important}
            .dpmax-diff-stat{background:#e4e8dc;border:0}
            .dpmax-diff-stat strong{color:#43573b}
            .dpmax-diff-stat span,.dpmax-diff-note{color:#685b49}
            .dpmax-diff-note{background:#eee6d6;border:0}
            #dpmax-api-compare{background:#e2e8d9;color:#43573b;border:0}
            #dpmax-api-compare:hover{background:#d6dfca}
            #dpmax-panel button:focus-visible,#dpmax-api-modal button:focus-visible{outline:2px solid #806335;outline-offset:3px}
            #dpmax-panel input:focus-visible{outline:2px solid #806335;outline-offset:1px}
            .dpmax-inquiry-date-input[aria-invalid="true"]{border-color:#a94f45!important;background:#f3e2dc!important;color:#793f39!important;box-shadow:none!important}
            #dpmax-launcher{background:#536849;color:#fff;border:1px solid #43573b;box-shadow:none}
            #dpmax-launcher:hover{background:#43573b;box-shadow:none}
            #dpmax-api-modal .dpmax-api-empty{background:#eee6d6;color:#685b49}

            /* v1.9.64 — 40% deep teal, 20% peach, 20% cream, 20% muted turquoise */
            #dpmax-panel{
                --dp-bg:#335B63;--dp-surface:#FAF0E4;--dp-paper:#FAF0E4;--dp-paper-alt:#f9dfc8;
                --dp-line:rgba(250,240,228,.28);--dp-line-soft:rgba(51,91,99,.16);--dp-ink:#FAF0E4;--dp-muted:#FAF0E4;
                --dp-accent:#F9A86F;--dp-accent-hover:#ef965d;--dp-accent-soft:#5CA299;
                --dp-positive:#335B63;--dp-positive-bg:#5CA299;
                --dp-warning:#704b32;--dp-warning-bg:#f9dfc8;
                --dp-negative:#81483b;--dp-negative-bg:#f3dfd8;
                background:var(--dp-bg);color:var(--dp-ink);border-color:var(--dp-line)
            }
            #dpmax-head,#dpmax-tools,#dpmax-counts,#dpmax-tabs,#dpmax-foot{background:#335B63;border-color:rgba(250,240,228,.28)}
            #dpmax-summary,#dpmax-list{background:#FAF0E4;color:#335B63}
            #dpmax-head{border-bottom:1px solid var(--dp-line)}
            .dpmax-brand-mark{background:#F9A86F;color:#335B63}
            .dpmax-brand-name,.dpmax-simple-name,.dpmax-name{color:#335B63}
            .dpmax-brand-name span{color:#FAF0E4}
            .dpmax-version{background:#5CA299;color:#335B63}
            #dpmax-close,#dpmax-api-close{color:#FAF0E4}
            #dpmax-close:hover,#dpmax-api-close:hover{background:#5CA299;color:#335B63}
            #dpmax-search{background:#FAF0E4;border:1px solid rgba(51,91,99,.25);color:#335B63}
            #dpmax-search::placeholder{color:#55777a}
            #dpmax-search:focus{border-color:#5CA299;background:#FAF0E4;outline:2px solid rgba(92,162,153,.3)}
            #dpmax-copy-table,#dpmax-api-table{background:#F9A86F;color:#335B63;border:0}
            #dpmax-copy-table{background:#F9A86F;color:#335B63}
            #dpmax-copy-table:hover{background:#ef965d}
            #dpmax-api-table:hover{background:#4b9189;color:#FAF0E4}
            .dpmax-count-card,.dpmax-count-card:nth-child(1),.dpmax-count-card:nth-child(2),.dpmax-count-card:nth-child(3),.dpmax-count-card:nth-child(4){
                background:#F9A86F;border:0;border-radius:10px
            }
            .dpmax-count-value{color:#335B63}
            .dpmax-count-label,.dpmax-meta,.dpmax-date,.dpmax-field-key{color:#335B63}
            #dpmax-tabs::after{background:rgba(250,240,228,.3)}
            .dpmax-tab{color:#FAF0E4}
            .dpmax-tab:hover{background:#5CA299;color:#335B63}
            .dpmax-tab.dp-active{background:#FAF0E4;color:#335B63;box-shadow:inset 0 -3px #F9A86F!important}
            .dpmax-simple-card,.dpmax-item{border-color:var(--dp-line-soft)}
            .dpmax-simple-card:hover,.dpmax-item:hover{background:#f9dfc8;border-color:var(--dp-line-soft)}
            .dpmax-simple-lines{color:#335B63}
            .dpmax-bureau{background:#335B63;color:#FAF0E4}
            .dpmax-bottom,.dpmax-field{border-color:var(--dp-line)}
            .dpmax-copy,.dpmax-expand{background:#5CA299;color:#335B63}
            .dpmax-copy:hover,.dpmax-expand:hover{background:#4b9189;color:#FAF0E4}
            .dpmax-copy.dp-copied{background:#5CA299;color:#335B63}
            .dpmax-fields,.dpmax-empty{background:#FAF0E4;color:#335B63}
            .dpmax-field-value{color:#335B63}
            .dpmax-inquiry-section-title,.dpmax-simple-name.dpmax-section-title{color:#335B63}
            .dpmax-inquiry-counts{background:#F9A86F;color:#335B63}
            .dpmax-inquiry-controls{border-color:var(--dp-line)}
            .dpmax-inquiry-cutoff{color:#335B63}
            .dpmax-inquiry-date-input{background:#FAF0E4;border-color:rgba(51,91,99,.35);color:#335B63}
            .dpmax-inquiry-date-input::placeholder{color:#55777a}
            .dpmax-inquiry-date-input:focus{border-color:#335B63;background:#FAF0E4}
            .dpmax-inquiry-date-button,.dpmax-inquiry-date-clear,.dpmax-inquiry-sort-button{background:#5CA299;color:#335B63}
            .dpmax-inquiry-date-button:hover,.dpmax-inquiry-date-clear:hover,.dpmax-inquiry-sort-button:hover{background:#4b9189;color:#FAF0E4}
            .dpmax-inquiry-help-button{background:#5CA299;color:#335B63}
            .dpmax-inquiry-help-button:hover,.dpmax-inquiry-help-button:focus-visible,.dpmax-inquiry-help-wrap[data-open="true"] .dpmax-inquiry-help-button{background:#4b9189;color:#FAF0E4}
            .dpmax-inquiry-help-tooltip,.dpmax-inquiry-sort-menu{border:1px solid var(--dp-line);background:#FAF0E4;color:#335B63;box-shadow:none!important}
            .dpmax-inquiry-sort-option{color:#335B63}
            .dpmax-inquiry-sort-option:hover{background:#f9dfc8}
            .dpmax-inquiry-sort-option[aria-checked="true"]{background:#5CA299;color:#335B63}
            .dpmax-inquiry-card-connected{background:#5CA299!important;border:0!important;border-bottom:1px solid rgba(51,91,99,.22)!important}
            .dpmax-inquiry-card-unconnected{background:var(--dp-negative-bg)!important;border:0!important;border-bottom:1px solid #e7cfc7!important}
            .dpmax-match-connected{background:#335B63;color:#FAF0E4}
            .dpmax-match-unconnected{background:#e9d5ca;color:#81483b}
            .dpmax-open-row-positive{background:#5CA299;border-color:rgba(51,91,99,.22);color:#335B63}
            .dpmax-open-row-negative{background:var(--dp-negative-bg);border-color:#e7cfc7;color:#81483b}
            #dpmax-foot{border-top:1px solid var(--dp-line);color:#FAF0E4}
            #dpmax-api-modal{background:#335B63;color:#FAF0E4;border-color:var(--dp-line)}
            #dpmax-api-modal header,#dpmax-api-status{background:#274950;border-color:var(--dp-line);color:#FAF0E4}
            #dpmax-api-content{background:#335B63}
            .dpmax-api-account,.dpmax-diff-card{background:#5CA299;border-color:var(--dp-line)}
            .dpmax-api-title,.dpmax-diff-card header,.dpmax-api-grid th{background:#274950!important;color:#FAF0E4!important;border-color:var(--dp-line)!important}
            .dpmax-api-grid{background:#FAF0E4;border:0}
            .dpmax-api-grid td{background:#FAF0E4!important;color:#335B63;border-color:var(--dp-line-soft)!important}
            .dpmax-api-grid td:first-child{background:#5CA299!important;color:#335B63!important}
            .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#f9dfc8!important}
            .dpmax-api-grid tbody tr:hover td{background:#f5d0b2!important}
            .dpmax-diff-stat{background:#F9A86F;border:0}
            .dpmax-diff-stat strong{color:#335B63}
            .dpmax-diff-stat span,.dpmax-diff-note{color:#335B63}
            .dpmax-diff-note{background:#FAF0E4;border:0}
            #dpmax-api-compare{background:#F9A86F;color:#335B63;border:0}
            #dpmax-api-compare:hover{background:#ef965d}
            #dpmax-panel button:focus-visible,#dpmax-api-modal button:focus-visible{outline:2px solid #F9A86F;outline-offset:3px}
            #dpmax-panel input:focus-visible{outline:2px solid #5CA299;outline-offset:1px}
            .dpmax-inquiry-date-input[aria-invalid="true"]{border-color:#a94f45!important;background:#f3e2dc!important;color:#793f39!important;box-shadow:none!important}
            #dpmax-launcher{background:#335B63;color:#FAF0E4;border:1px solid #274950;box-shadow:none}
            #dpmax-launcher:hover{background:#274950;box-shadow:none}
            /* Keep the launcher above the backdrop and page overlays. */
            #dpmax-launcher{position:fixed!important;display:flex!important;visibility:visible!important;opacity:1!important;pointer-events:auto!important;z-index:2147483647!important;right:22px!important;bottom:22px!important;left:auto!important;top:auto!important;min-width:76px!important;min-height:44px!important}
            #dpmax-api-modal .dpmax-api-empty{background:#FAF0E4;color:#335B63}

            /* v1.9.70 — warm forest / walnut dark theme; keep every primary surface dark. */
            #dpmax-panel{
                --dp-bg:#202923;--dp-surface:#2b372f;--dp-paper:#303d34;--dp-paper-alt:#39483d;
                --dp-line:#4b5b4d;--dp-line-soft:#405044;--dp-ink:#eee7d9;--dp-muted:#b9b29f;
                --dp-accent:#c58b5a;--dp-accent-hover:#d49b69;--dp-accent-soft:#465b4b;
                --dp-positive:#91aa8e;--dp-positive-bg:#30483a;
                --dp-warning:#d2ad70;--dp-warning-bg:#493d2d;
                --dp-negative:#d18b83;--dp-negative-bg:#493337;
                background:var(--dp-bg);color:var(--dp-ink);border-color:var(--dp-line)
            }
            #dpmax-head,#dpmax-tools,#dpmax-counts,#dpmax-tabs,#dpmax-foot{background:#26332b;border-color:var(--dp-line);color:var(--dp-ink)}
            #dpmax-summary,#dpmax-list{background:#202923;color:var(--dp-muted)}
            #dpmax-head{border-bottom:1px solid var(--dp-line)}
            .dpmax-brand-mark{background:#c58b5a;color:#202923}
            .dpmax-brand-name,.dpmax-simple-name,.dpmax-name{color:#eee7d9}
            .dpmax-brand-name span{color:#c9a77c}
            .dpmax-version{background:#405447;color:#e8e2d5}
            #dpmax-close,#dpmax-api-close{color:#e8e2d5}
            #dpmax-close:hover,#dpmax-api-close:hover{background:#405447;color:#fff}
            #dpmax-search{background:#1b241e;border:1px solid #526253;color:#eee7d9}
            #dpmax-search::placeholder{color:#9fa995}
            #dpmax-search:focus{border-color:#91aa8e;background:#1b241e;outline:2px solid rgba(145,170,142,.22)}
            #dpmax-copy-table,#dpmax-api-table{background:#c58b5a;color:#202923;border:0}
            #dpmax-copy-table:hover,#dpmax-api-table:hover{background:#d49b69;color:#202923}
            .dpmax-count-card,.dpmax-count-card:nth-child(1),.dpmax-count-card:nth-child(2),.dpmax-count-card:nth-child(3),.dpmax-count-card:nth-child(4){
                background:#344238;border:1px solid #4b5b4d;border-radius:9px
            }
            .dpmax-count-value{color:#f1e9da}
            .dpmax-count-label,.dpmax-meta,.dpmax-date,.dpmax-field-key{color:#b9b29f}
            #dpmax-tabs::after{background:#4b5b4d}
            .dpmax-tab{color:#c3bdad;background:#2b372f;border-color:#4b5b4d}
            .dpmax-tab:hover{background:#405447;color:#f1e9da}
            .dpmax-tab.dp-active{background:#202923;color:#f1e9da;border-color:#647763;box-shadow:inset 0 -3px #c58b5a!important}
            .dpmax-simple-card,.dpmax-item{background:#2b372f;border:1px solid #405044}
            .dpmax-simple-card:hover,.dpmax-item:hover{background:#344238;border-color:#536653}
            .dpmax-simple-lines{color:#ded8ca}
            .dpmax-bureau{background:#405447;color:#e8e2d5}
            .dpmax-bottom,.dpmax-field{border-color:#405044}
            .dpmax-copy,.dpmax-expand{background:#465b4b;color:#e8e2d5;border:1px solid #5a705b}
            .dpmax-copy:hover,.dpmax-expand:hover{background:#536b57;color:#fff}
            .dpmax-copy.dp-copied{background:#405b46;color:#d8ead5}
            .dpmax-fields,.dpmax-empty{background:#26332b;color:#b9b29f}
            .dpmax-field-value{color:#e8e2d5}
            .dpmax-inquiry-section-title,.dpmax-simple-name.dpmax-section-title{color:#d8c7a9}
            .dpmax-inquiry-counts{background:#344238;color:#d9d1c0}
            .dpmax-inquiry-controls{background:#26332b;border-color:#465748}
            .dpmax-inquiry-cutoff{color:#ded8ca}
            .dpmax-inquiry-date-input{background:#1b241e;border-color:#526253;color:#eee7d9}
            .dpmax-inquiry-date-input::placeholder{color:#9fa995}
            .dpmax-inquiry-date-input:focus{border-color:#91aa8e;background:#1b241e}
            .dpmax-inquiry-date-input[aria-invalid="true"]{border-color:#d77f78!important;background:#38272a!important;color:#f0c5bf!important;box-shadow:0 0 0 2px rgba(215,127,120,.18)!important}
            .dpmax-inquiry-date-button,.dpmax-inquiry-date-clear,.dpmax-inquiry-sort-button{background:#39483d;color:#e8e2d5;border:1px solid #536653}
            .dpmax-inquiry-date-button:hover,.dpmax-inquiry-date-clear:hover,.dpmax-inquiry-sort-button:hover{background:#465b4b;color:#fff}
            .dpmax-inquiry-help-button{background:#405447;color:#eee7d9;border-color:#647763}
            .dpmax-inquiry-help-button:hover,.dpmax-inquiry-help-button:focus-visible,.dpmax-inquiry-help-wrap[data-open="true"] .dpmax-inquiry-help-button{background:#536b57;color:#fff}
            .dpmax-inquiry-help-tooltip,.dpmax-inquiry-sort-menu{border:1px solid #536653;background:#2b372f;color:#eee7d9;box-shadow:0 8px 24px rgba(0,0,0,.32)!important}
            .dpmax-inquiry-sort-option{color:#e8e2d5}
            .dpmax-inquiry-sort-option:hover{background:#405447}
            .dpmax-inquiry-sort-option[aria-checked="true"]{background:#405b46;color:#d8ead5}
            .dpmax-inquiry-card-connected{background:#30483a!important;border:1px solid #526b54!important}
            .dpmax-inquiry-card-unconnected{background:#493337!important;border:1px solid #79504f!important}
            .dpmax-match-connected{background:#49664d;color:#e0efdc}
            .dpmax-match-unconnected{background:#70464a;color:#f4d8d2}
            .dpmax-open-row-positive{background:#30483a;border-color:#526b54;color:#d8ead5}
            .dpmax-open-row-negative{background:#493337;border-color:#79504f;color:#f0d0ca}
            #dpmax-foot{border-top:1px solid #405044;color:#aaa995}
            #dpmax-api-modal{background:#202923;color:#eee7d9;border-color:#4b5b4d}
            #dpmax-api-modal header,#dpmax-api-status{background:#26332b;border-color:#4b5b4d;color:#e8e2d5}
            #dpmax-api-content{background:#202923}
            .dpmax-api-account,.dpmax-diff-card{background:#2b372f;border-color:#4b5b4d}
            .dpmax-api-title,.dpmax-diff-card header,.dpmax-api-grid th{background:#39483d!important;color:#eee7d9!important;border-color:#4b5b4d!important}
            .dpmax-api-grid{background:#2b372f;border:1px solid #405044}
            .dpmax-api-grid td{background:#2b372f!important;color:#e8e2d5;border-color:#405044!important}
            .dpmax-api-grid td:first-child{background:#344238!important;color:#d8cbb4!important}
            .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#303d34!important}
            .dpmax-api-grid tbody tr:hover td{background:#3a493e!important}
            .dpmax-diff-stat{background:#344238;border:1px solid #4b5b4d}
            .dpmax-diff-stat strong{color:#eee7d9}
            .dpmax-diff-stat span,.dpmax-diff-note{color:#b9b29f}
            .dpmax-diff-note{background:#2b372f;border:1px solid #405044}
            #dpmax-api-compare{background:#465b4b;color:#eee7d9;border:1px solid #5a705b}
            #dpmax-api-compare:hover{background:#536b57}
            #dpmax-panel button:focus-visible,#dpmax-api-modal button:focus-visible{outline:2px solid #d4a16f;outline-offset:3px}
            #dpmax-panel input:focus-visible{outline:2px solid #91aa8e;outline-offset:2px}
            #dpmax-launcher{background:#26332b;color:#f1e9da;border:1px solid #c58b5a;box-shadow:0 5px 18px rgba(0,0,0,.32)}
            #dpmax-launcher:hover{background:#344238;border-color:#d49b69;box-shadow:0 7px 22px rgba(0,0,0,.4)}
            #dpmax-api-modal .dpmax-api-empty{background:#2b372f;color:#b9b29f}
            @media(prefers-reduced-motion:reduce){#dpmax-launcher{animation:none}}


            /* User-selectable theme overrides. Dark is the default; light is opt-in. */
            #dpmax-panel[data-theme="light"]{
                --dp-bg:#f4f0e8;--dp-surface:#fffaf1;--dp-paper:#fffaf1;--dp-paper-alt:#eee7db;
                --dp-line:#d9d0c2;--dp-line-soft:#e7dfd3;--dp-ink:#343b35;--dp-muted:#6d756d;
                background:var(--dp-bg);color:var(--dp-ink);border-color:var(--dp-line)
            }
            #dpmax-panel[data-theme="light"] #dpmax-head,
            #dpmax-panel[data-theme="light"] #dpmax-tools,
            #dpmax-panel[data-theme="light"] #dpmax-counts,
            #dpmax-panel[data-theme="light"] #dpmax-tabs,
            #dpmax-panel[data-theme="light"] #dpmax-foot{background:#eae5da;border-color:var(--dp-line);color:var(--dp-ink)}
            #dpmax-panel[data-theme="light"] #dpmax-summary,
            #dpmax-panel[data-theme="light"] #dpmax-list{background:#f4f0e8;color:#6d756d}
            #dpmax-panel[data-theme="light"] .dpmax-brand-mark{background:#d8e0d2;color:#405443}
            #dpmax-panel[data-theme="light"] .dpmax-brand-name,
            #dpmax-panel[data-theme="light"] .dpmax-simple-name,
            #dpmax-panel[data-theme="light"] .dpmax-name{color:#343b35}
            #dpmax-panel[data-theme="light"] .dpmax-brand-name span{color:#9b704b}
            #dpmax-panel[data-theme="light"] .dpmax-version{background:#dce5d9;color:#405443}
            #dpmax-panel[data-theme="light"] #dpmax-close{color:#4c584d}
            #dpmax-panel[data-theme="light"] #dpmax-close:hover{background:#dce5d9}
            #dpmax-panel[data-theme="light"] #dpmax-search{background:#fffaf1;border-color:#d9d0c2;color:#343b35}
            #dpmax-panel[data-theme="light"] #dpmax-search::placeholder{color:#85877e}
            #dpmax-panel[data-theme="light"] #dpmax-search:focus{border-color:#829783;outline:2px solid rgba(130,151,131,.2)}
            #dpmax-panel[data-theme="light"] #dpmax-copy-table,
            #dpmax-panel[data-theme="light"] #dpmax-api-table{background:#536d59;color:#fff}
            #dpmax-panel[data-theme="light"] #dpmax-copy-table:hover,
            #dpmax-panel[data-theme="light"] #dpmax-api-table:hover{background:#425b48}
            #dpmax-panel[data-theme="light"] .dpmax-count-card{background:#e6e9df;border:1px solid #d4dbce}
            #dpmax-panel[data-theme="light"] .dpmax-count-value{color:#343b35}
            #dpmax-panel[data-theme="light"] .dpmax-count-label,
            #dpmax-panel[data-theme="light"] .dpmax-meta,
            #dpmax-panel[data-theme="light"] .dpmax-date,
            #dpmax-panel[data-theme="light"] .dpmax-field-key{color:#697268}
            #dpmax-panel[data-theme="light"] #dpmax-tabs::after{background:#d9d0c2}
            #dpmax-panel[data-theme="light"] .dpmax-tab{background:#eae5da;color:#626c62;border-color:#d9d0c2}
            #dpmax-panel[data-theme="light"] .dpmax-tab:hover{background:#dce5d9;color:#405443}
            #dpmax-panel[data-theme="light"] .dpmax-tab.dp-active{background:#fffaf1;color:#405443;border-color:#d9d0c2;box-shadow:inset 0 -3px #bd8a5a!important}
            #dpmax-panel[data-theme="light"] .dpmax-simple-card,
            #dpmax-panel[data-theme="light"] .dpmax-item{background:#fffaf1;border-color:#e1d9cc}
            #dpmax-panel[data-theme="light"] .dpmax-simple-card:hover,
            #dpmax-panel[data-theme="light"] .dpmax-item:hover{background:#f0eadf}
            #dpmax-panel[data-theme="light"] .dpmax-simple-lines{color:#485249}
            #dpmax-panel[data-theme="light"] .dpmax-bureau{background:#e3e9df;color:#405443}
            #dpmax-panel[data-theme="light"] .dpmax-fields,
            #dpmax-panel[data-theme="light"] .dpmax-empty{background:#eee9df;color:#697268}
            #dpmax-panel[data-theme="light"] .dpmax-field-value{color:#343b35}
            #dpmax-panel[data-theme="light"] .dpmax-copy,
            #dpmax-panel[data-theme="light"] .dpmax-expand{background:#e1e9df;color:#405443;border:1px solid #cbd7c9}
            #dpmax-panel[data-theme="light"] .dpmax-copy:hover,
            #dpmax-panel[data-theme="light"] .dpmax-expand:hover{background:#d3dfd1}
            #dpmax-panel[data-theme="light"] .dpmax-copy.dp-copied{background:#dce9d8;color:#355b3e}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-section-title,
            #dpmax-panel[data-theme="light"] .dpmax-simple-name.dpmax-section-title{color:#536d59}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-counts{background:#e6e9df;color:#697268}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-controls{background:#eee9df;border-color:#d9d0c2}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-cutoff{color:#485249}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-input{background:#fffaf1;border-color:#d2cabb;color:#343b35}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-input::placeholder{color:#85877e}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-button,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-clear,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-button,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-help-button{background:#e1e9df;color:#405443;border-color:#cbd7c9}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-button:hover,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-clear:hover,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-button:hover,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-help-button:hover{background:#d3dfd1}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-help-tooltip,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-menu{background:#fffaf1;color:#343b35;border-color:#d9d0c2;box-shadow:0 8px 20px rgba(40,45,38,.12)!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-option{color:#485249}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-option:hover{background:#eee9df}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-option[aria-checked="true"]{background:#e1e9df;color:#405443}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-card-connected{background:#e3eee3!important;border:1px solid #cbdcc9!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-card-unconnected{background:#f2e4e1!important;border:1px solid #e2c9c3!important}
            #dpmax-panel[data-theme="light"] .dpmax-match-connected{background:#d3e4d1;color:#355b3e}
            #dpmax-panel[data-theme="light"] .dpmax-match-unconnected{background:#ecd8d3;color:#794b45}
            #dpmax-panel[data-theme="light"] .dpmax-open-row-positive{background:#e3eee3;border-color:#cbdcc9;color:#355b3e}
            #dpmax-panel[data-theme="light"] .dpmax-open-row-negative{background:#f2e4e1;border-color:#e2c9c3;color:#794b45}
            #dpmax-panel[data-theme="light"] #dpmax-foot{color:#737b70}
            #dpmax-panel[data-theme="light"] button:focus-visible,
            #dpmax-panel[data-theme="light"] input:focus-visible{outline-color:#829783}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-input[aria-invalid="true"]{border-color:#b6534b!important;background:#f8e9e6!important;color:#793b36!important}
            #dpmax-api-modal[data-theme="light"]{background:#f4f0e8;color:#343b35;border-color:#d9d0c2}
            #dpmax-api-modal[data-theme="light"] header,
            #dpmax-api-modal[data-theme="light"] #dpmax-api-status{background:#eae5da;color:#485249;border-color:#d9d0c2}
            #dpmax-api-modal[data-theme="light"] #dpmax-api-content{background:#f4f0e8}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-account,
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-card{background:#fffaf1;border-color:#d9d0c2}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-title,
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-card header,
            #dpmax-api-modal[data-theme="light"] .dpmax-api-grid th{background:#e3e9df!important;color:#405443!important;border-color:#d9d0c2!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-grid td{background:#fffaf1!important;color:#343b35;border-color:#e7dfd3!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-grid td:first-child{background:#eee9df!important;color:#59665a!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#f5f0e7!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-grid tbody tr:hover td{background:#eaeedf!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-stat{background:#e6e9df;border-color:#d4dbce}
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-stat strong{color:#343b35}
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-stat span,
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-note{color:#697268}
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-note{background:#eee9df;border-color:#d9d0c2}
            #dpmax-api-modal[data-theme="light"] #dpmax-api-compare{background:#e1e9df;color:#405443;border-color:#cbd7c9}
            #dpmax-api-modal[data-theme="light"] #dpmax-api-close{color:#4c584d}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-empty{background:#eee9df;color:#697268}
            #dpmax-launcher[data-theme="light"]{background:#536d59;color:#fff;border-color:#425b48}
            #dpmax-settings-button{padding:6px 10px;border:1px solid #526253;border-radius:7px;background:#344238;color:#eee7d9;font:600 11px system-ui;cursor:pointer}
            #dpmax-settings-button:hover{background:#465b4b}
            #dpmax-settings-popover{position:absolute;z-index:50;right:48px;top:54px;display:none;min-width:190px;padding:12px;background:#2b372f;border:1px solid #536653;border-radius:9px;color:#eee7d9}
            #dpmax-settings-popover.dp-visible{display:block}
            #dpmax-settings-popover strong{display:block;margin-bottom:10px;font-size:12px}
            #dpmax-settings-popover .dpmax-theme-choice{display:flex;gap:7px}
            #dpmax-settings-popover button{flex:1;padding:7px 9px;border:1px solid #536653;border-radius:6px;background:#344238;color:#eee7d9;font:600 11px system-ui;cursor:pointer}
            #dpmax-settings-popover button[aria-pressed="true"]{background:#c58b5a;border-color:#c58b5a;color:#202923}
            #dpmax-panel[data-theme="light"] #dpmax-settings-button{background:#e1e9df;color:#405443;border-color:#cbd7c9}
            #dpmax-panel[data-theme="light"] #dpmax-settings-popover{background:#fffaf1;color:#343b35;border-color:#d9d0c2}
            #dpmax-panel[data-theme="light"] #dpmax-settings-popover button{background:#e1e9df;color:#405443;border-color:#cbd7c9}
            #dpmax-panel[data-theme="light"] #dpmax-settings-popover button[aria-pressed="true"]{background:#536d59;color:#fff;border-color:#536d59}

            /* v1.9.70 — neutral monochrome dark theme and clean white/blue light theme. */
            #dpmax-panel{
                --dp-bg:#111315;--dp-surface:#1a1d20;--dp-paper:#202428;--dp-paper-alt:#272c31;
                --dp-line:#363c42;--dp-line-soft:#2b3035;--dp-ink:#e7e9ec;--dp-muted:#a0a7af;
                --dp-accent:#aeb5bd;--dp-accent-hover:#c4cbd2;--dp-accent-soft:#30363c;
                --dp-positive:#a7c5ad;--dp-positive-bg:#202b24;
                --dp-warning:#d7c18b;--dp-warning-bg:#302b20;
                --dp-negative:#d9a2a2;--dp-negative-bg:#302326;
                background:var(--dp-bg)!important;color:var(--dp-ink)!important;border-color:var(--dp-line)!important
            }
            #dpmax-panel #dpmax-head,#dpmax-panel #dpmax-tools,#dpmax-panel #dpmax-counts,#dpmax-panel #dpmax-tabs,#dpmax-panel #dpmax-foot{background:#191c1f!important;border-color:#363c42!important;color:#e7e9ec!important}
            #dpmax-panel #dpmax-summary,#dpmax-panel #dpmax-list{background:#111315!important;color:#a0a7af!important}
            #dpmax-panel .dpmax-brand-mark{background:#d1d5db!important;color:#171a1d!important}
            #dpmax-panel .dpmax-brand-name,#dpmax-panel .dpmax-simple-name,#dpmax-panel .dpmax-name{color:#e7e9ec!important}
            #dpmax-panel .dpmax-brand-name span{color:#aeb5bd!important}
            #dpmax-panel .dpmax-version{background:#30363c!important;color:#d8dde3!important}
            #dpmax-panel #dpmax-close{color:#d8dde3!important}
            #dpmax-panel #dpmax-close:hover{background:#30363c!important;color:#fff!important}
            #dpmax-panel #dpmax-search,#dpmax-panel .dpmax-inquiry-date-input{background:#15181b!important;border:1px solid #41484f!important;color:#e7e9ec!important}
            #dpmax-panel #dpmax-search::placeholder,#dpmax-panel .dpmax-inquiry-date-input::placeholder{color:#858d96!important}
            #dpmax-panel #dpmax-search:focus,#dpmax-panel .dpmax-inquiry-date-input:focus{border-color:#9ca3af!important;outline:2px solid #9ca3af33!important}
            #dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table{background:#d1d5db!important;color:#171a1d!important;border:1px solid #d1d5db!important}
            #dpmax-panel #dpmax-copy-table:hover,#dpmax-panel #dpmax-api-table:hover{background:#f3f4f6!important}
            #dpmax-panel .dpmax-count-card{background:#202428!important;border:1px solid #363c42!important}
            #dpmax-panel .dpmax-count-value{color:#f3f4f6!important}
            #dpmax-panel .dpmax-count-label,#dpmax-panel .dpmax-meta,#dpmax-panel .dpmax-date,#dpmax-panel .dpmax-field-key{color:#a0a7af!important}
            #dpmax-panel #dpmax-tabs::after{background:#363c42!important}
            #dpmax-panel .dpmax-tab{color:#b7bec6!important;background:#1a1d20!important;border-color:#363c42!important}
            #dpmax-panel .dpmax-tab:hover{background:#2a3036!important;color:#fff!important}
            #dpmax-panel .dpmax-tab.dp-active{background:#111315!important;color:#fff!important;border-color:#505860!important;box-shadow:inset 0 -3px #c3c9d0!important}
            #dpmax-panel .dpmax-simple-card,#dpmax-panel .dpmax-item{background:#1c2024!important;border:1px solid #30363c!important}
            #dpmax-panel .dpmax-simple-card:hover,#dpmax-panel .dpmax-item:hover{background:#252a2f!important;border-color:#4a525a!important}
            #dpmax-panel .dpmax-simple-lines{color:#c4c9cf!important}
            #dpmax-panel .dpmax-bureau{background:#30363c!important;color:#e1e5e9!important}
            #dpmax-panel .dpmax-bottom,#dpmax-panel .dpmax-field{border-color:#30363c!important}
            #dpmax-panel .dpmax-copy,#dpmax-panel .dpmax-expand,#dpmax-panel .dpmax-inquiry-date-button,#dpmax-panel .dpmax-inquiry-date-clear,#dpmax-panel .dpmax-inquiry-sort-button,#dpmax-panel .dpmax-inquiry-help-button{background:#2a3036!important;color:#e1e5e9!important;border:1px solid #454d55!important}
            #dpmax-panel .dpmax-copy:hover,#dpmax-panel .dpmax-expand:hover,#dpmax-panel .dpmax-inquiry-date-button:hover,#dpmax-panel .dpmax-inquiry-date-clear:hover,#dpmax-panel .dpmax-inquiry-sort-button:hover,#dpmax-panel .dpmax-inquiry-help-button:hover{background:#394149!important;color:#fff!important}
            #dpmax-panel .dpmax-copy.dp-copied{background:#26352b!important;color:#c6e2cd!important}
            #dpmax-panel .dpmax-fields,#dpmax-panel .dpmax-empty{background:#191c1f!important;color:#a0a7af!important}
            #dpmax-panel .dpmax-field-value{color:#e1e5e9!important}
            #dpmax-panel .dpmax-inquiry-section-title,#dpmax-panel .dpmax-simple-name.dpmax-section-title{color:#d1d5db!important}
            #dpmax-panel .dpmax-inquiry-counts{background:#202428!important;color:#c4c9cf!important}
            #dpmax-panel .dpmax-inquiry-controls{background:#191c1f!important;border-color:#363c42!important}
            #dpmax-panel .dpmax-inquiry-cutoff{color:#c4c9cf!important}
            #dpmax-panel .dpmax-inquiry-help-tooltip,#dpmax-panel .dpmax-inquiry-sort-menu{border:1px solid #454d55!important;background:#202428!important;color:#e7e9ec!important}
            #dpmax-panel .dpmax-inquiry-sort-option{color:#d8dde3!important}
            #dpmax-panel .dpmax-inquiry-sort-option:hover{background:#30363c!important}
            #dpmax-panel .dpmax-inquiry-sort-option[aria-checked="true"]{background:#394149!important;color:#fff!important}
            #dpmax-panel .dpmax-inquiry-card-connected,#dpmax-panel .dpmax-open-row-positive{background:#202b24!important;border:1px solid #405a48!important;color:#c6e2cd!important}
            #dpmax-panel .dpmax-inquiry-card-unconnected,#dpmax-panel .dpmax-open-row-negative{background:#302326!important;border:1px solid #684247!important;color:#f0caca!important}
            #dpmax-panel .dpmax-match-connected{background:#304b39!important;color:#d7eadb!important}
            #dpmax-panel .dpmax-match-unconnected{background:#553238!important;color:#f4d9dc!important}
            #dpmax-panel #dpmax-foot{color:#929aa3!important}
            #dpmax-panel button:focus-visible,#dpmax-api-modal button:focus-visible{outline:2px solid #9ca3af!important;outline-offset:3px}
            #dpmax-panel .dpmax-inquiry-date-input[aria-invalid="true"]{border-color:#d77f86!important;background:#302326!important;color:#f0caca!important}
            #dpmax-api-modal{background:#111315!important;color:#e7e9ec!important;border-color:#363c42!important}
            #dpmax-api-modal header,#dpmax-api-modal #dpmax-api-status{background:#191c1f!important;border-color:#363c42!important;color:#d8dde3!important}
            #dpmax-api-modal #dpmax-api-content{background:#111315!important}
            #dpmax-api-modal .dpmax-api-account,#dpmax-api-modal .dpmax-diff-card{background:#1c2024!important;border-color:#363c42!important}
            #dpmax-api-modal .dpmax-api-title,#dpmax-api-modal .dpmax-diff-card header,#dpmax-api-modal .dpmax-api-grid th{background:#2a3036!important;color:#e7e9ec!important;border-color:#454d55!important}
            #dpmax-api-modal .dpmax-api-grid td{background:#1c2024!important;color:#d8dde3!important;border-color:#30363c!important}
            #dpmax-api-modal .dpmax-api-grid td:first-child{background:#252a2f!important;color:#e1e5e9!important}
            #dpmax-api-modal .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#202428!important}
            #dpmax-api-modal .dpmax-api-grid tbody tr:hover td{background:#30363c!important}
            #dpmax-api-modal .dpmax-diff-stat{background:#202428!important;border-color:#363c42!important}
            #dpmax-api-modal .dpmax-diff-stat strong{color:#e7e9ec!important}
            #dpmax-api-modal .dpmax-diff-stat span,#dpmax-api-modal .dpmax-diff-note{color:#a0a7af!important}
            #dpmax-api-modal .dpmax-diff-note{background:#1c2024!important;border-color:#363c42!important}
            #dpmax-api-modal #dpmax-api-compare{background:#30363c!important;color:#e7e9ec!important;border-color:#505860!important}
            #dpmax-api-modal #dpmax-api-close{color:#d8dde3!important}
            #dpmax-api-modal .dpmax-api-empty{background:#202428!important;color:#a0a7af!important}
            #dpmax-launcher[data-theme="dark"]{background:#191c1f!important;color:#f3f4f6!important;border:1px solid #59616a!important;box-shadow:none!important}
            #dpmax-launcher[data-theme="dark"]:hover{background:#30363c!important}
            #dpmax-settings-button{background:#2a3036!important;color:#e7e9ec!important;border:1px solid #454d55!important}
            #dpmax-settings-button:hover{background:#394149!important}
            #dpmax-settings-popover{background:#202428!important;color:#e7e9ec!important;border:1px solid #454d55!important}
            #dpmax-settings-popover button{background:#2a3036!important;color:#e7e9ec!important;border:1px solid #454d55!important}
            #dpmax-settings-popover button[aria-pressed="true"]{background:#d1d5db!important;color:#171a1d!important;border-color:#d1d5db!important}

            /* Light: white surfaces, restrained blue controls and selection states. */
            #dpmax-panel[data-theme="light"]{
                --dp-bg:#f7faff;--dp-surface:#ffffff;--dp-paper:#ffffff;--dp-paper-alt:#edf4ff;
                --dp-line:#d6e2f1;--dp-line-soft:#e5edf7;--dp-ink:#1e293b;--dp-muted:#64748b;
                --dp-accent:#2563eb;--dp-accent-hover:#1d4ed8;--dp-accent-soft:#dbeafe;
                background:#f7faff!important;color:#1e293b!important;border-color:#d6e2f1!important
            }
            #dpmax-panel[data-theme="light"] #dpmax-head,#dpmax-panel[data-theme="light"] #dpmax-tools,#dpmax-panel[data-theme="light"] #dpmax-counts,#dpmax-panel[data-theme="light"] #dpmax-tabs,#dpmax-panel[data-theme="light"] #dpmax-foot{background:#ffffff!important;border-color:#d6e2f1!important;color:#1e293b!important}
            #dpmax-panel[data-theme="light"] #dpmax-summary,#dpmax-panel[data-theme="light"] #dpmax-list{background:#f7faff!important;color:#64748b!important}
            #dpmax-panel[data-theme="light"] .dpmax-brand-mark{background:#2563eb!important;color:#fff!important}
            #dpmax-panel[data-theme="light"] .dpmax-brand-name,#dpmax-panel[data-theme="light"] .dpmax-simple-name,#dpmax-panel[data-theme="light"] .dpmax-name{color:#1e293b!important}
            #dpmax-panel[data-theme="light"] .dpmax-brand-name span{color:#2563eb!important}
            #dpmax-panel[data-theme="light"] .dpmax-version{background:#dbeafe!important;color:#1d4ed8!important}
            #dpmax-panel[data-theme="light"] #dpmax-close{color:#475569!important}
            #dpmax-panel[data-theme="light"] #dpmax-close:hover{background:#eff6ff!important;color:#1d4ed8!important}
            #dpmax-panel[data-theme="light"] #dpmax-search,#dpmax-panel[data-theme="light"] .dpmax-inquiry-date-input{background:#fff!important;border-color:#cbd5e1!important;color:#1e293b!important}
            #dpmax-panel[data-theme="light"] #dpmax-search::placeholder,#dpmax-panel[data-theme="light"] .dpmax-inquiry-date-input::placeholder{color:#94a3b8!important}
            #dpmax-panel[data-theme="light"] #dpmax-search:focus,#dpmax-panel[data-theme="light"] .dpmax-inquiry-date-input:focus{border-color:#3b82f6!important;outline:2px solid #3b82f633!important}
            #dpmax-panel[data-theme="light"] #dpmax-copy-table,#dpmax-panel[data-theme="light"] #dpmax-api-table{background:#2563eb!important;color:#fff!important;border-color:#2563eb!important}
            #dpmax-panel[data-theme="light"] #dpmax-copy-table:hover,#dpmax-panel[data-theme="light"] #dpmax-api-table:hover{background:#1d4ed8!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-card{background:#fff!important;border:1px solid #d6e2f1!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-value{color:#1e293b!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-label,#dpmax-panel[data-theme="light"] .dpmax-meta,#dpmax-panel[data-theme="light"] .dpmax-date,#dpmax-panel[data-theme="light"] .dpmax-field-key{color:#64748b!important}
            #dpmax-panel[data-theme="light"] #dpmax-tabs::after{background:#d6e2f1!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab{background:#f1f5f9!important;color:#475569!important;border-color:#d6e2f1!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab:hover{background:#dbeafe!important;color:#1d4ed8!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab.dp-active{background:#fff!important;color:#1d4ed8!important;border-color:#bfdbfe!important;box-shadow:inset 0 -3px #2563eb!important}
            #dpmax-panel[data-theme="light"] .dpmax-simple-card,#dpmax-panel[data-theme="light"] .dpmax-item{background:#fff!important;border:1px solid #e2e8f0!important}
            #dpmax-panel[data-theme="light"] .dpmax-simple-card:hover,#dpmax-panel[data-theme="light"] .dpmax-item:hover{background:#f1f7ff!important;border-color:#bfdbfe!important}
            #dpmax-panel[data-theme="light"] .dpmax-simple-lines{color:#475569!important}
            #dpmax-panel[data-theme="light"] .dpmax-bureau{background:#dbeafe!important;color:#1d4ed8!important}
            #dpmax-panel[data-theme="light"] .dpmax-bottom,#dpmax-panel[data-theme="light"] .dpmax-field{border-color:#e2e8f0!important}
            #dpmax-panel[data-theme="light"] .dpmax-copy,#dpmax-panel[data-theme="light"] .dpmax-expand,#dpmax-panel[data-theme="light"] .dpmax-inquiry-date-button,#dpmax-panel[data-theme="light"] .dpmax-inquiry-date-clear,#dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-button,#dpmax-panel[data-theme="light"] .dpmax-inquiry-help-button{background:#eff6ff!important;color:#1d4ed8!important;border:1px solid #bfdbfe!important}
            #dpmax-panel[data-theme="light"] .dpmax-copy:hover,#dpmax-panel[data-theme="light"] .dpmax-expand:hover,#dpmax-panel[data-theme="light"] .dpmax-inquiry-date-button:hover,#dpmax-panel[data-theme="light"] .dpmax-inquiry-date-clear:hover,#dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-button:hover,#dpmax-panel[data-theme="light"] .dpmax-inquiry-help-button:hover{background:#dbeafe!important}
            #dpmax-panel[data-theme="light"] .dpmax-copy.dp-copied{background:#dcfce7!important;color:#166534!important}
            #dpmax-panel[data-theme="light"] .dpmax-fields,#dpmax-panel[data-theme="light"] .dpmax-empty{background:#f1f5f9!important;color:#64748b!important}
            #dpmax-panel[data-theme="light"] .dpmax-field-value{color:#1e293b!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-section-title,#dpmax-panel[data-theme="light"] .dpmax-simple-name.dpmax-section-title{color:#1d4ed8!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-counts{background:#eff6ff!important;color:#475569!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-controls{background:#f1f5f9!important;border-color:#d6e2f1!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-cutoff{color:#475569!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-help-tooltip,#dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-menu{background:#fff!important;color:#1e293b!important;border-color:#d6e2f1!important;box-shadow:0 8px 20px #1e3a5f18!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-option{color:#334155!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-option:hover{background:#eff6ff!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-option[aria-checked="true"]{background:#dbeafe!important;color:#1d4ed8!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-card-connected,#dpmax-panel[data-theme="light"] .dpmax-open-row-positive{background:#ecfdf3!important;border:1px solid #bbf7d0!important;color:#166534!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-card-unconnected,#dpmax-panel[data-theme="light"] .dpmax-open-row-negative{background:#fff1f2!important;border:1px solid #fecdd3!important;color:#9f1239!important}
            #dpmax-panel[data-theme="light"] .dpmax-match-connected{background:#dcfce7!important;color:#166534!important}
            #dpmax-panel[data-theme="light"] .dpmax-match-unconnected{background:#ffe4e6!important;color:#9f1239!important}
            #dpmax-panel[data-theme="light"] #dpmax-foot{color:#64748b!important}
            #dpmax-panel[data-theme="light"] button:focus-visible,#dpmax-panel[data-theme="light"] input:focus-visible{outline-color:#3b82f6!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-input[aria-invalid="true"]{border-color:#dc2626!important;background:#fef2f2!important;color:#991b1b!important}
            #dpmax-api-modal[data-theme="light"]{background:#f7faff!important;color:#1e293b!important;border-color:#d6e2f1!important}
            #dpmax-api-modal[data-theme="light"] header,#dpmax-api-modal[data-theme="light"] #dpmax-api-status{background:#fff!important;border-color:#d6e2f1!important;color:#334155!important}
            #dpmax-api-modal[data-theme="light"] #dpmax-api-content{background:#f7faff!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-account,#dpmax-api-modal[data-theme="light"] .dpmax-diff-card{background:#fff!important;border-color:#d6e2f1!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-title,#dpmax-api-modal[data-theme="light"] .dpmax-diff-card header,#dpmax-api-modal[data-theme="light"] .dpmax-api-grid th{background:#eff6ff!important;color:#1e40af!important;border-color:#d6e2f1!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-grid td{background:#fff!important;color:#334155!important;border-color:#e2e8f0!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-grid td:first-child{background:#f1f5f9!important;color:#334155!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-grid tbody tr:nth-child(even) td:not(:first-child){background:#f8fbff!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-grid tbody tr:hover td{background:#eff6ff!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-stat{background:#eff6ff!important;border-color:#d6e2f1!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-stat strong{color:#1e293b!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-stat span,#dpmax-api-modal[data-theme="light"] .dpmax-diff-note{color:#64748b!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-diff-note{background:#f1f5f9!important;border-color:#d6e2f1!important}
            #dpmax-api-modal[data-theme="light"] #dpmax-api-compare{background:#eff6ff!important;color:#1d4ed8!important;border-color:#bfdbfe!important}
            #dpmax-api-modal[data-theme="light"] #dpmax-api-close{color:#475569!important}
            #dpmax-api-modal[data-theme="light"] .dpmax-api-empty{background:#f1f5f9!important;color:#64748b!important}
            #dpmax-launcher[data-theme="light"]{background:#2563eb!important;color:#fff!important;border:1px solid #1d4ed8!important;box-shadow:none!important}
            #dpmax-launcher[data-theme="light"]:hover{background:#1d4ed8!important}
            #dpmax-panel[data-theme="light"] #dpmax-settings-button{background:#eff6ff!important;color:#1d4ed8!important;border-color:#bfdbfe!important}
            #dpmax-panel[data-theme="light"] #dpmax-settings-popover{background:#fff!important;color:#1e293b!important;border-color:#d6e2f1!important}
            #dpmax-panel[data-theme="light"] #dpmax-settings-popover button{background:#eff6ff!important;color:#1d4ed8!important;border-color:#bfdbfe!important}
            #dpmax-panel[data-theme="light"] #dpmax-settings-popover button[aria-pressed="true"]{background:#2563eb!important;color:#fff!important;border-color:#2563eb!important}


            /* v1.9.70 — framed panel, segmented tabs, configurable button accent. */
            #dpmax-panel{border:1px solid #777f89!important;outline:1px solid #3a4047!important;outline-offset:2px}
            #dpmax-panel[data-theme="light"]{border:1px solid #111827!important;outline:1px solid #111827!important;outline-offset:2px}
            #dpmax-panel #dpmax-tabs{display:flex!important;gap:5px!important;align-items:stretch!important;flex-wrap:nowrap!important;overflow-x:auto!important;overflow-y:hidden!important;padding:10px 12px!important;background:#191c1f!important;border-top:1px solid #363c42!important;border-bottom:1px solid #363c42!important;scrollbar-width:thin;scrollbar-color:#59616a transparent}
            #dpmax-panel #dpmax-tabs::after{display:none!important}
            #dpmax-panel .dpmax-tab{flex:0 0 auto!important;min-height:34px!important;padding:8px 13px!important;border:1px solid #424950!important;border-radius:7px!important;background:#24292e!important;color:#b8c0c8!important;font:600 11px/1.2 system-ui,sans-serif!important;box-shadow:none!important;white-space:nowrap!important;transition:background .14s,border-color .14s,color .14s!important}
            #dpmax-panel .dpmax-tab:hover{background:#30363d!important;border-color:#68727d!important;color:#f3f4f6!important}
            #dpmax-panel .dpmax-tab.dp-active{background:var(--dp-button-bg)!important;border-color:var(--dp-button-bg)!important;color:var(--dp-button-text)!important;box-shadow:0 1px 2px #0003!important}
            #dpmax-panel[data-theme="light"] #dpmax-tabs{background:#fff!important;border-color:#d6e2f1!important;scrollbar-color:#94a3b8 transparent}
            #dpmax-panel[data-theme="light"] .dpmax-tab{background:#f1f5f9!important;border-color:#d6e2f1!important;color:#475569!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab:hover{background:#eaf2ff!important;border-color:#93c5fd!important;color:#1e40af!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab.dp-active{background:var(--dp-button-bg)!important;border-color:var(--dp-button-bg)!important;color:var(--dp-button-text)!important}
            #dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table{background:var(--dp-button-bg)!important;color:var(--dp-button-text)!important;border:1px solid var(--dp-button-bg)!important;border-radius:7px!important;box-shadow:none!important;transition:background .14s,border-color .14s!important}
            #dpmax-panel #dpmax-copy-table:hover:not(:disabled),#dpmax-panel #dpmax-api-table:hover{background:var(--dp-button-hover)!important;border-color:var(--dp-button-hover)!important}
            #dpmax-panel #dpmax-copy-table{width:64px!important;min-width:64px!important;max-width:64px!important;flex:0 0 64px!important;padding:8px 0!important;text-align:center!important}
            #dpmax-panel #dpmax-copy-table.dp-copied{background:#15803d!important;border-color:#15803d!important;color:#fff!important}
            #dpmax-panel #dpmax-settings-popover{min-width:220px!important;padding:14px!important;background:#202428!important;color:#e7e9ec!important;border:1px solid #59616a!important;border-radius:10px!important;box-shadow:0 12px 30px #0006!important}
            #dpmax-panel .dpmax-settings-section>strong{display:block;margin:0 0 13px!important;font-size:13px!important;font-weight:700!important}
            #dpmax-panel .dpmax-settings-label{display:block;margin:11px 0 7px!important;color:#a0a7af!important;font-size:10px!important;font-weight:650!important;letter-spacing:.06em!important;text-transform:uppercase!important}
            #dpmax-panel .dpmax-theme-choice{display:grid!important;grid-template-columns:1fr 1fr!important;gap:7px!important}
            #dpmax-panel .dpmax-theme-choice button{border:1px solid #454d55!important;border-radius:7px!important;background:#2a3036!important;color:#d8dde3!important;padding:8px!important;font:600 11px system-ui!important}
            #dpmax-panel .dpmax-theme-choice button[aria-pressed="true"]{background:var(--dp-button-bg)!important;border-color:var(--dp-button-bg)!important;color:var(--dp-button-text)!important}
            #dpmax-panel .dpmax-button-color-choice{display:flex!important;gap:9px!important;align-items:center!important}
            #dpmax-panel .dpmax-button-color-choice button{width:30px!important;height:30px!important;flex:0 0 30px!important;padding:4px!important;border:2px solid transparent!important;border-radius:50%!important;background:transparent!important;cursor:pointer!important}
            #dpmax-panel .dpmax-button-color-choice button i{display:block!important;width:100%!important;height:100%!important;border-radius:50%!important;background:var(--swatch)!important}
            #dpmax-panel .dpmax-button-color-choice button[data-button-color-choice="blue"]{--swatch:#2563eb}
            #dpmax-panel .dpmax-button-color-choice button[data-button-color-choice="gray"]{--swatch:#64748b}
            #dpmax-panel .dpmax-button-color-choice button[data-button-color-choice="violet"]{--swatch:#7c3aed}
            #dpmax-panel .dpmax-button-color-choice button[data-button-color-choice="teal"]{--swatch:#0f766e}
            #dpmax-panel .dpmax-button-color-choice button[aria-pressed="true"]{border-color:#e7e9ec!important;box-shadow:0 0 0 1px #59616a!important}
            #dpmax-panel[data-theme="light"] #dpmax-settings-popover{background:#fff!important;color:#1e293b!important;border-color:#111827!important;box-shadow:0 12px 28px #1e293b20!important}
            #dpmax-panel[data-theme="light"] .dpmax-settings-label{color:#64748b!important}
            #dpmax-panel[data-theme="light"] .dpmax-theme-choice button{background:#f1f5f9!important;color:#334155!important;border-color:#cbd5e1!important}
            #dpmax-panel[data-theme="light"] .dpmax-theme-choice button[aria-pressed="true"]{background:var(--dp-button-bg)!important;border-color:var(--dp-button-bg)!important;color:var(--dp-button-text)!important}
            #dpmax-panel[data-theme="light"] .dpmax-button-color-choice button[aria-pressed="true"]{border-color:#111827!important;box-shadow:0 0 0 1px #111827!important}
            #dpmax-panel #dpmax-settings-button{background:var(--dp-button-soft)!important;color:var(--dp-button-soft-text)!important;border-color:var(--dp-button-border)!important}
            #dpmax-panel #dpmax-settings-button:hover{background:transparent!important;color:#fff!important;border:0!important;box-shadow:none!important}


            #dpmax-launcher[data-theme="dark"],#dpmax-launcher[data-theme="light"]{background:var(--dp-button-bg,#2563eb)!important;color:var(--dp-button-text,#fff)!important;border-color:var(--dp-button-bg,#2563eb)!important;box-shadow:none!important;animation:none!important}
            /* v1.9.78 — fixed dark appearance, transparent gear, persistent accent on normal button states. */
            #dpmax-panel #dpmax-settings-button,
            #dpmax-panel #dpmax-settings-button:hover,
            #dpmax-panel #dpmax-settings-button:focus-visible{
                background:transparent!important;border:0!important;box-shadow:none!important;
            }
            #dpmax-panel .dpmax-tab,
            #dpmax-panel .dpmax-tab:hover,
            #dpmax-panel .dpmax-tab.dp-active{
                background:var(--dp-button-bg)!important;border-color:var(--dp-button-bg)!important;
                color:var(--dp-button-text)!important;box-shadow:none!important;
            }
            #dpmax-panel .dpmax-copy,
            #dpmax-panel .dpmax-expand,
            #dpmax-panel .dpmax-inquiry-sort-button,
            #dpmax-api-modal #dpmax-api-compare{
                background:var(--dp-button-bg)!important;border-color:var(--dp-button-bg)!important;
                color:var(--dp-button-text)!important;box-shadow:none!important;
            }
            #dpmax-panel button,#dpmax-api-modal button{box-shadow:none!important}
            /* v1.9.71 — cohesive, softer card geometry and warm, quiet surfaces. */
            #dpmax-panel{border:1px solid #4a4845!important;outline:0!important;border-radius:18px!important;background:#191a1b!important}
            #dpmax-api-modal{border:1px solid #4a4845!important;border-radius:18px!important;overflow:hidden!important}
            #dpmax-panel[data-theme="light"]{border:1px solid #c9c4ba!important;outline:0!important;border-radius:18px!important;background:#f7f5f0!important}
            #dpmax-panel #dpmax-head{background:#202123!important;border-color:#343536!important}
            #dpmax-panel .dpmax-count-card,#dpmax-panel .dpmax-simple-card,#dpmax-panel .dpmax-item,#dpmax-panel .dpmax-fields,#dpmax-panel .dpmax-empty,#dpmax-panel .dpmax-open-row{border-radius:13px!important}
            #dpmax-panel .dpmax-count-card{background:#222426!important;border-color:#393a3b!important}
            #dpmax-panel .dpmax-simple-card,#dpmax-panel .dpmax-item{background:#222426!important;border:1px solid #3a3b3c!important}
            #dpmax-panel .dpmax-simple-card:hover,#dpmax-panel .dpmax-item:hover{background:#292a2b!important;border-color:#55514b!important}
            #dpmax-panel .dpmax-tab{border-radius:10px!important}
            #dpmax-panel #dpmax-search,#dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table,#dpmax-panel #dpmax-settings-button{border-radius:10px!important}
            #dpmax-panel #dpmax-settings-button{width:36px!important;height:36px!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;padding:8px!important;background:transparent!important;color:#c7cdd4!important;border:0!important;box-shadow:none!important}
            #dpmax-panel #dpmax-settings-button svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
            #dpmax-panel #dpmax-settings-popover{border-radius:14px!important;padding:14px!important;background:#242526!important;border:1px solid #4a4845!important;color:#eeeae3!important}
            #dpmax-panel #dpmax-settings-popover button{border-radius:9px!important}
            #dpmax-panel .dpmax-button-color-choice{display:grid!important;grid-template-columns:repeat(5,30px)!important;gap:9px!important}
            #dpmax-panel .dpmax-button-color-choice button[data-button-color-choice="rose"]{--swatch:#be5670}
            #dpmax-panel .dpmax-button-color-choice button[data-button-color-choice="amber"]{--swatch:#b7791f}
            #dpmax-panel .dpmax-button-color-choice button[data-button-color-choice="emerald"]{--swatch:#27805e}
            #dpmax-panel .dpmax-button-color-choice button[data-button-color-choice="indigo"]{--swatch:#5968bd}
            #dpmax-panel .dpmax-button-color-choice button[data-button-color-choice="sky"]{--swatch:#287da5}
            #dpmax-panel .dpmax-button-color-choice button[data-button-color-choice="orange"]{--swatch:#c46d3d}
            #dpmax-panel[data-theme="light"]{background:#f7f5f0!important;color:#302f2c!important;border-color:#c9c4ba!important}
            #dpmax-panel[data-theme="light"] #dpmax-head,#dpmax-panel[data-theme="light"] #dpmax-tools,#dpmax-panel[data-theme="light"] #dpmax-counts,#dpmax-panel[data-theme="light"] #dpmax-tabs,#dpmax-panel[data-theme="light"] #dpmax-foot{background:#eeece6!important;border-color:#d8d3ca!important}
            #dpmax-panel[data-theme="light"] #dpmax-summary,#dpmax-panel[data-theme="light"] #dpmax-list{background:#f7f5f0!important;color:#6b6861!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-card,#dpmax-panel[data-theme="light"] .dpmax-simple-card,#dpmax-panel[data-theme="light"] .dpmax-item{background:#fffefa!important;border-color:#ded9cf!important;border-radius:13px!important}
            #dpmax-panel[data-theme="light"] .dpmax-simple-card:hover,#dpmax-panel[data-theme="light"] .dpmax-item:hover{background:#fff!important;border-color:#c9c1b4!important}
            #dpmax-panel[data-theme="light"] #dpmax-settings-popover{background:#fffefa!important;color:#302f2c!important;border-color:#d8d3ca!important}
            #dpmax-launcher{border-radius:14px!important}
            /* v1.9.72 — warm, lived-in workspace palette; consistent soft card language. */
            #dpmax-panel{
                --dp-bg:#191714;--dp-surface:#211e1a;--dp-paper:#28231e;--dp-paper-alt:#302922;
                --dp-line:#40372f;--dp-line-soft:#342d27;--dp-ink:#eee6da;--dp-muted:#b0a394;
                --dp-accent:#c18a62;--dp-accent-hover:#d09a72;--dp-accent-soft:#3a2c22;
                background:#191714!important;color:#eee6da!important;border:1px solid #514438!important;
                border-radius:16px!important;outline:none!important;box-shadow:0 18px 48px rgba(0,0,0,.28)!important
            }
            #dpmax-panel #dpmax-head{background:#211e1a!important;border-color:#393129!important}
            #dpmax-panel #dpmax-tools{background:#1d1a17!important;border-color:#393129!important}
            #dpmax-panel #dpmax-counts{background:#211e1a!important;border-color:#393129!important}
            #dpmax-panel #dpmax-tabs{background:#1d1a17!important;border-color:#393129!important}
            #dpmax-panel #dpmax-foot{background:#211e1a!important;border-color:#393129!important}
            #dpmax-panel #dpmax-summary,#dpmax-panel #dpmax-list{background:#191714!important;color:#b0a394!important}
            #dpmax-panel .dpmax-count-card,#dpmax-panel .dpmax-simple-card,#dpmax-panel .dpmax-item,
            #dpmax-panel .dpmax-fields,#dpmax-panel .dpmax-empty,#dpmax-panel .dpmax-open-row,
            #dpmax-panel .dpmax-inquiry-counts,#dpmax-panel .dpmax-inquiry-controls{
                border-radius:12px!important;border:1px solid #40372f!important;box-shadow:none!important
            }
            #dpmax-panel .dpmax-count-card{background:#28231e!important;color:#eee6da!important}
            #dpmax-panel .dpmax-simple-card,#dpmax-panel .dpmax-item{background:#28231e!important;border-color:#40372f!important}
            #dpmax-panel .dpmax-simple-card:hover,#dpmax-panel .dpmax-item:hover{background:#302922!important;border-color:#58483a!important}
            #dpmax-panel .dpmax-name,#dpmax-panel .dpmax-simple-name,#dpmax-panel .dpmax-field-value{color:#eee6da!important}
            #dpmax-panel .dpmax-simple-lines,#dpmax-panel .dpmax-muted,#dpmax-panel .dpmax-field-key{color:#b0a394!important}
            #dpmax-panel .dpmax-tab{border-radius:9px!important;background:#28231e!important;color:#c7b9a8!important;border:1px solid #40372f!important;box-shadow:none!important}
            #dpmax-panel .dpmax-tab:hover{background:#342b23!important;color:#f4eadd!important}
            #dpmax-panel .dpmax-tab.dp-active{background:#493526!important;color:#f6e8d9!important;border-color:#76543b!important;box-shadow:inset 0 -2px #c18a62!important}
            #dpmax-panel #dpmax-search{background:#28231e!important;border:1px solid #493e33!important;border-radius:10px!important;color:#eee6da!important}
            #dpmax-panel #dpmax-search::placeholder{color:#958777!important}
            #dpmax-panel #dpmax-search:focus{border-color:#a97854!important;outline:2px solid rgba(193,138,98,.13)!important}
            #dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table{border-radius:9px!important}
            #dpmax-panel #dpmax-settings-button{border-radius:10px!important}
            #dpmax-panel #dpmax-settings-popover{background:#28231e!important;color:#eee6da!important;border:1px solid #514438!important;border-radius:13px!important;box-shadow:0 12px 28px rgba(0,0,0,.22)!important}
            #dpmax-panel #dpmax-settings-popover button{background:#342b23!important;color:#e9ddcf!important;border:1px solid #514438!important;border-radius:9px!important}
            #dpmax-panel #dpmax-settings-popover button[aria-pressed="true"]{background:var(--dp-button-bg)!important;color:var(--dp-button-text)!important;border-color:var(--dp-button-bg)!important}
            #dpmax-panel .dpmax-bureau{border-radius:7px!important;background:#3a3027!important;color:#e7d8c6!important}
            #dpmax-panel .dpmax-copy,#dpmax-panel .dpmax-expand,#dpmax-panel .dpmax-inquiry-date-button,
            #dpmax-panel .dpmax-inquiry-date-clear,#dpmax-panel .dpmax-inquiry-sort-button,#dpmax-panel .dpmax-inquiry-help-button{
                border-radius:9px!important;background:#342b23!important;color:#e9ddcf!important;border:1px solid #514438!important
            }
            #dpmax-panel .dpmax-copy:hover,#dpmax-panel .dpmax-expand:hover,#dpmax-panel .dpmax-inquiry-date-button:hover,
            #dpmax-panel .dpmax-inquiry-date-clear:hover,#dpmax-panel .dpmax-inquiry-sort-button:hover{background:#43352a!important}
            #dpmax-panel .dpmax-fields,#dpmax-panel .dpmax-empty{background:#211e1a!important;color:#b0a394!important}
            #dpmax-panel .dpmax-bottom,#dpmax-panel .dpmax-field{border-color:#40372f!important}
            #dpmax-panel .dpmax-inquiry-counts{background:#302922!important;color:#dfd2c3!important}
            #dpmax-panel .dpmax-inquiry-sort-menu{background:#28231e!important;border:1px solid #514438!important;border-radius:11px!important}
            #dpmax-panel .dpmax-inquiry-sort-option{color:#e9ddcf!important;border-radius:7px!important}
            #dpmax-panel .dpmax-inquiry-sort-option:hover{background:#3a3027!important}
            #dpmax-panel .dpmax-inquiry-sort-option[aria-checked="true"]{color:#f0c9a9!important;background:#493526!important}
            #dpmax-panel .dpmax-inquiry-help-tooltip{background:#28231e!important;border:1px solid #514438!important;border-radius:11px!important;color:#e9ddcf!important}
            #dpmax-api-modal{background:#191714!important;color:#eee6da!important;border:1px solid #514438!important;border-radius:16px!important;box-shadow:0 18px 48px rgba(0,0,0,.3)!important}
            #dpmax-api-modal header{background:#211e1a!important;border-color:#393129!important}
            #dpmax-api-modal #dpmax-api-content{background:#191714!important;color:#eee6da!important}
            #dpmax-launcher{border-radius:11px!important;box-shadow:0 6px 18px rgba(0,0,0,.22)!important}
            #dpmax-launcher[data-theme="dark"]{background:#493526!important;border:1px solid #76543b!important;color:#f6e8d9!important}
            #dpmax-launcher[data-theme="dark"]:hover{background:#5a4030!important}
            #dpmax-panel[data-theme="light"]{
                --dp-bg:#f3eee5;--dp-surface:#faf7f0;--dp-paper:#fffdf8;--dp-paper-alt:#eee7dc;
                --dp-line:#ddd3c5;--dp-line-soft:#e8dfd3;--dp-ink:#39332c;--dp-muted:#817568;
                --dp-accent:#a96f49;--dp-accent-hover:#925b3a;--dp-accent-soft:#f0e2d5;
                background:#f3eee5!important;color:#39332c!important;border:1px solid #d2c6b7!important;
                border-radius:16px!important;box-shadow:0 16px 40px rgba(65,48,32,.12)!important
            }
            #dpmax-panel[data-theme="light"] #dpmax-head,#dpmax-panel[data-theme="light"] #dpmax-tools,
            #dpmax-panel[data-theme="light"] #dpmax-counts,#dpmax-panel[data-theme="light"] #dpmax-tabs,
            #dpmax-panel[data-theme="light"] #dpmax-foot{background:#eee8de!important;border-color:#ddd3c5!important;color:#39332c!important}
            #dpmax-panel[data-theme="light"] #dpmax-summary,#dpmax-panel[data-theme="light"] #dpmax-list{background:#f3eee5!important;color:#817568!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-card,#dpmax-panel[data-theme="light"] .dpmax-simple-card,
            #dpmax-panel[data-theme="light"] .dpmax-item,#dpmax-panel[data-theme="light"] .dpmax-fields,
            #dpmax-panel[data-theme="light"] .dpmax-empty{background:#fffdf8!important;border:1px solid #e2d9cd!important;border-radius:12px!important;box-shadow:none!important}
            #dpmax-panel[data-theme="light"] .dpmax-simple-card:hover,#dpmax-panel[data-theme="light"] .dpmax-item:hover{background:#fffefa!important;border-color:#cdbba8!important}
            #dpmax-panel[data-theme="light"] .dpmax-name,#dpmax-panel[data-theme="light"] .dpmax-simple-name,
            #dpmax-panel[data-theme="light"] .dpmax-field-value{color:#39332c!important}
            #dpmax-panel[data-theme="light"] .dpmax-simple-lines,#dpmax-panel[data-theme="light"] .dpmax-muted,
            #dpmax-panel[data-theme="light"] .dpmax-field-key{color:#817568!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab{background:#f8f4ed!important;color:#74695d!important;border:1px solid #ddd3c5!important;border-radius:9px!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab.dp-active{background:#f0e2d5!important;color:#744a31!important;border-color:#c9a88d!important;box-shadow:inset 0 -2px #a96f49!important}
            #dpmax-panel[data-theme="light"] #dpmax-search{background:#fffdf8!important;border:1px solid #ddd3c5!important;color:#39332c!important;border-radius:10px!important}
            #dpmax-panel[data-theme="light"] #dpmax-search::placeholder{color:#9a8e80!important}
            #dpmax-panel[data-theme="light"] #dpmax-settings-popover{background:#fffdf8!important;color:#39332c!important;border:1px solid #ddd3c5!important;border-radius:13px!important}
            #dpmax-panel[data-theme="light"] #dpmax-settings-popover button{background:#f3eee5!important;color:#594a3c!important;border:1px solid #ddd3c5!important}
            #dpmax-panel[data-theme="light"] .dpmax-copy,#dpmax-panel[data-theme="light"] .dpmax-expand,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-button,#dpmax-panel[data-theme="light"] .dpmax-inquiry-date-clear,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-button,#dpmax-panel[data-theme="light"] .dpmax-inquiry-help-button{
                background:#f3eee5!important;color:#594a3c!important;border:1px solid #ddd3c5!important;border-radius:9px!important
            }
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-counts{background:#eee7dc!important;color:#594a3c!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-menu,#dpmax-panel[data-theme="light"] .dpmax-inquiry-help-tooltip{background:#fffdf8!important;color:#39332c!important;border:1px solid #ddd3c5!important;border-radius:11px!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-option{color:#594a3c!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-option:hover{background:#f3eee5!important}
            #dpmax-api-modal[data-theme="light"]{background:#f3eee5!important;color:#39332c!important;border-color:#d2c6b7!important}
            #dpmax-api-modal[data-theme="light"] header,#dpmax-api-modal[data-theme="light"] #dpmax-api-content{background:#eee8de!important;color:#39332c!important;border-color:#ddd3c5!important}
            #dpmax-launcher[data-theme="light"]{background:#a96f49!important;color:#fffaf3!important;border:1px solid #925b3a!important}
            #dpmax-launcher[data-theme="light"]:hover{background:#925b3a!important}
            /* v1.9.73 — remove only the inquiry controls container card; keep every control. */
            #dpmax-panel .dpmax-inquiry-controls-flat{
                display:flex!important;align-items:center!important;justify-content:space-between!important;
                flex-wrap:wrap!important;gap:10px!important;width:100%!important;
                margin:0 0 14px!important;padding:0!important;background:transparent!important;
                border:0!important;border-radius:0!important;box-shadow:none!important
            }
            #dpmax-panel .dpmax-inquiry-cutoff{display:flex!important;align-items:center!important;gap:7px!important;flex-wrap:wrap!important}
            #dpmax-panel .dpmax-inquiry-date-wrap{display:flex!important;align-items:center!important;gap:6px!important}
            #dpmax-panel .dpmax-inquiry-date-input{width:126px!important;min-width:126px!important;border-radius:8px!important;background:#28231e!important;color:#eee6da!important;border:1px solid #514438!important;padding:8px 10px!important}
            #dpmax-panel .dpmax-inquiry-date-button,#dpmax-panel .dpmax-inquiry-date-clear,#dpmax-panel .dpmax-inquiry-sort-button{border-radius:8px!important;background:#342b23!important;color:#e9ddcf!important;border:1px solid #514438!important;padding:8px 10px!important}
            #dpmax-panel .dpmax-inquiry-sort{margin-left:auto!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-input{background:#fffdf8!important;color:#39332c!important;border-color:#ddd3c5!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-button,#dpmax-panel[data-theme="light"] .dpmax-inquiry-date-clear,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-button{background:#f3eee5!important;color:#594a3c!important;border-color:#ddd3c5!important}



            #dpmax-launcher[data-theme="dark"]:hover,#dpmax-launcher[data-theme="light"]:hover{background:var(--dp-button-hover,#1d4ed8)!important}



            /* v1.9.74 — spacious full-width icon-over-label tabs; neutral graphite/blue palette. */
            #dpmax-panel{
                --dp-bg:#191c20;--dp-surface:#22262b;--dp-paper:#252a30;--dp-paper-alt:#2c3239;
                --dp-line:#3b424a;--dp-line-soft:#343b43;--dp-ink:#edf0f3;--dp-muted:#aab3bd;
                --dp-accent:#526fe5;--dp-accent-hover:#435fd0;--dp-accent-soft:#303b5c;
                background:#191c20!important;color:#edf0f3!important;border-color:#424950!important
            }
            #dpmax-panel #dpmax-head,#dpmax-panel #dpmax-tools,#dpmax-panel #dpmax-counts,#dpmax-panel #dpmax-tabs,#dpmax-panel #dpmax-foot{background:#202429!important;border-color:#3b424a!important}
            #dpmax-panel #dpmax-summary,#dpmax-panel #dpmax-list{background:#191c20!important;color:#aab3bd!important}
            #dpmax-panel .dpmax-count-card{background:#252a30!important;border:1px solid #3b424a!important}
            #dpmax-panel .dpmax-count-value,#dpmax-panel .dpmax-name,#dpmax-panel .dpmax-simple-name,#dpmax-panel .dpmax-field-value{color:#edf0f3!important}
            #dpmax-panel .dpmax-count-label,#dpmax-panel .dpmax-simple-lines,#dpmax-panel .dpmax-muted,#dpmax-panel .dpmax-field-key{color:#aab3bd!important}
            #dpmax-panel #dpmax-search{background:#252a30!important;color:#edf0f3!important;border-color:#454d56!important}
            #dpmax-panel #dpmax-tabs{display:flex!important;align-items:stretch!important;justify-content:stretch!important;gap:0!important;width:100%!important;padding:0!important;margin:0!important;overflow:hidden!important;border:1px solid #3b424a!important;border-radius:12px!important;white-space:normal!important}
            #dpmax-panel #dpmax-tabs::before,#dpmax-panel #dpmax-tabs::after{display:none!important;content:none!important}
            #dpmax-panel .dpmax-tab{display:flex!important;flex:1 1 20%!important;min-width:0!important;width:20%!important;min-height:82px!important;height:82px!important;padding:12px 5px 11px!important;margin:0!important;gap:8px!important;flex-direction:column!important;align-items:center!important;justify-content:center!important;border:0!important;border-right:1px solid #3b424a!important;border-radius:0!important;background:#252a30!important;color:#b9c2cc!important;font:650 12px/1.25 system-ui,sans-serif!important;text-align:center!important;white-space:normal!important;overflow-wrap:anywhere!important;box-shadow:none!important;text-shadow:none!important;filter:none!important;transition:background .14s,color .14s!important}
            #dpmax-panel .dpmax-tab:last-child{border-right:0!important}
            #dpmax-panel .dpmax-tab:hover{background:#303740!important;color:#f4f6f8!important}
            #dpmax-panel .dpmax-tab.dp-active{background:var(--dp-button-bg,#526fe5)!important;color:var(--dp-button-text,#fff)!important;border-color:transparent!important;box-shadow:none!important}
            #dpmax-panel .dpmax-tab-icon{display:block!important;flex:0 0 23px!important;width:23px!important;height:23px!important;fill:none!important;stroke:currentColor!important;stroke-width:1.8!important;stroke-linecap:round!important;stroke-linejoin:round!important;opacity:1!important}
            #dpmax-panel .dpmax-tab-label{display:block!important;max-width:100%!important;font-size:12px!important;line-height:1.2!important}
            #dpmax-panel button,#dpmax-api-modal button{box-shadow:none!important;text-shadow:none!important;filter:none!important}
            #dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table,#dpmax-panel #dpmax-settings-button,#dpmax-panel .dpmax-copy,#dpmax-panel .dpmax-expand,#dpmax-panel .dpmax-inquiry-date-button,#dpmax-panel .dpmax-inquiry-date-clear,#dpmax-panel .dpmax-inquiry-sort-button,#dpmax-panel .dpmax-inquiry-help-button{box-shadow:none!important;filter:none!important}
            #dpmax-panel #dpmax-tools{gap:12px!important;padding:15px 18px!important}
            #dpmax-panel #dpmax-search{min-height:44px!important;padding:11px 14px!important;font-size:14px!important}
            #dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table{min-height:42px!important;padding:10px 16px!important;border-radius:9px!important;font-size:13px!important}
            #dpmax-panel #dpmax-copy-table{width:72px!important;min-width:72px!important;max-width:72px!important;flex-basis:72px!important}
            #dpmax-panel #dpmax-counts{gap:12px!important;padding:15px 18px 8px!important}
            #dpmax-panel .dpmax-count-card{padding:14px 15px!important;border-radius:12px!important}
            #dpmax-panel .dpmax-count-value{font-size:25px!important}
            #dpmax-panel .dpmax-count-label{font-size:10px!important;letter-spacing:.07em!important}
            #dpmax-panel #dpmax-list{padding:13px 18px 18px!important}
            #dpmax-panel .dpmax-simple-card,#dpmax-panel .dpmax-item{padding:15px 17px!important;margin-bottom:10px!important}
            #dpmax-panel .dpmax-simple-name,#dpmax-panel .dpmax-name{font-size:14px!important}
            #dpmax-panel .dpmax-simple-lines{font-size:13px!important;line-height:1.55!important}
            #dpmax-panel .dpmax-inquiry-date-input{min-height:42px!important;padding:10px 12px!important;font-size:13px!important}
            #dpmax-panel .dpmax-inquiry-date-button,#dpmax-panel .dpmax-inquiry-date-clear,#dpmax-panel .dpmax-inquiry-sort-button,#dpmax-panel .dpmax-inquiry-help-button{min-height:40px!important;padding:9px 13px!important;font-size:12px!important}
            #dpmax-panel[data-theme="light"]{--dp-bg:#f4f7fb;--dp-surface:#fff;--dp-paper:#fff;--dp-paper-alt:#eaf1fa;--dp-line:#d5dfec;--dp-line-soft:#e2e9f2;--dp-ink:#243247;--dp-muted:#627187;--dp-accent:#2563eb;--dp-accent-hover:#1d4ed8;--dp-accent-soft:#eaf2ff;background:#f4f7fb!important;color:#243247!important;border-color:#cbd8e8!important}
            #dpmax-panel[data-theme="light"] #dpmax-head,#dpmax-panel[data-theme="light"] #dpmax-tools,#dpmax-panel[data-theme="light"] #dpmax-counts,#dpmax-panel[data-theme="light"] #dpmax-tabs,#dpmax-panel[data-theme="light"] #dpmax-foot{background:#fff!important;border-color:#d5dfec!important}
            #dpmax-panel[data-theme="light"] #dpmax-summary,#dpmax-panel[data-theme="light"] #dpmax-list{background:#f4f7fb!important;color:#627187!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-card{background:#fff!important;border-color:#d5dfec!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-value,#dpmax-panel[data-theme="light"] .dpmax-name,#dpmax-panel[data-theme="light"] .dpmax-simple-name,#dpmax-panel[data-theme="light"] .dpmax-field-value{color:#243247!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-label,#dpmax-panel[data-theme="light"] .dpmax-simple-lines{color:#627187!important}
            #dpmax-panel[data-theme="light"] #dpmax-tabs{border-color:#d5dfec!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab{background:#f1f5f9!important;color:#526176!important;border-right-color:#d5dfec!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab:hover{background:#e7effb!important;color:#1e40af!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab.dp-active{background:var(--dp-button-bg,#2563eb)!important;color:var(--dp-button-text,#fff)!important}
            #dpmax-panel[data-theme="light"] #dpmax-search{background:#fff!important;color:#243247!important;border-color:#d5dfec!important}
            #dpmax-panel[data-theme="light"] .dpmax-simple-card,#dpmax-panel[data-theme="light"] .dpmax-item{background:#fff!important;border-color:#e0e7f0!important}
            @media(max-width:520px){#dpmax-panel .dpmax-tab{min-height:76px!important;height:76px!important;padding:9px 3px!important;gap:7px!important}#dpmax-panel .dpmax-tab-icon{width:21px!important;height:21px!important;flex-basis:21px!important}#dpmax-panel .dpmax-tab-label{font-size:10px!important}#dpmax-panel #dpmax-counts{gap:7px!important;padding-left:12px!important;padding-right:12px!important}#dpmax-panel .dpmax-count-card{padding:11px 9px!important}}


            /* v1.9.75 — browser-style connected tabs: active tab merges into its content surface. */
            #dpmax-panel #dpmax-tabs{
                display:flex!important;align-items:stretch!important;justify-content:stretch!important;
                width:100%!important;gap:0!important;padding:9px 10px 0!important;margin:0!important;
                overflow:hidden!important;white-space:normal!important;
                background:#191c20!important;border:0!important;border-bottom:1px solid #3b424a!important;
                border-radius:0!important
            }
            #dpmax-panel .dpmax-tab{
                position:relative!important;display:flex!important;flex:1 1 20%!important;width:20%!important;
                min-width:0!important;height:88px!important;min-height:88px!important;
                margin:0 2px!important;padding:12px 5px 13px!important;gap:8px!important;
                flex-direction:column!important;align-items:center!important;justify-content:center!important;
                background:#22272d!important;color:#aeb8c3!important;
                border:1px solid #3b424a!important;border-bottom:0!important;
                border-radius:12px 12px 0 0!important;
                box-shadow:none!important;text-shadow:none!important;filter:none!important;
                font:650 12px/1.25 system-ui,sans-serif!important;text-align:center!important;
                white-space:normal!important;overflow-wrap:anywhere!important
            }
            #dpmax-panel .dpmax-tab:hover{
                background:#2b323a!important;color:#f1f4f7!important;border-color:#515c68!important
            }
            #dpmax-panel .dpmax-tab.dp-active{
                z-index:1!important;
                background:#303944!important;color:#f7f9fb!important;
                border-color:#596675!important;border-bottom:1px solid #303944!important;
                margin-bottom:-1px!important;box-shadow:none!important
            }
            #dpmax-panel .dpmax-tab-icon{
                width:24px!important;height:24px!important;flex:0 0 24px!important;
                stroke:currentColor!important;stroke-width:1.9!important;fill:none!important
            }
            #dpmax-panel .dpmax-tab-label{font-size:12px!important;line-height:1.25!important}
            #dpmax-panel[data-theme="light"] #dpmax-tabs{
                background:#f4f7fb!important;border-bottom-color:#d5dfec!important
            }
            #dpmax-panel[data-theme="light"] .dpmax-tab{
                background:#e8eef6!important;color:#5a6a7e!important;
                border-color:#d5dfec!important;border-bottom:0!important
            }
            #dpmax-panel[data-theme="light"] .dpmax-tab:hover{
                background:#dce8f8!important;color:#244b91!important;border-color:#b9cce8!important
            }
            #dpmax-panel[data-theme="light"] .dpmax-tab.dp-active{
                background:#fff!important;color:#1d4ed8!important;
                border-color:#c5d5eb!important;border-bottom:1px solid #fff!important
            }
            #dpmax-panel #dpmax-tabs button{box-shadow:none!important;text-shadow:none!important;filter:none!important}
            @media(max-width:520px){
                #dpmax-panel #dpmax-tabs{padding:7px 6px 0!important}
                #dpmax-panel .dpmax-tab{height:82px!important;min-height:82px!important;margin:0 1px!important;padding:9px 3px 10px!important;gap:7px!important}
                #dpmax-panel .dpmax-tab-icon{width:21px!important;height:21px!important;flex-basis:21px!important}
                #dpmax-panel .dpmax-tab-label{font-size:10px!important}
            }


            /* v1.9.78 — left navigation rail and page-blocking modal backdrop. */
            #dpmax-panel{display:none!important;grid-template-columns:190px minmax(0,1fr)!important;grid-template-rows:auto auto auto auto minmax(0,1fr)!important;flex-direction:initial!important;width:min(1120px,calc(100vw - 36px))!important;height:min(900px,90vh)!important;max-height:90vh!important}
            #dpmax-panel.dp-open{display:grid!important}
            #dpmax-panel #dpmax-head{grid-column:1/-1!important;grid-row:1!important}
            #dpmax-panel #dpmax-tabs{grid-column:1!important;grid-row:2/6!important;display:flex!important;flex-direction:column!important;align-items:stretch!important;justify-content:flex-start!important;gap:7px!important;min-width:0!important;overflow-y:auto!important;overflow-x:hidden!important;padding:18px 12px!important;margin:0!important;background:#202429!important;border:0!important;border-right:1px solid #3b424a!important;border-radius:0!important}
            #dpmax-panel #dpmax-tabs::before,#dpmax-panel #dpmax-tabs::after{display:none!important;content:none!important}
            #dpmax-panel .dpmax-tab{display:flex!important;flex:0 0 auto!important;flex-direction:row!important;justify-content:flex-start!important;align-items:center!important;gap:12px!important;width:100%!important;min-width:0!important;height:auto!important;min-height:58px!important;margin:0!important;padding:12px 13px!important;border:1px solid transparent!important;border-radius:10px!important;background:transparent!important;color:#b9c2cc!important;text-align:left!important;font-size:13px!important;white-space:normal!important;box-shadow:none!important;text-shadow:none!important;filter:none!important}
            #dpmax-panel .dpmax-tab:hover{background:#2b323a!important;color:#f4f6f8!important;border-color:#3b424a!important}
            #dpmax-panel .dpmax-tab.dp-active{background:var(--dp-button-bg,#526fe5)!important;color:var(--dp-button-text,#fff)!important;border-color:transparent!important;box-shadow:none!important}
            #dpmax-panel .dpmax-tab-icon{width:22px!important;height:22px!important;flex:0 0 22px!important;stroke:currentColor!important;stroke-width:1.9!important;fill:none!important}
            #dpmax-panel .dpmax-tab-label{font-size:13px!important;line-height:1.3!important;text-align:left!important}
            #dpmax-panel #dpmax-tools{grid-column:2!important;grid-row:2!important;min-width:0!important;padding:15px 18px!important;gap:10px!important}
            #dpmax-panel #dpmax-counts{grid-column:2!important;grid-row:3!important;padding:12px 18px 8px!important}
            #dpmax-panel #dpmax-summary{grid-column:2!important;grid-row:4!important;padding:10px 18px!important}
            #dpmax-panel #dpmax-list{grid-column:2!important;grid-row:5!important;min-width:0!important;min-height:0!important;padding:8px 18px 18px!important}
            #dpmax-backdrop{pointer-events:auto!important;touch-action:none!important;cursor:default!important;background:rgba(7,10,15,.58)!important;backdrop-filter:blur(5px) saturate(.72)!important;-webkit-backdrop-filter:blur(5px) saturate(.72)!important}
            #dpmax-backdrop.dp-visible{pointer-events:auto!important}
            #dpmax-panel[data-theme="light"] #dpmax-tabs{background:#f0f4f9!important;border-right-color:#d5dfec!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab{color:#526176!important;background:transparent!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab:hover{background:#e2ebf7!important;color:#1e40af!important;border-color:#d5dfec!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab.dp-active{background:var(--dp-button-bg,#2563eb)!important;color:var(--dp-button-text,#fff)!important;border-color:transparent!important}
            @media(max-width:680px){
                #dpmax-panel{grid-template-columns:132px minmax(0,1fr)!important;width:calc(100vw - 16px)!important;height:94vh!important;max-height:94vh!important}
                #dpmax-panel #dpmax-tabs{padding:12px 7px!important;gap:5px!important}
                #dpmax-panel .dpmax-tab{min-height:54px!important;padding:10px 8px!important;gap:8px!important}
                #dpmax-panel .dpmax-tab-icon{width:19px!important;height:19px!important;flex-basis:19px!important}
                #dpmax-panel .dpmax-tab-label{font-size:11px!important}
                #dpmax-panel #dpmax-tools,#dpmax-panel #dpmax-counts,#dpmax-panel #dpmax-summary,#dpmax-panel #dpmax-list{padding-left:10px!important;padding-right:10px!important}
                #dpmax-panel #dpmax-counts{gap:6px!important}
                #dpmax-panel .dpmax-count-card{padding:9px 7px!important}
                #dpmax-panel .dpmax-count-label{font-size:8px!important}
            }
            @media(max-width:420px){
                #dpmax-panel{grid-template-columns:104px minmax(0,1fr)!important}
                #dpmax-panel .dpmax-tab{flex-direction:column!important;justify-content:center!important;align-items:center!important;gap:5px!important;padding:9px 4px!important;text-align:center!important}
                #dpmax-panel .dpmax-tab-label{text-align:center!important;font-size:10px!important}
            }


            /* v1.9.77 — roomy, calm workspace refresh. Icons removed from the navigation. */
            #dpmax-panel{
                width:min(1440px,96vw)!important;height:min(960px,94vh)!important;max-height:94vh!important;
                grid-template-columns:248px minmax(0,1fr)!important;grid-template-rows:auto auto auto auto minmax(0,1fr)!important;
                border-radius:22px!important;border:1px solid #39434e!important;
                background:#181d22!important;color:#e8edf2!important;
                font:14px/1.55 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif!important
            }
            #dpmax-panel #dpmax-head{
                padding:21px 26px!important;min-height:76px!important;
                background:#20262d!important;border-bottom:1px solid #343e48!important
            }
            #dpmax-panel #dpmax-head strong{font-size:17px!important;font-weight:750!important;letter-spacing:-.02em!important}
            #dpmax-panel #dpmax-close{width:42px!important;height:42px!important;border-radius:12px!important;background:#2b333c!important;color:#e7edf3!important;font-size:24px!important}
            #dpmax-panel #dpmax-tabs{
                grid-column:1!important;grid-row:2/6!important;display:flex!important;flex-direction:column!important;
                align-items:stretch!important;gap:9px!important;padding:24px 16px!important;
                background:#1d2329!important;border-right:1px solid #343e48!important
            }
            #dpmax-panel .dpmax-tab{
                display:flex!important;justify-content:flex-start!important;align-items:center!important;
                width:100%!important;min-height:58px!important;padding:16px 18px!important;margin:0!important;
                border:1px solid transparent!important;border-radius:13px!important;
                background:transparent!important;color:#aeb9c4!important;
                font:650 14px/1.35 Inter,ui-sans-serif,system-ui,sans-serif!important;text-align:left!important;
                box-shadow:none!important;text-shadow:none!important;filter:none!important;
                transition:background .18s ease,color .18s ease,border-color .18s ease!important
            }
            #dpmax-panel .dpmax-tab:hover{background:#29323b!important;color:#f2f5f8!important;border-color:#3b4651!important}
            #dpmax-panel .dpmax-tab.dp-active{
                background:#344b68!important;color:#f7faff!important;border-color:#49617d!important;
                box-shadow:none!important
            }
            #dpmax-panel .dpmax-tab-label{font-size:14px!important;line-height:1.4!important}
            #dpmax-panel #dpmax-tools{
                grid-column:2!important;grid-row:2!important;min-width:0!important;
                display:flex!important;align-items:center!important;gap:14px!important;
                padding:22px 28px 16px!important;background:#181d22!important;border:0!important
            }
            #dpmax-panel #dpmax-search{
                min-height:50px!important;padding:13px 17px!important;border-radius:12px!important;
                background:#242c34!important;color:#edf2f6!important;border:1px solid #3b4651!important;
                font-size:14px!important;line-height:1.4!important
            }
            #dpmax-panel #dpmax-search::placeholder{color:#8996a3!important}
            #dpmax-panel #dpmax-search:focus{outline:2px solid #627f9e!important;outline-offset:2px!important;box-shadow:none!important}
            #dpmax-panel #dpmax-copy-table,#dpmax-panel #dpmax-api-table{
                min-height:50px!important;padding:12px 20px!important;border-radius:12px!important;
                font-size:13px!important;font-weight:700!important;letter-spacing:.01em!important;
                box-shadow:none!important;text-shadow:none!important;filter:none!important
            }
            #dpmax-panel #dpmax-copy-table{width:82px!important;min-width:82px!important;max-width:82px!important;flex-basis:82px!important;background:#526f91!important;color:#fff!important}
            #dpmax-panel #dpmax-api-table{background:#476d65!important;color:#f5fffb!important}
            #dpmax-panel #dpmax-counts{
                grid-column:2!important;grid-row:3!important;gap:14px!important;
                padding:12px 28px 12px!important;background:#181d22!important;border:0!important
            }
            #dpmax-panel .dpmax-count-card{
                min-height:104px!important;padding:19px 21px!important;border-radius:16px!important;
                background:#222a31!important;border:1px solid #35414c!important
            }
            #dpmax-panel .dpmax-count-value{font-size:30px!important;line-height:1.2!important;color:#f0f4f7!important;font-weight:760!important}
            #dpmax-panel .dpmax-count-label{margin-top:8px!important;font-size:11px!important;letter-spacing:.075em!important;color:#a7b3be!important}
            #dpmax-panel #dpmax-summary{
                grid-column:2!important;grid-row:4!important;padding:10px 30px 14px!important;
                background:#181d22!important;color:#aeb9c4!important;font-size:13px!important;line-height:1.65!important
            }
            #dpmax-panel #dpmax-list{
                grid-column:2!important;grid-row:5!important;min-width:0!important;min-height:0!important;
                padding:10px 28px 28px!important;background:#181d22!important
            }
            #dpmax-panel .dpmax-simple-card,#dpmax-panel .dpmax-item{
                padding:21px 23px!important;margin:0 0 14px!important;border-radius:16px!important;
                background:#222a31!important;border:1px solid #35414c!important;
                transition:background .16s ease,border-color .16s ease!important
            }
            #dpmax-panel .dpmax-simple-card:hover,#dpmax-panel .dpmax-item:hover{
                background:#27313a!important;border-color:#465563!important
            }
            #dpmax-panel .dpmax-simple-name,#dpmax-panel .dpmax-name{
                margin-bottom:9px!important;font-size:15px!important;line-height:1.45!important;
                color:#f0f4f7!important;font-weight:720!important
            }
            #dpmax-panel .dpmax-simple-lines{font-size:13px!important;line-height:1.75!important;color:#c4ced7!important}
            #dpmax-panel .dpmax-meta{gap:8px 16px!important;margin-top:9px!important;font-size:12px!important;line-height:1.6!important}
            #dpmax-panel .dpmax-bottom{margin-top:14px!important;gap:12px!important}
            #dpmax-panel .dpmax-date{font-size:13px!important}
            #dpmax-panel .dpmax-bureau{font-size:11px!important}
            #dpmax-panel .dpmax-fields{
                margin-top:14px!important;padding:15px 17px!important;border-radius:12px!important;
                background:#1b2228!important;border:1px solid #34414b!important
            }
            #dpmax-panel .dpmax-field{gap:14px!important;padding:9px 0!important;line-height:1.55!important}
            #dpmax-panel .dpmax-field-key{font-size:11px!important;color:#9eacb8!important}
            #dpmax-panel .dpmax-field-value{font-size:12px!important;color:#e0e7ed!important}
            #dpmax-panel .dpmax-copy,#dpmax-panel .dpmax-expand,
            #dpmax-panel .dpmax-inquiry-date-button,#dpmax-panel .dpmax-inquiry-date-clear,
            #dpmax-panel .dpmax-inquiry-sort-button,#dpmax-panel .dpmax-inquiry-help-button{
                min-height:42px!important;padding:10px 15px!important;border-radius:10px!important;
                font-size:12px!important;font-weight:650!important;box-shadow:none!important;text-shadow:none!important;filter:none!important;
                transition:background .16s ease,border-color .16s ease,color .16s ease!important
            }
            #dpmax-panel .dpmax-copy{background:#526f91!important;color:#fff!important}
            #dpmax-panel .dpmax-expand{background:#303d49!important;color:#e8eff5!important;border:1px solid #465766!important}
            #dpmax-panel .dpmax-inquiry-date-input{
                min-height:46px!important;padding:11px 14px!important;border-radius:11px!important;
                background:#242c34!important;color:#edf2f6!important;border:1px solid #3c4854!important;font-size:13px!important
            }
            #dpmax-panel .dpmax-inquiry-date-button,#dpmax-panel .dpmax-inquiry-date-clear,#dpmax-panel .dpmax-inquiry-sort-button,#dpmax-panel .dpmax-inquiry-help-button{
                background:#2b3540!important;color:#e4ebf1!important;border:1px solid #43515e!important
            }
            #dpmax-panel .dpmax-empty{padding:38px 24px!important;border-radius:16px!important;background:#222a31!important;color:#aeb9c4!important;font-size:14px!important}
            #dpmax-panel #dpmax-foot{padding:14px 22px!important;background:#20262d!important;border-top:1px solid #343e48!important;color:#94a1ad!important;font-size:11px!important}
            #dpmax-panel button,#dpmax-api-modal button{
                box-shadow:none!important;text-shadow:none!important;filter:none!important;outline-offset:3px!important
            }
            #dpmax-panel button:focus-visible,#dpmax-api-modal button:focus-visible{outline:2px solid #7f9fbd!important}
            #dpmax-panel button:active{transform:translateY(1px)!important}
            #dpmax-panel[data-theme="light"]{
                background:#f4f6f8!important;color:#263443!important;border-color:#dce3e9!important
            }
            #dpmax-panel[data-theme="light"] #dpmax-head,#dpmax-panel[data-theme="light"] #dpmax-foot{
                background:#fff!important;border-color:#e0e6eb!important
            }
            #dpmax-panel[data-theme="light"] #dpmax-head strong{color:#263443!important}
            #dpmax-panel[data-theme="light"] #dpmax-close{background:#edf1f5!important;color:#425366!important}
            #dpmax-panel[data-theme="light"] #dpmax-tabs{background:#edf1f5!important;border-right-color:#dce3e9!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab{color:#5d6c7b!important;background:transparent!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab:hover{background:#e1e9f1!important;color:#30465d!important;border-color:#d7e0e8!important}
            #dpmax-panel[data-theme="light"] .dpmax-tab.dp-active{background:#dce8f6!important;color:#244c78!important;border-color:#c7d8e9!important}
            #dpmax-panel[data-theme="light"] #dpmax-tools,#dpmax-panel[data-theme="light"] #dpmax-counts,
            #dpmax-panel[data-theme="light"] #dpmax-summary,#dpmax-panel[data-theme="light"] #dpmax-list{background:#f4f6f8!important}
            #dpmax-panel[data-theme="light"] #dpmax-search{background:#fff!important;color:#263443!important;border-color:#dce3e9!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-card,#dpmax-panel[data-theme="light"] .dpmax-simple-card,
            #dpmax-panel[data-theme="light"] .dpmax-item{background:#fff!important;border-color:#e0e6eb!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-value,#dpmax-panel[data-theme="light"] .dpmax-simple-name,
            #dpmax-panel[data-theme="light"] .dpmax-name{color:#263443!important}
            #dpmax-panel[data-theme="light"] .dpmax-count-label,#dpmax-panel[data-theme="light"] .dpmax-simple-lines,
            #dpmax-panel[data-theme="light"] .dpmax-meta{color:#657586!important}
            #dpmax-panel[data-theme="light"] .dpmax-fields{background:#f6f8fa!important;border-color:#e0e6eb!important}
            #dpmax-panel[data-theme="light"] .dpmax-field-key{color:#6e7e8e!important}
            #dpmax-panel[data-theme="light"] .dpmax-field-value{color:#304050!important}
            #dpmax-panel[data-theme="light"] .dpmax-copy{background:#496b8f!important;color:#fff!important}
            #dpmax-panel[data-theme="light"] .dpmax-expand{background:#edf2f7!important;color:#3b5269!important;border-color:#d6e0e9!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-input{background:#fff!important;color:#263443!important;border-color:#d5dfe8!important}
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-date-button,#dpmax-panel[data-theme="light"] .dpmax-inquiry-date-clear,
            #dpmax-panel[data-theme="light"] .dpmax-inquiry-sort-button,#dpmax-panel[data-theme="light"] .dpmax-inquiry-help-button{
                background:#edf2f7!important;color:#40566d!important;border-color:#d6e0e9!important
            }
            #dpmax-panel[data-theme="light"] #dpmax-copy-table{background:#496b8f!important;color:#fff!important}
            #dpmax-panel[data-theme="light"] #dpmax-api-table{background:#47756b!important;color:#fff!important}
            #dpmax-panel[data-theme="light"] .dpmax-empty{background:#fff!important;color:#657586!important}
            #dpmax-panel[data-theme="light"] #dpmax-summary{color:#657586!important}
            #dpmax-panel[data-theme="light"] #dpmax-foot{color:#788795!important}
            #dpmax-backdrop{background:rgba(8,12,18,.62)!important;backdrop-filter:blur(6px) saturate(.7)!important;-webkit-backdrop-filter:blur(6px) saturate(.7)!important}
            @media(max-width:760px){
                #dpmax-panel{width:98vw!important;height:95vh!important;max-height:95vh!important;grid-template-columns:190px minmax(0,1fr)!important;border-radius:16px!important}
                #dpmax-panel #dpmax-head{padding:16px 18px!important}
                #dpmax-panel #dpmax-tabs{padding:17px 10px!important;gap:7px!important}
                #dpmax-panel .dpmax-tab{min-height:54px!important;padding:13px 12px!important;font-size:12px!important}
                #dpmax-panel #dpmax-tools,#dpmax-panel #dpmax-counts,#dpmax-panel #dpmax-summary,#dpmax-panel #dpmax-list{padding-left:15px!important;padding-right:15px!important}
                #dpmax-panel .dpmax-count-card{padding:13px!important;min-height:88px!important}
                #dpmax-panel .dpmax-count-value{font-size:24px!important}
                #dpmax-panel .dpmax-simple-card,#dpmax-panel .dpmax-item{padding:16px!important}
            }
            @media(max-width:540px){
                #dpmax-panel{grid-template-columns:142px minmax(0,1fr)!important}
                #dpmax-panel .dpmax-tab{padding:11px 9px!important;font-size:11px!important}
                #dpmax-panel #dpmax-tools{gap:8px!important;flex-wrap:wrap!important}
                #dpmax-panel #dpmax-search{flex:1 1 100%!important}
                #dpmax-panel #dpmax-counts{gap:7px!important}
                #dpmax-panel .dpmax-count-card{padding:10px 8px!important}
                #dpmax-panel .dpmax-count-label{font-size:8px!important}
            }

            /* v1.9.79 — keep the selected button accent visible in every resting state. */
            #dpmax-panel .dpmax-tab,
            #dpmax-panel .dpmax-tab:hover,
            #dpmax-panel .dpmax-tab:focus-visible,
            #dpmax-panel .dpmax-tab.dp-active {
                background:var(--dp-button-bg,#2563eb)!important;
                border-color:var(--dp-button-bg,#2563eb)!important;
                color:var(--dp-button-text,#fff)!important;
            }
            #dpmax-panel .dpmax-tab:hover,
            #dpmax-panel .dpmax-tab:focus-visible {
                background:var(--dp-button-hover,#1d4ed8)!important;
                border-color:var(--dp-button-hover,#1d4ed8)!important;
            }
            #dpmax-panel #dpmax-copy-table,
            #dpmax-panel #dpmax-api-table,
            #dpmax-panel .dpmax-copy,
            #dpmax-panel .dpmax-expand,
            #dpmax-panel .dpmax-inquiry-date-button,
            #dpmax-panel .dpmax-inquiry-date-clear,
            #dpmax-panel .dpmax-inquiry-sort-button,
            #dpmax-panel .dpmax-inquiry-help-button {
                background:var(--dp-button-bg,#2563eb)!important;
                border-color:var(--dp-button-bg,#2563eb)!important;
                color:var(--dp-button-text,#fff)!important;
            }
            #dpmax-panel #dpmax-copy-table:hover:not(:disabled),
            #dpmax-panel #dpmax-api-table:hover,
            #dpmax-panel .dpmax-copy:hover,
            #dpmax-panel .dpmax-expand:hover,
            #dpmax-panel .dpmax-inquiry-date-button:hover,
            #dpmax-panel .dpmax-inquiry-date-clear:hover,
            #dpmax-panel .dpmax-inquiry-sort-button:hover,
            #dpmax-panel .dpmax-inquiry-help-button:hover {
                background:var(--dp-button-hover,#1d4ed8)!important;
                border-color:var(--dp-button-hover,#1d4ed8)!important;
            }
            #dpmax-panel #dpmax-settings-button,
            #dpmax-panel #dpmax-settings-button:hover,
            #dpmax-panel #dpmax-settings-button:focus-visible {
                background:transparent!important;border:0!important;box-shadow:none!important;
            }

        `;
        document.documentElement.appendChild(style);


        // Appearance preference is stored in IndexedDB so it survives refreshes and browser restarts.
        const DP_SETTINGS_DB = 'disputepro-max-browser-settings';
        const DP_SETTINGS_STORE = 'preferences';
        let dpCurrentTheme = 'dark';
        function dpOpenSettingsDb() {
            return new Promise((resolve, reject) => {
                if (!window.indexedDB) return reject(new Error('IndexedDB is unavailable'));
                const request = indexedDB.open(DP_SETTINGS_DB, 1);
                request.onupgradeneeded = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(DP_SETTINGS_STORE)) db.createObjectStore(DP_SETTINGS_STORE);
                };
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error || new Error('Could not open settings database'));
            });
        }
        async function dpReadTheme() {
            const db = await dpOpenSettingsDb();
            try {
                return await new Promise((resolve, reject) => {
                    const request = db.transaction(DP_SETTINGS_STORE, 'readonly').objectStore(DP_SETTINGS_STORE).get('theme');
                    request.onsuccess = () => resolve(request.result === 'light' ? 'light' : 'dark');
                    request.onerror = () => reject(request.error);
                });
            } finally { db.close(); }
        }
        async function dpSaveTheme(theme) {
            const db = await dpOpenSettingsDb();
            try {
                await new Promise((resolve, reject) => {
                    const tx = db.transaction(DP_SETTINGS_STORE, 'readwrite');
                    tx.objectStore(DP_SETTINGS_STORE).put(theme, 'theme');
                    tx.oncomplete = resolve;
                    tx.onerror = () => reject(tx.error);
                    tx.onabort = () => reject(tx.error || new Error('Settings save was aborted'));
                });
            } finally { db.close(); }
        }

        async function dpReadButtonColor() {
            const db = await dpOpenSettingsDb();
            try {
                return await new Promise((resolve, reject) => {
                    const request = db.transaction(DP_SETTINGS_STORE, 'readonly').objectStore(DP_SETTINGS_STORE).get('buttonColor');
                    request.onsuccess = () => resolve(['blue','gray','violet','teal','rose','amber','emerald','indigo','sky','orange'].includes(request.result) ? request.result : 'blue');
                    request.onerror = () => reject(request.error);
                });
            } finally { db.close(); }
        }
        async function dpSaveButtonColor(color) {
            const db = await dpOpenSettingsDb();
            try {
                await new Promise((resolve, reject) => {
                    const tx = db.transaction(DP_SETTINGS_STORE, 'readwrite');
                    tx.objectStore(DP_SETTINGS_STORE).put(color, 'buttonColor');
                    tx.oncomplete = resolve;
                    tx.onerror = () => reject(tx.error);
                    tx.onabort = () => reject(tx.error || new Error('Settings save was aborted'));
                });
            } finally { db.close(); }
        }
        const DP_BUTTON_PALETTES = {
            blue:{background:'#2563eb',hover:'#1d4ed8',text:'#fff',soft:'#dbeafe',softText:'#1d4ed8',border:'#93c5fd'},
            gray:{background:'#64748b',hover:'#475569',text:'#fff',soft:'#e2e8f0',softText:'#334155',border:'#cbd5e1'},
            violet:{background:'#7c3aed',hover:'#6d28d9',text:'#fff',soft:'#ede9fe',softText:'#5b21b6',border:'#c4b5fd'},
            teal:{background:'#0f766e',hover:'#115e59',text:'#fff',soft:'#ccfbf1',softText:'#115e59',border:'#99f6e4'},
            rose:{background:'#be5670',hover:'#a9435c',text:'#fff',soft:'#fce7ed',softText:'#9f3450',border:'#f3b4c4'},
            amber:{background:'#b7791f',hover:'#975f12',text:'#fff',soft:'#fff1cf',softText:'#80520e',border:'#edcf8a'},
            emerald:{background:'#27805e',hover:'#1e684c',text:'#fff',soft:'#d9f4e8',softText:'#176044',border:'#9bd8bd'},
            indigo:{background:'#5968bd',hover:'#4654a4',text:'#fff',soft:'#e6eaff',softText:'#39488f',border:'#b8c1f0'},
            sky:{background:'#287da5',hover:'#206687',text:'#fff',soft:'#dff3fc',softText:'#155b7b',border:'#a5d9ee'},
            orange:{background:'#c46d3d',hover:'#a9572e',text:'#fff',soft:'#ffeadc',softText:'#914321',border:'#efc0a5'}
        };
        let dpCurrentButtonColor = 'blue';
        function dpApplyButtonColor(color) {
            dpCurrentButtonColor = DP_BUTTON_PALETTES[color] ? color : 'blue';
            const palette = DP_BUTTON_PALETTES[dpCurrentButtonColor];
            for (const [key,value] of Object.entries({
                '--dp-button-bg':palette.background,'--dp-button-hover':palette.hover,
                '--dp-button-text':palette.text,'--dp-button-soft':palette.soft,
                '--dp-button-soft-text':palette.softText,'--dp-button-border':palette.border
            })) {
                panel.style.setProperty(key,value);
                launcher.style.setProperty(key,value);
            }
            panel.querySelectorAll('[data-button-color-choice]').forEach(button =>
                button.setAttribute('aria-pressed',String(button.dataset.buttonColorChoice===dpCurrentButtonColor)));
        }
        function dpApplyTheme() {
            dpCurrentTheme = 'dark';
            panel.dataset.theme = 'dark';
            apiModal.dataset.theme = 'dark';
            launcher.dataset.theme = 'dark';
        }

        const backdrop = document.createElement('div');
        backdrop.id = 'dpmax-backdrop';
        let previousBodyOverflow = '';
        let inertPageElements = [];
        function setPanelOpen(open) {
            panel.classList.toggle('dp-open', open);
            backdrop.classList.toggle('dp-visible', open);
            if (open) {
                previousBodyOverflow = document.body.style.overflow;
                document.body.style.overflow = 'hidden';
                inertPageElements = [...document.body.children]
                    .filter(element => !['dpmax-backdrop','dpmax-panel','dpmax-launcher','dpmax-api-modal'].includes(element.id))
                    .map(element => ({element, wasInert:element.inert}));
                inertPageElements.forEach(({element}) => { element.inert = true; });
            } else {
                document.body.style.overflow = previousBodyOverflow;
                inertPageElements.forEach(({element,wasInert}) => { element.inert = wasInert; });
                inertPageElements = [];
            }
        }
        const launcher = document.createElement('button');
        launcher.id = 'dpmax-launcher';
        launcher.type = 'button';
        launcher.textContent = 'DP MAX';
        launcher.addEventListener('click', () => {
            const opening = !panel.classList.contains('dp-open');
            setPanelOpen(opening);
            if (opening) loadNegativeItems();
        });
        backdrop.addEventListener('click', () => {
            const apiModal = document.getElementById('dpmax-api-modal');
            if (apiModal.classList.contains('dp-visible')) apiModal.classList.remove('dp-visible');
            else setPanelOpen(false);
        });

        panel = document.createElement('section');
        panel.id = 'dpmax-panel';
        panel.innerHTML = `
            <div id="dpmax-head"><strong><span class="dpmax-brand-mark" aria-hidden="true">D</span><span class="dpmax-brand-name">DisputePro<span>MAX</span></span><span class="dpmax-version">v1.9.78</span></strong><div style="display:flex;align-items:center;gap:7px"><button id="dpmax-settings-button" type="button" aria-label="Appearance settings" title="Appearance settings" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 8.25a3.75 3.75 0 1 0 0 7.5 3.75 3.75 0 0 0 0-7.5Z"/><path d="m19.4 13.5 1.1.85-1.1 1.9-1.3-.5a7.9 7.9 0 0 1-1.45.84l-.2 1.38h-2.2l-.2-1.38a7.9 7.9 0 0 1-1.65 0l-.2 1.38H10l-.2-1.38a7.9 7.9 0 0 1-1.45-.84l-1.3.5-1.1-1.9 1.1-.85a7.4 7.4 0 0 1 0-1.7l-1.1-.85 1.1-1.9 1.3.5a7.9 7.9 0 0 1 1.45-.84L10 7.33h2.2l.2 1.38a7.9 7.9 0 0 1 1.65 0l.2-1.38h2.2l.2 1.38a7.9 7.9 0 0 1 1.45.84l1.3-.5 1.1 1.9-1.1.85a7.4 7.4 0 0 1 0 1.7Z"/></svg></button><button id="dpmax-close" type="button" aria-label="Close">×</button></div><div id="dpmax-settings-popover" role="group" aria-label="Settings"><div class="dpmax-settings-section"><strong>Appearance</strong><span class="dpmax-settings-label">Button color</span><div class="dpmax-button-color-choice"><button type="button" data-button-color-choice="blue" aria-label="Blue buttons" title="Blue" aria-pressed="true"><i></i></button><button type="button" data-button-color-choice="gray" aria-label="Gray buttons" title="Gray" aria-pressed="false"><i></i></button><button type="button" data-button-color-choice="violet" aria-label="Violet buttons" title="Violet" aria-pressed="false"><i></i></button><button type="button" data-button-color-choice="teal" aria-label="Teal buttons" title="Teal" aria-pressed="false"><i></i></button><button type="button" data-button-color-choice="rose" aria-label="Rose buttons" title="Rose" aria-pressed="false"><i></i></button><button type="button" data-button-color-choice="amber" aria-label="Amber buttons" title="Amber" aria-pressed="false"><i></i></button><button type="button" data-button-color-choice="emerald" aria-label="Emerald buttons" title="Emerald" aria-pressed="false"><i></i></button><button type="button" data-button-color-choice="indigo" aria-label="Indigo buttons" title="Indigo" aria-pressed="false"><i></i></button><button type="button" data-button-color-choice="sky" aria-label="Sky buttons" title="Sky" aria-pressed="false"><i></i></button><button type="button" data-button-color-choice="orange" aria-label="Orange buttons" title="Orange" aria-pressed="false"><i></i></button></div></div></div></div>
            <div id="dpmax-tools">
                <input id="dpmax-search" type="search" aria-label="Search current view" placeholder="Search names, accounts, bureaus…">
                <button id="dpmax-copy-table" type="button" aria-label="Copy current view" title="Copy current view">Copy</button>
                <button id="dpmax-api-table" type="button">Raw Data</button>
            </div>
            <div id="dpmax-counts" aria-live="polite">
                <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-account-count">—</span><span class="dpmax-count-label">Negative Accounts</span></div>
                <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-item-count">—</span><span class="dpmax-count-label">Negative Items</span></div>
                <div class="dpmax-count-card"><span class="dpmax-count-value" id="dpmax-inquiry-count">—</span><span class="dpmax-count-label">Inquiries</span></div>
            </div>
            <div id="dpmax-tabs" role="tablist" aria-label="Data categories">
                <button class="dpmax-tab dp-active" id="dpmax-tab-negatives" type="button" role="tab" aria-selected="true"><span class="dpmax-tab-label">Negatives</span></button>
                <button class="dpmax-tab" id="dpmax-tab-inquiries" type="button" role="tab" aria-selected="false"><span class="dpmax-tab-label">Inquiries</span></button>
                <button class="dpmax-tab" id="dpmax-tab-new-hard-inquiries" type="button" role="tab" aria-selected="false"><span class="dpmax-tab-label">New Hard Inquiries</span></button>
                <button class="dpmax-tab" id="dpmax-tab-new-negative-items" type="button" role="tab" aria-selected="false"><span class="dpmax-tab-label">New Negative Items</span></button>
                <button class="dpmax-tab" id="dpmax-tab-open" type="button" role="tab" aria-selected="false"><span class="dpmax-tab-label">Open Accounts</span></button>
            </div>
            <div id="dpmax-summary">Waiting for API responses…</div>
            <div id="dpmax-list" aria-live="polite"><div class="dpmax-empty">Opening the panel loads the latest negative accounts automatically.</div></div>

        `;
        const apiModal = document.createElement('section');
        apiModal.id = 'dpmax-api-modal';
        apiModal.innerHTML = '<header><strong>Credit Report Data</strong><div id="dpmax-api-actions"><button id="dpmax-api-compare" type="button">Compare bureaus</button><button id="dpmax-api-close" type="button" aria-label="Close">×</button></div></header><div id="dpmax-api-status">Waiting for the DisputePro disputes API endpoint…</div><div id="dpmax-api-content"></div>';
        document.body.append(backdrop, panel, launcher, apiModal);

        const settingsButton = panel.querySelector('#dpmax-settings-button');
        const settingsPopover = panel.querySelector('#dpmax-settings-popover');
        settingsButton.addEventListener('click', () => {
            const isOpen = settingsPopover.classList.toggle('dp-visible');
            settingsButton.setAttribute('aria-expanded', String(isOpen));
        });
        settingsPopover.querySelectorAll('[data-button-color-choice]').forEach(button => {
            button.addEventListener('click', async () => {
                const selectedColor = button.dataset.buttonColorChoice;
                dpApplyButtonColor(selectedColor);
                try { await dpSaveButtonColor(selectedColor); }
                catch (error) { console.warn('[DP MAX] Could not save button color setting:', error); }
            });
        });
        document.addEventListener('pointerdown', event => {
            if (settingsPopover.classList.contains('dp-visible') &&
                !settingsPopover.contains(event.target) && !settingsButton.contains(event.target)) {
                settingsPopover.classList.remove('dp-visible');
                settingsButton.setAttribute('aria-expanded', 'false');
            }
        });
        dpApplyTheme();
        dpReadButtonColor().then(dpApplyButtonColor).catch(error => {
            console.warn('[DP MAX] Could not load saved button color setting:', error);
        });

        apiModal.querySelector('#dpmax-api-close').addEventListener('click', () => apiModal.classList.remove('dp-visible'));
        apiModal.querySelector('#dpmax-api-compare').addEventListener('click', renderCrossBureauDiscrepancies);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            if (apiModal.classList.contains('dp-visible')) apiModal.classList.remove('dp-visible');
            else if (panel.classList.contains('dp-open')) {
                setPanelOpen(false);
            }
        });
        panel.querySelector('#dpmax-api-table').addEventListener('click', loadApiTable);
        list = panel.querySelector('#dpmax-list');
        searchInput = panel.querySelector('#dpmax-search');
        panel.querySelector('#dpmax-copy-table').addEventListener('click', () => copyActiveView());
        panel.querySelector('#dpmax-tab-negatives').addEventListener('click', () => switchView('negatives'));
        panel.querySelector('#dpmax-tab-inquiries').addEventListener('click', () => switchView('inquiries'));
        panel.querySelector('#dpmax-tab-new-hard-inquiries').addEventListener('click', () => switchView('new-hard-inquiries'));
        panel.querySelector('#dpmax-tab-new-negative-items').addEventListener('click', () => switchView('new-negative-items'));
        panel.querySelector('#dpmax-tab-open').addEventListener('click', () => switchView('open'));
        countLabel = panel.querySelector('#dpmax-summary');
        panel.querySelector('#dpmax-close').addEventListener('click', () => {
            setPanelOpen(false);
        });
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
            const selectedReportAccounts = selectedReport?.analysis?.reportData?.accounts ||
                selectedReport?.reportData?.accounts || [];
            const accounts = selectedReportAccounts.map(account => ({
                ...account,
                __reportId: selectedReport.id || '',
                __importedAt: selectedReport.importedAt || '',
                __source: selectedReport.source || ''
            }));
            apiAccountsCache = accounts;
            rebuildOpenAccountMatchIndex();
            const negativeAccounts = accounts.filter(account => getNegativeBureauEntries(account).length > 0);
            latestNegativeAccounts = negativeAccounts;

            status.textContent = 'Newest report · ' + (selectedReport?.importedAt || 'date unavailable') +
                ' · ' + accounts.length + ' accounts · ' + negativeAccounts.length +
                ' negative accounts · historical imports excluded.';

            if (!accounts.length) {
                content.textContent = 'The response loaded, but no accounts were found in the selected report.';
                return;
            }

            const bureauOrder = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
            const sections = [
                {title:'Account identity',fields:[['Account name','accountName'],['Account type','accountType'],['Type detail','typeDetail'],['Portfolio type','portfolioType'],['Responsibility','responsibility'],['Designator','designator']]},
                {title:'Account status',fields:[['Account condition','accountCondition'],['Open / closed','openClosed'],['Negative flag','isNegative'],['Payment status','payStatusText'],['Worst payment status','worstPayStatus']]},
                {title:'Balances and limits',fields:[['Balance','balance'],['Balance reported','balanceReported'],['Credit limit','creditLimit'],['Credit limit reported','creditLimitReported'],['High balance','highBalance'],['High credit reported','highCreditReported'],['Past due','pastDue'],['Past due reported','pastDueReported'],['Monthly payment','monthlyPayment'],['Monthly payment reported','monthlyPaymentReported']]},
                {title:'Payment history totals',fields:[['30-day lates','late30'],['60-day lates','late60'],['90-day lates','late90'],['Late history reported','latesReported'],['Terms','terms'],['Terms in months','termsMonths']]},
                {title:'Dates',fields:[['Date opened','dateOpened'],['Date closed','dateClosed'],['Date reported','dateReported'],['Last payment date','lastPaymentDate'],['First delinquency','dateOfFirstDelinquency']]},
                {title:'Reporting details',fields:[['Original creditor','originalCreditor'],['Subscriber code','subscriberCode'],['Remarks','remarks']]}
            ];
            const accountFields=[['Account name','name'],['Account type','accountType'],['Account category','accountCategory'],['Open status','isOpen'],['Negative flag','isNegative'],['Report source','__source'],['Imported at','__importedAt'],['Credit report ID','__reportId']];
            const hasValue=value=>value!==undefined&&value!==null&&value!=='';
            const makeTable=(headers,rows)=>{
                const table=document.createElement('table'); table.className='dpmax-api-grid';
                const thead=document.createElement('thead'),hr=document.createElement('tr');
                headers.forEach(label=>{const th=document.createElement('th');th.scope='col';th.textContent=label;hr.appendChild(th);});
                thead.appendChild(hr);table.appendChild(thead);
                const tbody=document.createElement('tbody');
                rows.forEach(row=>{const tr=document.createElement('tr');row.forEach(value=>{const td=document.createElement('td');td.textContent=displayApiValue(value);tr.appendChild(td);});tbody.appendChild(tr);});
                table.appendChild(tbody);return table;
            };
            const addSection=(parent,heading,table)=>{
                const section=document.createElement('section');section.className='dpmax-api-section';
                const title=document.createElement('h3');title.className='dpmax-api-section-title';title.textContent=heading;
                section.append(title,table);parent.appendChild(section);
            };
            const isMfsn=String(selectedReport?.source||'').toLowerCase().includes('myfreescore');
            const getNumber=(account,code)=>String(account.bureaus?.[code]?.accountNumber??(isMfsn?'':account.accountNumber)??'').trim();
            const normNumber=value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,'');
            accounts.forEach(account=>{
                const records=bureauOrder.map(code=>({code,data:account.bureaus?.[code]})).filter(x=>x.data&&typeof x.data==='object');
                const groups=new Map();
                records.forEach(entry=>{
                    const num=getNumber(account,entry.code),key=normNumber(num)||'__missing_'+entry.code;
                    if(!groups.has(key))groups.set(key,{number:num,entries:[]});
                    groups.get(key).entries.push(entry);
                });
                // If bureau-level identities differ, show separate records. Missing numbers
                // are isolated by bureau above rather than borrowing the parent number.
                const split=records.length>1&&groups.size>1;
                const views=split?[...groups.values()]:[{number:'',entries:records}];
                views.forEach(group=>{
                    const wrap=document.createElement('article');wrap.className='dpmax-api-account';
                    const short=code=>code==='EXPERIAN'?'EXP':code==='EQUIFAX'?'EQU':'TU';
                    const nums=group.entries.map(x=>getNumber(account,x.code)).filter(Boolean);
                    const commonNum=group.number||(nums[0]||'');
                    const bureauLabel=group.entries.map(x=>short(x.code)).join(' - ');
                    const title=document.createElement('div');title.className='dpmax-api-title';
                    title.textContent=(account.name||account.accountName||'Unnamed account')+(commonNum?' · '+commonNum:'')+(bureauLabel?' · '+bureauLabel:'')+' · '+(account.isOpen===true?'Open':account.isOpen===false?'Closed':'Status not supplied');
                    wrap.appendChild(title);
                    const accountRows=accountFields.filter(([,key])=>hasValue(account[key])).map(([label,key])=>[label,account[key]]);
                    if(commonNum)accountRows.splice(1,0,['Account number',commonNum]);
                    if(accountRows.length)addSection(wrap,'Account-level information',makeTable(['Field','Value'],accountRows));
                    sections.forEach(section=>{
                        const rows=section.fields.map(([label,key])=>[label,...bureauOrder.map(code=>{
                            const entry=group.entries.find(x=>x.code===code);return entry&&hasValue(entry.data[key])?entry.data[key]:'—';
                        })]).filter(row=>row.slice(1).some(value=>value!=='—'));
                        if(rows.length)addSection(wrap,section.title,makeTable(['Field','EQUIFAX','EXPERIAN','TRANSUNION'],rows));
                    });
                    const history=group.entries.map(entry=>{
                        const items=Array.isArray(entry.data.history)?entry.data.history:[];
                        const dates=items.map(x=>String(x?.date||x?.month||'—'));
                        const codes=items.map(x=>String(x?.status??x?.paymentStatus??x?.payStatusText??'—'));
                        return [short(entry.code),dates.join(' · ')||'—',codes.join(' · ')||'—'];
                    }).filter(row=>row[1]!=='—'||row[2]!=='—');
                    if(history.length)addSection(wrap,'Monthly payment history · three bureau rows',makeTable(['Bureau','Months / dates','Payment codes'],history));
                    content.appendChild(wrap);
                });
            });
            if(!negativeAccounts.length){const note=document.createElement('div');note.className='dpmax-api-empty';note.textContent='No bureau records contained negative indicators. The selected report contains '+accounts.length+' accounts.';content.appendChild(note);}

            if (latestDisputesUrl) {
                const disputeUrl = latestDisputesUrl;
                try {
                    const disputePayload = await requestApiJson(disputeUrl, 'Dispute metadata');
                    if (requestGeneration !== clientGeneration || !isActiveClientUrl(requestUrl)) return;
                    const disputeItems = Array.isArray(disputePayload.disputeItems) ? disputePayload.disputeItems : [];
                    status.textContent += ' Disputes endpoint: ' + disputeItems.length + ' separate dispute record(s).';
                } catch (_) {}
            }
        } catch (error) {
            if (requestGeneration !== clientGeneration) return;
            status.textContent = 'Credit-report request failed: ' + error.message;
        }
    }


    function normalizeComparisonValue(value, field) {
        if (value === null || value === undefined || value === '') return '';
        if (typeof value === 'boolean') return value ? 'true' : 'false';
        const raw = String(value).trim();
        if (!raw) return '';
        if (/balance|limit|pastdue|payment|highbalance|late/i.test(field)) {
            const numeric = Number(raw.replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1'));
            if (Number.isFinite(numeric)) return String(numeric);
        }
        if (/date|delinquency/i.test(field)) {
            const timestamp = Date.parse(raw);
            if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString().slice(0,10);
        }
        return raw.toLowerCase().replace(/\s+/g, ' ');
    }

    function renderCrossBureauDiscrepancies() {
        const content = document.getElementById('dpmax-api-content');
        const status = document.getElementById('dpmax-api-status');
        content.replaceChildren();
        const bureauOrder = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
        const fields = [
            ['Balance','balance'],
            ['Credit limit','creditLimit'],
            ['High balance','highBalance'],
            ['Past due','pastDue'],
            ['Monthly payment','monthlyPayment'],
            ['Account status','accountCondition'],
            ['Payment status','payStatusText'],
            ['Account type','accountType'],
            ['Date opened','dateOpened'],
            ['Date closed','dateClosed'],
            ['Date reported','dateReported'],
            ['Last payment date','lastPaymentDate'],
            ['First delinquency date','dateOfFirstDelinquency'],
            ['30-day late count','late30'],
            ['60-day late count','late60'],
            ['90-day late count','late90']
        ];
        const differences = [];
        let comparableAccounts = 0;
        for (const account of apiAccountsCache) {
            const bureaus = account?.bureaus || {};
            const available = bureauOrder.filter(code => bureaus[code] && typeof bureaus[code] === 'object');
            if (available.length < 2) continue;
            comparableAccounts++;
            const mismatches = [];
            for (const [label,key] of fields) {
                const values = available.map(code => ({
                    code,
                    raw: bureaus[code][key],
                    normalized: normalizeComparisonValue(bureaus[code][key], key)
                })).filter(item => item.normalized !== '');
                if (values.length < 2) continue;
                const distinct = new Set(values.map(item => item.normalized));
                if (distinct.size > 1) mismatches.push({label,values});
            }
            if (mismatches.length) differences.push({account,mismatches,available});
        }

        const totalFlags = differences.reduce((sum,item) => sum + item.mismatches.length, 0);
        status.textContent = 'Cross-bureau comparison · ' + comparableAccounts +
            ' accounts with at least two bureau records · ' + differences.length +
            ' accounts with differences · ' + totalFlags + ' field differences.';
        const note = document.createElement('div');
        note.className = 'dpmax-diff-note';
        note.textContent = 'This scanner compares values supplied in the same account record across bureaus. Missing fields are not treated as mismatches. A difference is a review flag, not proof of inaccurate reporting; confirm the underlying report and account identity before disputing.';
        content.appendChild(note);

        const stats = document.createElement('div');
        stats.className = 'dpmax-diff-summary';
        const addStat = (value,label) => {
            const card = document.createElement('div');
            card.className = 'dpmax-diff-stat';
            const strong = document.createElement('strong');
            strong.textContent = String(value);
            const caption = document.createElement('span');
            caption.textContent = label;
            card.append(strong,caption);
            stats.appendChild(card);
        };
        addStat(apiAccountsCache.length,'Accounts scanned');
        addStat(comparableAccounts,'Comparable accounts');
        addStat(differences.length,'Accounts flagged');
        addStat(totalFlags,'Field differences');
        content.appendChild(stats);

        if (!differences.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-api-empty';
            empty.textContent = comparableAccounts
                ? 'No differences found among the compared fields.'
                : 'No accounts contained data from at least two bureaus. The scanner needs multiple bureau records for a comparison.';
            content.appendChild(empty);
            return;
        }

        for (const result of differences) {
            const card = document.createElement('article');
            card.className = 'dpmax-diff-card';
            const header = document.createElement('header');
            const name = document.createElement('span');
            name.className = 'dpmax-diff-name';
            name.textContent = result.account.name || result.account.accountName || 'Unnamed account';
            const tag = document.createElement('span');
            tag.className = 'dpmax-diff-tag';
            tag.textContent = result.mismatches.length + ' DIFFERENCE' + (result.mismatches.length === 1 ? '' : 'S');
            header.append(name,tag);
            card.appendChild(header);

            const table = document.createElement('table');
            table.className = 'dpmax-diff-table';
            const thead = document.createElement('thead');
            const headRow = document.createElement('tr');
            ['Field',...result.available].forEach(label => {
                const th = document.createElement('th');
                th.textContent = label;
                headRow.appendChild(th);
            });
            thead.appendChild(headRow);
            table.appendChild(thead);
            const tbody = document.createElement('tbody');
            result.mismatches.forEach(mismatch => {
                const row = document.createElement('tr');
                const labelCell = document.createElement('td');
                labelCell.className = 'dpmax-diff-field';
                labelCell.textContent = mismatch.label;
                row.appendChild(labelCell);
                result.available.forEach(code => {
                    const cell = document.createElement('td');
                    cell.className = 'dpmax-diff-value';
                    const entry = mismatch.values.find(item => item.code === code);
                    cell.textContent = entry ? displayApiValue(entry.raw) : 'Not reported';
                    row.appendChild(cell);
                });
                tbody.appendChild(row);
            });
            table.appendChild(tbody);
            card.appendChild(table);
            content.appendChild(card);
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

    function hasLatePaymentEvidence(bureau) {
        if (!bureau || typeof bureau !== 'object') return false;
        const lateFields = ['late30', 'late60', 'late90', 'daysLate', 'pastDue', 'pastDueAmount', 'pastDueReported'];
        const hasPositiveValue = value => {
            if (typeof value === 'number') return Number.isFinite(value) && value > 0;
            if (typeof value !== 'string' || !value.trim()) return false;
            const numeric = Number(value.replace(/[$,]/g, '').trim());
            return Number.isFinite(numeric) && numeric > 0;
        };
        if (lateFields.some(key => hasPositiveValue(bureau[key]))) return true;

        const lateText = /late payment|\b\d+\s+days? late\b|past due|delinquen|late(?:\s+|-)payment/i;
        const statusFields = [
            bureau.itemType, bureau.negativeType, bureau.accountCondition,
            bureau.condition, bureau.payStatusText, bureau.payStatus,
            bureau.paymentStatus, bureau.worstPayStatus, bureau.worstStatus,
            bureau.remarks, bureau.comments
        ];
        if (statusFields.some(value => value !== null && value !== undefined &&
            lateText.test(String(value)))) return true;

        // MFSN payment-history codes: C = current; 1-9 = increasing
        // delinquency levels. R1-R9 remarks/history variants are also late codes.
        const history = Array.isArray(bureau.history) ? bureau.history : [];
        return history.some(entry => {
            const status = String(entry?.status ?? entry?.paymentStatus ?? entry?.payStatusText ?? '')
                .trim().toUpperCase();
            return /^(?:[1-9]|R[1-9])$/.test(status) || lateText.test(status);
        });
    }

    function isClosedAccount(account, bureau) {
        const status = String(bureau?.openClosed ?? account?.openClosed ?? '').trim().toLowerCase();
        if (/^(closed|close|paid|paid.?closed)$/.test(status)) return true;
        if (/^(open|active)$/.test(status)) return false;
        if (typeof bureau?.isOpen === 'boolean') return !bureau.isOpen;
        if (typeof account?.isOpen === 'boolean') return !account.isOpen;
        const closeDate = bureau?.dateClosed ?? account?.dateClosed;
        return closeDate !== null && closeDate !== undefined &&
            String(closeDate).trim() !== '' && !/^0{4}-?0{2}-?0{2}$/.test(String(closeDate).trim());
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
            ['Public Record', /public record|judgment|tax lien/]
        ];
        for (const [label, pattern] of rules) {
            if (candidates.some(value => pattern.test(value))) return label;
        }
        const lateEntry = bureauRecords.find(({data}) => hasLatePaymentEvidence(data));
        if (lateEntry) return isClosedAccount(account, lateEntry.data) ? 'LP Closed' : 'LP Open';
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
    function bureauHasNegativeEvidence(bureau, account) {
        if (!bureau || typeof bureau !== 'object') return false;

        // A positive bureau-level flag is sufficient evidence. However, do not
        // let a false flag hide explicit late-payment counts or delinquency codes
        // in the same bureau record (MFSN can provide conflicting fields).
        // Check structured late evidence before honoring an explicit false flag.
        if (bureau.isNegative === true) return true;
        if (hasLatePaymentEvidence(bureau)) return true;

        // For MFSN, false remains authoritative over stale descriptive remarks
        // when there are no structured late-payment indicators.
        const reportSource = String(account?.__reportSource || '').toLowerCase();
        if (reportSource.includes('myfreescore') && bureau.isNegative === false) {
            return false;
        }
        if (typeof bureau.isNegative === 'boolean') return bureau.isNegative;

        const statusFields = [
            bureau.itemType, bureau.negativeType, bureau.accountCondition,
            bureau.condition, bureau.payStatusText,
            bureau.payStatus, bureau.paymentStatus, bureau.worstPayStatus,
            bureau.worstStatus, bureau.remarks, bureau.comments
        ];
        const negativePattern = /collection|charge.?off|charged.?off|bankrupt|foreclos|repossession|public record|judgment|tax lien/i;
        return statusFields.some(value => value !== null && value !== undefined &&
            negativePattern.test(String(value)));
    }

    function getBureauEntries(account) {
        const bureauNames = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
        const bureaus = account?.bureaus || {};
        return bureauNames
            .filter(name => bureaus[name] && typeof bureaus[name] === 'object')
            .map(name => ({code: bureauCode(name), name, data: bureaus[name]}))
            .filter(entry => entry.code);
    }

    function getNegativeBureauEntries(account) {
        return getBureauEntries(account)
            .filter(entry => bureauHasNegativeEvidence(entry.data, account));
    }

    function getNegativeAccounts(payload) {
        const {reports, newest, rows: sourceRows, inquiries} = validateCreditReportsPayload(payload);
        const reportSource = String(newest.source || '');
        const isMfsn = reportSource.toLowerCase().includes('myfreescore');

        let rows;
        if (isMfsn) {
            // MFSN parent objects are not reliable tradeline boundaries. Flatten
            // bureau records across ALL parents, then regroup by their own exact
            // bureau-level account number. This also reunites matching bureaus
            // that MFSN placed in separate parent objects.
            const groups = new Map();
            const standalone = [];

            sourceRows.forEach((account, parentIndex) => {
                const bureauNames = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
                const entries = bureauNames
                    .map(name => ({name, data: account?.bureaus?.[name], account, parentIndex}))
                    .filter(entry => entry.data && typeof entry.data === 'object' && !Array.isArray(entry.data));

                if (!entries.length) {
                    standalone.push({...account, __reportSource: reportSource});
                    return;
                }

                entries.forEach(entry => {
                    const number = String(entry.data.accountNumber || '').trim();
                    // Missing numbers cannot safely establish cross-bureau identity.
                    const key = number
                        ? 'NUMBER|' + number.toLowerCase().replace(/[^a-z0-9]/g, '')
                        : 'MISSING|' + parentIndex + '|' + entry.name;
                    if (!groups.has(key)) groups.set(key, {number, entries: []});
                    groups.get(key).entries.push(entry);
                });
            });

            rows = [...standalone];
            for (const group of groups.values()) {
                const seenBureaus = new Set();
                const hasDuplicateBureau = group.entries.some(entry => {
                    if (seenBureaus.has(entry.name)) return true;
                    seenBureaus.add(entry.name);
                    return false;
                });

                // Never collapse two records from the same bureau just because
                // their masked account numbers happen to match.
                const partitions = hasDuplicateBureau
                    ? group.entries.map(entry => [entry])
                    : [group.entries];

                partitions.forEach(entries => {
                    const first = entries[0];
                    const bureaus = {};
                    entries.forEach(entry => { bureaus[entry.name] = entry.data; });
                    const preferred = entries.find(entry => entry.data.accountName)?.data;
                    rows.push({
                        ...first.account,
                        name: preferred?.accountName || first.account.name || first.account.accountName || 'Unnamed creditor',
                        accountName: preferred?.accountName || first.account.accountName || first.account.name || '',
                        accountNumber: group.number,
                        bureaus,
                        __reportSource: reportSource
                    });
                });
            }
        } else {
            rows = sourceRows.map(account => ({
                ...account,
                __reportSource: reportSource
            }));
        }

        // Include a row only when at least one isolated bureau record qualifies.
        const accounts = rows.filter(account =>
            getNegativeBureauEntries(account).length > 0);
        return {reports, newest, rows, accounts, inquiries, source: 'API'};
    }
    // =========================================================================
    // MODULE 04 — NEGATIVE-ACCOUNT CLASSIFICATION AND PRESENTATION
    // =========================================================================
    function formatNegativeAccount(account) {
        const selected = getNegativeBureauEntries(account);
        const isMfsn = String(account?.__reportSource || '').toLowerCase().includes('myfreescore');
        // Display only the bureau records that independently qualify as negative.
        // This prevents a positive/unrelated bureau tradeline nested under the same
        // parent object from appearing on a negative-account card.
        const displayEntries = selected;

        function groupedReportedValues(getValue, formatValue = value => String(value), missingValue = '-') {
            const groups = new Map();
            displayEntries.forEach(entry => {
                const raw = getValue(entry.data);
                const missing = raw === undefined || raw === null || String(raw).trim() === '';
                const value = missing ? missingValue : formatValue(raw);
                if (!groups.has(value)) groups.set(value, []);
                groups.get(value).push(entry.code);
            });

            return [...groups.entries()].map(([value, codes]) => {
                const uniqueCodes = [...new Set(codes)];
                const sharedByAll = uniqueCodes.length === displayEntries.length && displayEntries.length > 0;
                return sharedByAll ? value : value + ' (' + uniqueCodes.join(' - ') + ')';
            });
        }

        const numberLines = groupedReportedValues(
            data => data.accountNumber ?? data.account,
            value => String(value),
            '-'
        );
        const balanceLines = groupedReportedValues(
            data => data.balance ?? data.currentBalance,
            value => typeof value === 'number'
                ? value.toLocaleString('en-US', {style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2})
                : String(value).trim().startsWith('$') ? String(value) : '$' + String(value),
            '$ -'
        );
        const openedDateLines = groupedReportedValues(
            data => data.dateOpened ?? data.openedDate,
            value => String(value),
            '-'
        ).map(line => 'Opened: ' + line);

        const coverage = [...new Set(selected.map(entry => entry.code))];
        const bureauLabel = coverage.length === 3 ? '3BR' : coverage.join(' - ') || 'Unknown Bureau';
        const bureauTypes = selected.map(entry => ({
            code: entry.code,
            type: negativeType(account, [entry])
        }));
        const uniqueTypes = [...new Set(bureauTypes.map(entry => entry.type))];
        const typeLabel = uniqueTypes.length <= 1
            ? bureauLabel + ' - ' + (uniqueTypes[0] || 'Negative Item')
            : bureauTypes.map(entry => entry.code + ' - ' + entry.type).join(' / ');
        const name = account.name || displayEntries.find(entry => entry.data.accountName)?.data.accountName || 'Unnamed creditor';

        const sections = [
            name,
            ...numberLines,
            ...balanceLines,
            ...openedDateLines,
            ...(selected.length ? [typeLabel] : [])
        ];

        return {
            name,
            text: sections.join('\n'),
            details: sections.slice(1).join('\n')
        };
    }


    // =========================================================================
    // MODULE 05 — MFSN HISTORICAL REPORT COMPARISON
    // =========================================================================
    // Reads only MyFreeScoreNow reports already stored by DisputePro.
    // No local persistence, Apps Script tracker, or separate database is used.
    function isMfsnReport(report) {
        const source = String(report?.source || '').toLowerCase().replace(/[^a-z]/g, '');
        return source === 'myfreescorenow' || source === 'mfsn';
    }

    function mfsnReportAccounts(report) {
        const accounts = report?.analysis?.reportData?.accounts ??
            report?.reportData?.accounts ?? null;
        return Array.isArray(accounts) &&
            accounts.every(account => account && typeof account === 'object' && !Array.isArray(account))
            ? accounts : null;
    }

    function selectMfsnReportPair(payload) {
        const reports = Array.isArray(payload) ? payload :
            (Array.isArray(payload?.reports) ? payload.reports : []);
        const allMfsnReports = reports.filter(report => isMfsnReport(report));
        const mfsnReports = allMfsnReports.filter(report => mfsnReportAccounts(report));
        if (mfsnReports.length < 2) {
            return {error: 'MFSN comparison needs two saved MyFreeScoreNow reports containing analysis.reportData.accounts[]. Found ' +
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

        const sorted = [...mfsnReports].sort((a, b) =>
            (Date.parse(a.importedAt || '') || 0) - (Date.parse(b.importedAt || '') || 0));
        const historyReports = [...allMfsnReports].sort((a, b) =>
            (Date.parse(a.importedAt || '') || 0) - (Date.parse(b.importedAt || '') || 0));
        if (linkedPair) return {...linkedPair, reports: historyReports, pairSource: 'DisputePro progress report'};
        return {current: sorted[sorted.length - 1], previous: sorted[sorted.length - 2],
            reports: historyReports, pairSource: 'Most recent two MFSN imports'};
    }

    function normalizeMfsnIdentityPart(value) {
        return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    }

    function getMfsnBureauRecords(report) {
        const output = [];
        for (const account of mfsnReportAccounts(report) || []) {
            const bureaus = account?.bureaus && typeof account.bureaus === 'object' ? account.bureaus : {};
            for (const bureau of ['EQUIFAX', 'EXPERIAN', 'TRANSUNION']) {
                const data = bureaus[bureau];
                if (!data || typeof data !== 'object' || Array.isArray(data)) continue;

                const name = String(data.accountName || account.name || '').trim();
                // Never borrow the parent account number: MFSN parent objects can
                // contain bureau records belonging to different account identities.
                const number = String(data.accountNumber || '').trim();
                const dateOpened = String(data.dateOpened || account.dateOpened || '').trim();
                const accountType = String(data.accountType || account.accountType || account.accountCategory || '').trim();
                const normalizedNumber = normalizeMfsnIdentityPart(number);
                const maskedNumber = /[x*]/i.test(number);
                let identityKey = '';
                let identityQuality = 'insufficient';

                if (normalizedNumber && !maskedNumber &&
                    normalizedNumber.replace(/[^0-9]/g, '').length >= 7) {
                    identityKey = ['FULL', bureau, normalizedNumber].join('|');
                    identityQuality = 'strong';
                } else if (normalizedNumber && name && dateOpened && accountType) {
                    identityKey = ['MASKED', bureau, normalizeMfsnIdentityPart(name), normalizedNumber,
                        normalizeMfsnIdentityPart(dateOpened), normalizeMfsnIdentityPart(accountType)].join('|');
                    identityQuality = 'composite';
                } else if (!normalizedNumber && name && dateOpened && accountType) {
                    identityKey = ['NO_NUMBER', bureau, normalizeMfsnIdentityPart(name),
                        normalizeMfsnIdentityPart(dateOpened), normalizeMfsnIdentityPart(accountType)].join('|');
                    identityQuality = 'composite';
                }

                output.push({
                    bureau, name: name || 'Unnamed creditor', accountNumber: number,
                    dateOpened, accountType, identityKey, identityQuality,
                    // MFSN's explicit per-bureau boolean is the only safe basis
                    // for a negative-state transition. Missing means unknown.
                    negativeState: typeof data.isNegative === 'boolean' ? data.isNegative : null,
                    data
                });
            }
        }
        return output;
    }

    function makeUniqueMfsnMap(records) {
        const grouped = new Map();
        for (const record of records) {
            if (!record.identityKey) continue;
            if (!grouped.has(record.identityKey)) grouped.set(record.identityKey, []);
            grouped.get(record.identityKey).push(record);
        }
        const unique = new Map();
        const ambiguous = new Set();
        for (const [key, matches] of grouped) {
            if (matches.length === 1) unique.set(key, matches[0]);
            else ambiguous.add(key);
        }
        return {unique, ambiguous};
    }

    function classifyHistoricalNegativeRecord(current, priorReports, currentMap) {
        if (!current.identityKey || currentMap.ambiguous.has(current.identityKey)) {
            return {classification:'Needs Review',
                detail:'Account identity is missing or duplicated in the current report, so its history cannot be matched reliably.'};
        }

        const observations = [];
        for (const report of priorReports) {
            const bureauRecords = getMfsnBureauRecords(report).filter(record => record.bureau === current.bureau);
            const reportMap = makeUniqueMfsnMap(bureauRecords);
            if (reportMap.ambiguous.has(current.identityKey)) {
                return {classification:'Needs Review',
                    detail:'The account identity appears more than once in a prior bureau snapshot.'};
            }
            const match = reportMap.unique.get(current.identityKey);
            if (match) {
                observations.push({
                    status: match.negativeState === true ? 'negative' :
                        match.negativeState === false ? 'positive' : 'unknown',
                    reportId: report.id || '',
                    reportDate: report.importedAt || ''
                });
            } else {
                // A bureau is considered observed only when its records are
                // present in that report. This is not an explicit completeness flag.
                observations.push({
                    status: bureauRecords.length ? 'absent' : 'unknown',
                    reportId: report.id || '',
                    reportDate: report.importedAt || ''
                });
            }
        }

        if (!observations.length) {
            return {classification:'Needs Review',
                detail:'No earlier MFSN snapshots were available to establish the account history.'};
        }

        const latest = observations[observations.length - 1];
        if (latest.status === 'negative') {
            return {classification:null, detail:'Already reported as negative in the immediately preceding available snapshot.'};
        }
        if (latest.status === 'unknown') {
            return {classification:'Needs Review',
                detail:'The most recent prior snapshot does not provide usable coverage for this bureau or account status.'};
        }

        const priorNegativeIndex = observations.map(entry => entry.status).lastIndexOf('negative');
        if (latest.status === 'positive') {
            return {
                classification: priorNegativeIndex >= 0
                    ? 'Reinserted - Previously Positive'
                    : 'Updated to Negative',
                detail: priorNegativeIndex >= 0
                    ? 'This account was negative in an earlier report, later reported as positive, and is negative again now.'
                    : 'This account was previously reported as positive and has now changed to negative.'
            };
        }

        if (latest.status === 'absent') {
            if (priorNegativeIndex >= 0) {
                const afterLastNegative = observations.slice(priorNegativeIndex + 1);
                if (afterLastNegative.some(entry => entry.status === 'unknown')) {
                    return {classification:'Needs Review',
                        detail:'The account was previously negative, but one or more intervening snapshots lack usable bureau coverage.'};
                }
                return {classification:'Reinserted - Previously Deleted',
                    detail:'The account was previously negative and later absent from a snapshot containing records for this bureau. Absence is inferred from report history, not an explicit bureau deletion notice.'};
            }
            if (observations.some(entry => entry.status === 'unknown')) {
                return {classification:'Needs Review',
                    detail:'Earlier snapshots do not provide enough bureau coverage to establish whether this is the first negative appearance.'};
            }
            return {classification:'New Negative',
                detail:'This is the first negative status found in the available report history.'};
        }

        return {classification:'Needs Review',
            detail:'The available report history contains an unknown account status.'};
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

    function comparableMfsnValue(value) {
        if (value === undefined || value === null || value === '') return '';
        if (typeof value === 'object') return JSON.stringify(value);
        return String(value).trim();
    }

    function compareMfsnReports(payload) {
        const pair = selectMfsnReportPair(payload);
        if (pair.error) return {items: [], warning: pair.error, metadata: null};

        const currentRecords = getMfsnBureauRecords(pair.current);
        const previousRecords = getMfsnBureauRecords(pair.previous);
        const currentMap = makeUniqueMfsnMap(currentRecords);
        const orderedReports = Array.isArray(pair.reports) ? pair.reports : [pair.previous, pair.current];
        const currentReportIndex = orderedReports.findIndex(report =>
            (pair.current.id && String(report.id) === String(pair.current.id)) || report === pair.current);
        const priorReports = currentReportIndex >= 0
            ? orderedReports.slice(0, currentReportIndex)
            : orderedReports.filter(report =>
                (Date.parse(report.importedAt || '') || 0) < (Date.parse(pair.current.importedAt || '') || 0));
        const previousMap = makeUniqueMfsnMap(previousRecords);
        const currentCoverage = new Set(currentRecords.map(record => record.bureau));
        const previousCoverage = new Set(previousRecords.map(record => record.bureau));
        const matchedPrevious = new Set();
        const items = [];

        for (const current of currentRecords) {
            if (!current.identityKey) {
                items.push({...current, changeType: 'Identity needs review', changes: [],
                    detail: 'Not compared: a reliable account number or unique creditor + opening date + account type key is unavailable.'});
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
                    items.push({...current, changeType: 'Bureau not covered in previous snapshot', changes: [],
                        detail: 'Cannot classify this as new because the previous snapshot contains no records for this bureau.'});
                } else {
                    items.push({...current, changeType: 'New in current snapshot', changes: [],
                        detail: 'No matching identity was found in the previous MFSN snapshot. This does not mean the account was newly opened.'});
                }
                continue;
            }

            matchedPrevious.add(previous);
            const changes = [];
            for (const [label, field] of MFSN_COMPARE_FIELDS) {
                const before = comparableMfsnValue(previous.data[field]);
                const after = comparableMfsnValue(current.data[field]);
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
                    detail: 'Not confirmed removed. DisputePro does not expose a reliable per-bureau completeness flag.'});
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

        const newNegativeItems = currentRecords
            .filter(record => record.negativeState === true)
            .map(record => {
                const history = classifyHistoricalNegativeRecord(record, priorReports, currentMap);
                return {...record, newNegativeClassification:history.classification,
                    historyDetail:history.detail};
            })
            .filter(record => record.newNegativeClassification)
            .sort((a, b) => a.bureau.localeCompare(b.bureau) || a.name.localeCompare(b.name));

        return {
            items, newNegativeItems, warning,
            metadata: {
                source: 'MyFreeScoreNow',
                currentId: pair.current.id || '', previousId: pair.previous.id || '',
                currentDate: pair.current.importedAt || '', previousDate: pair.previous.importedAt || '',
                pairSource: pair.pairSource,
                historyReports: priorReports.length + 1,
                availableHistoryReports: orderedReports.length,
                currentAccounts: (mfsnReportAccounts(pair.current) || []).length,
                previousAccounts: (mfsnReportAccounts(pair.previous) || []).length,
                currentBureauRecords: currentRecords.length, previousBureauRecords: previousRecords.length,
                currentCoverage: [...currentCoverage], previousCoverage: [...previousCoverage]
            }
        };
    }

    function getReportInquiryRows(report) {
        // Prefer the actual credit-report inquiry array. disputeItems are
        // dispute-workflow records and often omit the original inquiry date.
        const candidates = [
            report?.analysis?.reportData?.inquiries,
            report?.reportData?.inquiries,
            report?.inquiries
        ];
        const source = candidates.find(rows => Array.isArray(rows) && rows.length) ||
            candidates.find(Array.isArray);
        return Array.isArray(source)
            ? source.filter(item => item && typeof item === 'object' && !Array.isArray(item)).map(item => ({...item}))
            : [];
    }

    function inquirySnapshotIdentity(item) {
        const creditor = normalizeCreditor(item?.creditorName || item?.accountName ||
            item?.subscriberName || item?.name || '');
        const bureau = bureauCode(item?.bureau);
        const date = inquiryDateKey(item);
        const type = inquiryType(item);
        if (!creditor || !bureau || !date || !['Hard Inquiry','Soft Inquiry'].includes(type)) return '';
        return [bureau, creditor, date, type].join('|');
    }

    function compareMfsnInquiries(payload) {
        const pair = selectMfsnReportPair(payload);
        if (pair.error) return {available:false, items:[], warning:pair.error, metadata:null};
        const currentRaw = getReportInquiryRows(pair.current);
        const previousRaw = getReportInquiryRows(pair.previous);
        if (!currentRaw.length || !previousRaw.length) {
            return {available:false, items:[], warning:'The selected current/previous reports do not both contain inquiry records.', metadata:null};
        }
        const current = currentRaw.filter(item => inquiryType(item) === 'Hard Inquiry');
        const previous = previousRaw.filter(item => inquiryType(item) === 'Hard Inquiry');
        const currentKeys = current.map(inquirySnapshotIdentity);
        const previousKeys = previous.map(inquirySnapshotIdentity);
        if (currentKeys.some(key => !key) || previousKeys.some(key => !key)) {
            return {available:false, items:[], warning:'Inquiry comparison needs a creditor, bureau, date, and identifiable inquiry type on every hard inquiry. Using the 35-day fallback.', metadata:null};
        }
        // Consume prior matches one at a time so repeated same-day inquiries
        // from the same creditor and bureau are not silently collapsed.
        const previousCounts = new Map();
        previousKeys.forEach(key => previousCounts.set(key, (previousCounts.get(key) || 0) + 1));
        const items = [];
        current.forEach((item,index) => {
            const key = currentKeys[index];
            const priorCount = previousCounts.get(key) || 0;
            if (priorCount > 0) {
                previousCounts.set(key, priorCount - 1);
                return;
            }
            items.push({...item,__newInquirySource:'Previous report comparison'});
        });
        items.sort((a,b) => inquiryDateKey(b).localeCompare(inquiryDateKey(a)));
        return {available:true,items,warning:'',metadata:{
            currentId:pair.current.id || '',previousId:pair.previous.id || '',
            currentDate:pair.current.importedAt || '',previousDate:pair.previous.importedAt || '',
            pairSource:pair.pairSource,currentHardInquiries:current.length,previousHardInquiries:previous.length
        }};
    }

    function updateInquiryCount() {
        const count = latestInquiries.length;
        const node = panel?.querySelector('#dpmax-inquiry-count');
        if (node) node.textContent = String(count);
        const tab = panel?.querySelector('#dpmax-tab-inquiries');
        if (tab) tab.textContent = 'Inquiries';
        updateComparisonTabCounts();
    }

    function updateComparisonTabCounts() {
        const newHardTab = panel?.querySelector('#dpmax-tab-new-hard-inquiries');
        const newNegativeTab = panel?.querySelector('#dpmax-tab-new-negative-items');
        if (newHardTab) newHardTab.textContent = 'New Hard Inquiries (' + getNewHardInquiries().length + ')';
        if (newNegativeTab) newNegativeTab.textContent = 'New Negative Items (' + getNewNegativeItems().length + ')';
    }

    function switchView(view) {
        activeView = ['inquiries','new-hard-inquiries','new-negative-items','open'].includes(view) ? view : 'negatives';
        const tabs = [
            ['negatives', panel.querySelector('#dpmax-tab-negatives')],
            ['inquiries', panel.querySelector('#dpmax-tab-inquiries')],
            ['new-hard-inquiries', panel.querySelector('#dpmax-tab-new-hard-inquiries')],
            ['new-negative-items', panel.querySelector('#dpmax-tab-new-negative-items')],
            ['open', panel.querySelector('#dpmax-tab-open')]
        ];
        tabs.forEach(([key, tab]) => {
            tab.classList.toggle('dp-active', activeView === key);
            tab.setAttribute('aria-selected', String(activeView === key));
        });
        const copyButton = panel.querySelector('#dpmax-copy-table');
        copyButton.setAttribute('aria-label','Copy ' + ({'new-negative-items':'new negative items','new-hard-inquiries':'new hard inquiries',inquiries:'inquiries',open:'open accounts',negatives:'negative items'}[activeView] || 'current view'));
        copyButton.title = copyButton.getAttribute('aria-label');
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

    // Compare inquiries only with accounts positively identified as open.
    const CREDITOR_ALIAS_GROUPS = [
        ['capital one','capitalone','cap1','cap one','capital one bank'],
        ['chase','jpmorgan chase','jp morgan chase','jpmcb','jpmorgan','chase bank'],
        ['citi','citibank','citicards','cbna','citicards cbna'],
        ['bank of america','bofa','boa','bankamericard','bank of america na'],
        ['wells fargo','wellsfargo','wf bank'],
        ['discover','discover bank','discover financial','dfs'],
        ['american express','amex','americanexpress'],
        ['synchrony','synchrony bank','syncb','synchrony financial'],
        ['comenity','comenity bank','comenity capital'],
        ['barclays','barclaycard','barclays bank'],
        ['navy federal','navyfederal','nfcu'],
        ['usaa','usaa federal savings bank'],
        ['pnc','pnc bank'],['us bank','usbank','u.s. bank'],['td bank','td bank usa'],
        ['citizens bank','citizens financial'],['fifth third','53 bank'],['regions bank','regions'],
        ['truist','bb&t','suntrust'],['penfed','pentagon federal'],['ally','ally financial','ally bank'],
        ['gm financial','general motors financial','gmf'],['toyota financial','toyota motor credit','tmcc'],
        ['honda financial','american honda finance','ahfc'],['hyundai capital','hyundai motor finance','hmf'],
        ['ford credit','ford motor credit','fmcc'],['santander','santander consumer'],
        ['credit one','creditone','credit one bank'],['mission lane','missionlane'],
        ['upgrade','upgrade inc'],['avant','avant credit'],['oportun','oportun inc'],
        ['lendingclub','lending club'],['sofi','social finance'],['affirm','affirm inc'],
        ['klarna','klarna bank'],['afterpay','square afterpay'],['paypal','paypal credit']
    ];
    const normalizeCreditor=value=>String(value||'').toLowerCase().normalize('NFKD').replace(/[’']/g,'').replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim().replace(/\\s+/g,' ');
    const compactCreditor=value=>normalizeCreditor(value).replace(/\\s/g,'');
    function accountIsOpen(account,bureau){
        const values=[account?.isOpen,account?.openClosed,account?.status,account?.accountStatus,bureau?.isOpen,bureau?.openClosed,bureau?.openStatus,bureau?.accountStatus,bureau?.status];
        return values.some(v=>v===true||/^(open|opened|active)$/i.test(String(v??'').trim()));
    }
    // Require an explicit open status and reject every derogatory classification.
    // This excludes collections/charge-offs even when their status field says OPEN.
    function getPureOpenAccounts() {
        const result = [];
        for (const account of apiAccountsCache) {
            for (const code of ['EQUIFAX','EXPERIAN','TRANSUNION']) {
                const bureau = account?.bureaus?.[code];
                if (!bureau || !accountIsOpen(account,bureau)) continue;
                const classification = negativeType(account,[{code:bureauCode(code),data:bureau}]);
                if (classification !== 'Negative Item') continue;
                const name = account.name || account.accountName || bureau.accountName || bureau.creditorName || '';
                if (name) result.push({name:String(name),bureau:code,account,data:bureau});
            }
        }
        return result;
    }

    const CREDITOR_STOP_WORDS = new Set(['bank','credit','card','financial','national','services','company','inc','the','of']);

    // Build once per report, not once per inquiry. All normalized names,
    // token sets, and alias-group memberships are retained for fast matching.
    function rebuildOpenAccountMatchIndex() {
        openAccountMatchIndex = getPureOpenAccounts().map(account => {
            const normalized = normalizeCreditor(account.name);
            const compact = compactCreditor(account.name);
            const tokens = new Set(normalized.split(' ').filter(x => x.length > 2 && !CREDITOR_STOP_WORDS.has(x)));
            const exactAliasGroups = new Set();
            const containedAliasGroups = new Set();
            CREDITOR_ALIAS_GROUPS.forEach((aliases, index) => {
                if (aliases.some(alias => compactCreditor(alias) === compact)) exactAliasGroups.add(index);
                if (aliases.some(alias => normalized.includes(normalizeCreditor(alias)))) containedAliasGroups.add(index);
            });
            return {...account, normalized, compact, tokens, exactAliasGroups, containedAliasGroups};
        }).filter(account => account.normalized);
    }

    function getOpenAccountNames() {
        return openAccountMatchIndex;
    }

    function renderOpenAccounts() {
        list.replaceChildren();
        const query = (searchInput?.value || '').trim().toLowerCase();
        const grouped = new Map();
        const bureauOrder = ['TRANSUNION','EQUIFAX','EXPERIAN'];

        for (const account of apiAccountsCache) {
            for (const code of ['EQUIFAX','EXPERIAN','TRANSUNION']) {
                const bureau = account?.bureaus?.[code];
                if (!bureau || !accountIsOpen(account,bureau)) continue;
                const name = String(account.name || account.accountName || bureau.accountName || bureau.creditorName || '').trim();
                if (!name) continue;
                const accountNumber = String(bureau.accountNumber || account.accountNumber || '').trim();
                const digits = accountNumber.replace(/\D/g,'');
                const normalizedName = normalizeCreditor(name);
                const classification = negativeType(account,[{code:bureauCode(code),data:bureau}]);
                const positive = classification === 'Negative Item';
                if (!grouped.has(normalizedName)) grouped.set(normalizedName,[]);
                const candidates = grouped.get(normalizedName);
                // Bureaus sometimes truncate the same account number. Merge
                // only exact matches or exact prefix matches of at least 8 digits.
                let item = digits ? candidates.find(candidate => {
                    if (!candidate.digits) return false;
                    const shorter = Math.min(candidate.digits.length,digits.length);
                    return candidate.digits === digits ||
                        (shorter >= 8 && (candidate.digits.startsWith(digits) || digits.startsWith(candidate.digits)));
                }) : null;
                if (!item) {
                    item = {name,accountNumber,digits,bureaus:[],positive:true};
                    candidates.push(item);
                } else if (digits.length > item.digits.length) {
                    item.accountNumber = accountNumber;
                    item.digits = digits;
                }
                if (!item.bureaus.includes(code)) item.bureaus.push(code);
                item.positive = item.positive && positive;
            }
        }

        const accounts = [...grouped.values()].flat()
            .filter(item => [item.name,item.accountNumber,...item.bureaus].join(' ').toLowerCase().includes(query))
            .sort((a,b) => a.name.localeCompare(b.name));

        if (!accounts.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = apiAccountsCache.length ? 'No open accounts found in the latest report.' : 'Open the panel and load the latest credit report to see open accounts.';
            list.appendChild(empty);
            return;
        }

        accounts.forEach(item => {
            item.bureaus.sort((a,b) => bureauOrder.indexOf(a)-bureauOrder.indexOf(b));
            const row = document.createElement('div');
            row.className = 'dpmax-open-row ' + (item.positive ? 'dpmax-open-row-positive' : 'dpmax-open-row-negative');
            row.textContent = item.name + ' | ' + (item.accountNumber || 'Account # unavailable') + ' | ' + item.bureaus.map(code => code === 'TRANSUNION' ? 'TU' : code === 'EQUIFAX' ? 'EQU' : 'EXP').join(' - ');
            list.appendChild(row);
        });
    }

    function matchInquiryToOpenAccount(inquiry) {
        const name = String(inquiry?.accountName || inquiry?.creditorName || inquiry?.subscriberName || inquiry?.name || '').trim();
        const normalized = normalizeCreditor(name);
        const compact = compactCreditor(name);
        if (!normalized) return {status:'unconnected',matches:[]};

        const inquiryAliasGroups = new Set();
        CREDITOR_ALIAS_GROUPS.forEach((aliases,index) => {
            if (aliases.some(alias => compactCreditor(alias) === compact)) inquiryAliasGroups.add(index);
        });

        const inquiryTokens = normalized.split(' ').filter(x => x.length > 2 && !CREDITOR_STOP_WORDS.has(x));
        const matches = [];
        for (const account of openAccountMatchIndex) {
            let level = 0, reason = '';
            if (normalized === account.normalized || compact === account.compact) {
                level = 3;
                reason = 'Exact name';
            }
            if (!level) {
                for (const group of inquiryAliasGroups) {
                    if (account.exactAliasGroups.has(group)) {
                        level = 3;
                        reason = 'Known abbreviation / alias';
                        break;
                    }
                    if (account.containedAliasGroups.has(group)) {
                        level = 2;
                        reason = 'Known creditor alias';
                        break;
                    }
                }
            }
            if (!level) {
                let overlap = 0;
                for (const token of inquiryTokens) if (account.tokens.has(token)) overlap++;
                if (overlap >= Math.min(2, Math.min(account.tokens.size, inquiryTokens.length)) && overlap > 0) {
                    level = 1;
                    reason = 'Similar creditor name';
                }
            }
            if (level) matches.push({...account,level,reason});
        }
        matches.sort((a,b) => b.level-a.level);
        if (matches.some(x => x.level >= 2)) return {status:'connected',matches:matches.filter(x => x.level >= 2)};
        if (matches.length) return {status:'unconnected',matches};
        return {status:'unconnected',matches:[]};
    }

    function inquiryDateKey(item) {
        const raw = String(item?.inquiryDate || item?.date || item?.dateReported || item?.createdAt || '').trim();
        if (!raw) return '';
        const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (iso) return iso[1] + '-' + iso[2] + '-' + iso[3];
        const us = raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
        if (us) return us[3] + '-' + us[1].padStart(2,'0') + '-' + us[2].padStart(2,'0');
        const parsed = new Date(raw);
        return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0,10);
    }

    function parseInquiryCutoffDate(value) {
        const raw = String(value || '').trim();
        if (!raw) return {valid:true,value:''};
        let year, month, day;
        let match = raw.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
        if (match) {
            month = Number(match[1]); day = Number(match[2]); year = Number(match[3]);
        } else {
            match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
            if (!match) return {valid:false,value:''};
            year = Number(match[1]); month = Number(match[2]); day = Number(match[3]);
        }
        const date = new Date(year, month - 1, day);
        if (year < 1900 || year > 9999 || date.getFullYear() !== year ||
            date.getMonth() !== month - 1 || date.getDate() !== day) return {valid:false,value:''};
        return {valid:true,value:[year,String(month).padStart(2,'0'),String(day).padStart(2,'0')].join('-')};
    }

    function formatInquiryCutoffDate(value) {
        if (!value) return '';
        const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return match ? match[2] + '/' + match[3] + '/' + match[1] : '';
    }

    function getDateDaysAgo(days) {
        const date = new Date();
        date.setHours(0, 0, 0, 0);
        date.setDate(date.getDate() - days);
        return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
    }

    function getNewNegativeItems() {
        if (!latestComparison?.metadata) return [];
        if (Array.isArray(latestComparison.newNegativeItems)) return latestComparison.newNegativeItems;
        return (Array.isArray(latestComparison.items) ? latestComparison.items : [])
            .filter(item => item.negativeState === true &&
                (item.changeType === 'Newly negative' || item.changeType === 'New in current snapshot'))
            .map(item => ({...item, newNegativeClassification:'Needs Review',
                historyDetail:'Historical classification is unavailable in this comparison result.'}))
            .sort((x, y) => x.bureau.localeCompare(y.bureau) || x.name.localeCompare(y.name));
    }

    function renderNewNegativeItems() {
        updateComparisonTabCounts();
        list.replaceChildren();
        if (!latestComparison?.metadata) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = latestComparison?.warning || 'New Negative Items requires two saved MFSN reports for comparison.';
            list.appendChild(empty);
            return;
        }
        const results = getNewNegativeItems();
        const summary = document.createElement('div');
        summary.className = 'dpmax-inquiry-counts';
        const meta = latestComparison.metadata;
        const classificationCounts = ['New Negative','Updated to Negative','Reinserted - Previously Positive',
            'Reinserted - Previously Deleted','Needs Review'].map(label =>
                label + ': ' + results.filter(item => item.newNegativeClassification === label).length);
        summary.textContent = results.length + ' current negative bureau record(s) · ' +
            classificationCounts.join(' · ') + ' · History coverage: ' +
            (meta.availableHistoryReports ?? meta.historyReports ?? 2) + ' saved MFSN report(s) available · ' +
            (meta.historyReports || 2) + ' report(s) through the current snapshot used for classification · Current report: ' +
            (meta.currentId || 'unknown ID') + ' · Previous report: ' + (meta.previousId || 'unknown ID');
        list.appendChild(summary);

        const query = (searchInput?.value || '').trim().toLowerCase();
        const filtered = results.filter(item => {
            const data = item.data || {};
            return [item.name, item.bureau, item.accountNumber, item.accountType,
                data.balance, data.pastDue, data.dateOpened, item.changeType,
                item.newNegativeClassification, item.historyDetail].join(' ').toLowerCase().includes(query);
        });
        if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = results.length ? 'No new negative items match your search.' :
                'No newly negative or newly appearing negative accounts were found between these two MFSN reports.';
            list.appendChild(empty);
            return;
        }
        filtered.forEach(item => {
            const data = item.data || {};
            const card = document.createElement('article');
            card.className = 'dpmax-simple-card';
            const name = document.createElement('div');
            name.className = 'dpmax-simple-name';
            name.textContent = item.name || 'Unnamed creditor';
            const details = document.createElement('div');
            details.className = 'dpmax-simple-lines';
            const lines = [
                item.bureau + ' · ' + item.newNegativeClassification,
                item.historyDetail || '',
                item.accountNumber ? 'Account number: ' + item.accountNumber : '',
                item.accountType ? 'Account type: ' + item.accountType : '',
                item.dateOpened ? 'Date opened: ' + item.dateOpened : '',
                data.balance !== undefined && data.balance !== null ? 'Balance: ' + data.balance : '',
                data.pastDue !== undefined && data.pastDue !== null ? 'Past due: ' + data.pastDue : ''
            ].filter(Boolean);
            details.textContent = lines.join('\\n');
            card.append(name, details);
            list.appendChild(card);
        });
    }

    function getNewHardInquiries() {
        if (latestInquiryComparison?.available) return latestInquiryComparison.items || [];
        const cutoff = selectedNewHardInquirySince || getDateDaysAgo(35);
        return (Array.isArray(latestInquiries) ? latestInquiries : []).filter(item => {
            if (inquiryType(item) !== 'Hard Inquiry') return false;
            const date = inquiryDateKey(item);
            return Boolean(date) && (selectedNewHardInquirySince ? date > cutoff : date >= cutoff);
        }).map(item => ({...item,__newInquirySource:'35-day date fallback'}))
         .sort((a,b) => inquiryDateKey(b).localeCompare(inquiryDateKey(a)));
    }

    function renderNewHardInquiries() {
        updateComparisonTabCounts();
        list.replaceChildren();
        const controls = document.createElement('div');
        controls.className = 'dpmax-inquiry-controls';
        const dateLabel = document.createElement('label');
        dateLabel.className = 'dpmax-inquiry-cutoff';
        dateLabel.textContent = 'Fallback cutoff date';
        const dateInput = document.createElement('input');
        dateInput.type = 'date';
        dateInput.value = selectedNewHardInquirySince;
        dateInput.max = [new Date().getFullYear(), String(new Date().getMonth() + 1).padStart(2,'0'), String(new Date().getDate()).padStart(2,'0')].join('-');
        dateInput.setAttribute('aria-label', 'Fallback cutoff date; used only when report comparison is unavailable');
        dateInput.addEventListener('change', () => {
            selectedNewHardInquirySince = dateInput.value || '';
            renderNewHardInquiries();
        });
        dateLabel.appendChild(dateInput);
        const results = getNewHardInquiries();
        const count = document.createElement('div');
        count.className = 'dpmax-inquiry-counts';
        count.textContent = results.length + ' new hard inquiries · ' + (latestInquiryComparison?.available
            ? 'current vs previous credit report (' + (latestInquiryComparison.metadata.currentId || 'current') +
              ' vs ' + (latestInquiryComparison.metadata.previousId || 'previous') + ')'
            : (selectedNewHardInquirySince ? 'date fallback after ' + selectedNewHardInquirySince : '35-day fallback') +
              ' · ' + (latestInquiryComparison?.warning || 'report comparison unavailable'));
        controls.append(dateLabel, count);
        list.appendChild(controls);

        const query = (searchInput?.value || '').trim().toLowerCase();
        const filtered = results.filter(item => [
            item?.accountName, item?.creditorName, item?.bureau, inquiryDateKey(item)
        ].join(' ').toLowerCase().includes(query));
        if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = results.length
                ? 'No new hard inquiries match your search.'
                : latestInquiryComparison?.available
                    ? 'No new hard inquiries were found when comparing the current and previous credit reports.'
                    : 'No hard inquiries were found within the 35-day fallback period.';
            list.appendChild(empty);
            return;
        }

        const bureauOrder = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
        const groups = new Map();
        filtered.forEach(item => {
            const raw = String(item?.bureau || '').trim();
            const code = bureauCode(raw);
            const bureau = code === 'EQU' ? 'EQUIFAX' : code === 'EXP' ? 'EXPERIAN' :
                code === 'TU' ? 'TRANSUNION' : raw.toUpperCase() || 'BUREAU UNAVAILABLE';
            if (!groups.has(bureau)) groups.set(bureau, []);
            groups.get(bureau).push(item);
        });
        [...groups.keys()].sort((a,b) => {
            const ai = bureauOrder.indexOf(a), bi = bureauOrder.indexOf(b);
            return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
        }).forEach(bureau => {
            const section = document.createElement('section');
            section.className = 'dpmax-inquiry-section';
            const heading = document.createElement('h3');
            heading.className = 'dpmax-inquiry-section-title';
            heading.textContent = bureau;
            groups.get(bureau).forEach(item => {
                const card = document.createElement('article');
                card.className = 'dpmax-simple-card';
                const name = document.createElement('div');
                name.className = 'dpmax-simple-name';
                name.textContent = String(item?.accountName || item?.creditorName || 'Creditor unavailable');
                const date = document.createElement('div');
                date.className = 'dpmax-simple-lines';
                date.textContent = inquiryDateKey(item) + ' · Hard Inquiry · ' + (item.__newInquirySource || 'Report comparison');
                card.append(name, date);
                cards.appendChild(card);
            });
            list.appendChild(section);
        });
    }

    function inquiryIsBeforeCutoff(item) {
        const key = inquiryDateKey(item);
        return !inquiryExcludeFromDate || (Boolean(key) && key < inquiryExcludeFromDate);
    }

    function renderInquiries(inquiries) {
        list.replaceChildren();
        const query = (searchInput?.value || '').trim().toLowerCase();
        const allItems = Array.isArray(inquiries) ? inquiries : [];
        const controls = document.createElement('div');
        controls.className = 'dpmax-inquiry-controls dpmax-inquiry-controls-flat';
        const cutoffLabel = document.createElement('div');
        cutoffLabel.className = 'dpmax-inquiry-cutoff';
        const helpWrap = document.createElement('span');
        helpWrap.className = 'dpmax-inquiry-help-wrap';
        const helpButton = document.createElement('button');
        helpButton.type = 'button';
        helpButton.className = 'dpmax-inquiry-help-button';
        helpButton.textContent = '?';
        helpButton.setAttribute('aria-label','Explain the inquiry date cutoff');
        helpButton.setAttribute('aria-expanded','false');
        const helpTooltip = document.createElement('span');
        helpTooltip.className = 'dpmax-inquiry-help-tooltip';
        helpTooltip.textContent = 'Enter a date to hide inquiries dated on or after that date. Only inquiries with a known date earlier than the selected date remain visible. Leave the date blank to show inquiries from all dates. This is a display filter for the Inquiries view; it does not change or remove information from the credit report.';
        helpTooltip.hidden = true;
        const setHelpOpen = open => {
            helpWrap.dataset.open = String(open);
            helpTooltip.hidden = !open;
            helpButton.setAttribute('aria-expanded',String(open));
        };
        helpButton.addEventListener('mouseenter',() => setHelpOpen(true));
        helpButton.addEventListener('click',() => {
            const opening = helpTooltip.hidden;
            helpWrap.dataset.pinned = String(opening);
            setHelpOpen(opening);
        });
        helpButton.addEventListener('blur',() => {
            if (helpWrap.dataset.pinned !== 'true') setHelpOpen(false);
        });
        helpWrap.addEventListener('mouseenter',() => {
            if (helpWrap.dataset.pinned !== 'true') setHelpOpen(true);
        });
        helpWrap.addEventListener('mouseleave',() => {
            if (helpWrap.dataset.pinned !== 'true') setHelpOpen(false);
        });
        // General UI rule: an open help tooltip closes when the user clicks elsewhere.
        document.addEventListener('pointerdown',event => {
            const currentHelp = panel?.querySelector('.dpmax-inquiry-help-wrap[data-open="true"]');
            if (!currentHelp || currentHelp.contains(event.target)) return;
            currentHelp.dataset.pinned = 'false';
            const button = currentHelp.querySelector('.dpmax-inquiry-help-button');
            const tooltip = currentHelp.querySelector('.dpmax-inquiry-help-tooltip');
            currentHelp.dataset.open = 'false';
            if (button) button.setAttribute('aria-expanded','false');
            if (tooltip) tooltip.hidden = true;
        });
        helpWrap.append(helpButton,helpTooltip);
        const dateWrap = document.createElement('span');
        dateWrap.className = 'dpmax-inquiry-date-wrap';
        const cutoffInput = document.createElement('input');
        cutoffInput.type = 'text';
        cutoffInput.className = 'dpmax-inquiry-date-input';
        cutoffInput.inputMode = 'numeric';
        cutoffInput.autocomplete = 'off';
        cutoffInput.maxLength = 10;
        cutoffInput.placeholder = 'MM/DD/YYYY';
        cutoffInput.value = formatInquiryCutoffDate(inquiryExcludeFromDate);
        cutoffInput.setAttribute('aria-label','Inquiry cutoff date.');
        const nativeDateInput = document.createElement('input');
        nativeDateInput.type = 'date';
        nativeDateInput.className = 'dpmax-inquiry-date-native';
        nativeDateInput.value = inquiryExcludeFromDate;
        nativeDateInput.setAttribute('tabindex','-1');
        nativeDateInput.setAttribute('aria-hidden','true');
        const calendarButton = document.createElement('button');
        calendarButton.type = 'button';
        calendarButton.className = 'dpmax-inquiry-date-button';
        calendarButton.textContent = 'Calendar';
        calendarButton.setAttribute('aria-label','Choose cutoff date from calendar');
        const clearDateButton = document.createElement('button');
        clearDateButton.type = 'button';
        clearDateButton.className = 'dpmax-inquiry-date-clear';
        clearDateButton.textContent = 'Clear';
        clearDateButton.hidden = !inquiryExcludeFromDate;
        const dateHelp = document.createElement('span');
        dateHelp.className = 'dpmax-inquiry-date-help';
        dateHelp.textContent = '';
        const applyCutoffDate = () => {
            const parsed = parseInquiryCutoffDate(cutoffInput.value);
            if (!parsed.valid) {
                cutoffInput.setAttribute('aria-invalid','true');
                dateHelp.textContent = /^\d{2}/.test(cutoffInput.value) && Number(cutoffInput.value.slice(0,2)) > 12
                    ? 'Invalid month. Enter a month from 01 to 12.'
                    : 'Enter a valid date like 04/25/2026.';
                cutoffInput.classList.remove('dp-date-shake');
                void cutoffInput.offsetWidth;
                cutoffInput.classList.add('dp-date-shake');
                window.setTimeout(() => cutoffInput.classList.remove('dp-date-shake'), 380);
                return false;
            }
            cutoffInput.removeAttribute('aria-invalid');
            inquiryExcludeFromDate = parsed.value;
            nativeDateInput.value = parsed.value;
            cutoffInput.value = formatInquiryCutoffDate(parsed.value);
            clearDateButton.hidden = !parsed.value;
            renderInquiries(latestInquiries);
            return true;
        };
        cutoffInput.addEventListener('change',applyCutoffDate);
        cutoffInput.addEventListener('keydown',event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                applyCutoffDate();
                cutoffInput.blur();
            }
        });
        cutoffInput.addEventListener('input',() => {
            const cursor = cutoffInput.selectionStart ?? cutoffInput.value.length;
            const digitsBeforeCursor = cutoffInput.value.slice(0,cursor).replace(/\D/g,'').length;
            let digits = cutoffInput.value.replace(/\D/g,'').slice(0,8);
            let cursorDigitCount = digitsBeforeCursor;

            // A month above 12 is invalid. Keep the user's digits visible and
            // flag the field instead of silently reinterpreting them as a day.
            const monthInvalid = digits.length >= 2 && Number(digits.slice(0,2)) > 12;
            if (digits.length >= 2 && Number(digits.slice(0,2)) === 0) {
                digits = digits.slice(0,1);
                cursorDigitCount = Math.min(cursorDigitCount,1);
            }
            if (digits.length >= 4 && !monthInvalid) {
                const month = Number(digits.slice(0,2));
                const day = Number(digits.slice(2,4));
                const yearText = digits.slice(4,8);
                const year = yearText.length === 4 ? Number(yearText) : null;
                const daysInMonth = month === 2
                    ? (year === null ? 29 : new Date(year,1,29).getMonth() === 1 ? 29 : 28)
                    : [4,6,9,11].includes(month) ? 30 : 31;
                if (day < 1 || day > daysInMonth) {
                    digits = digits.slice(0,2);
                    cursorDigitCount = Math.min(cursorDigitCount,2);
                }
            }
            const formatted = digits.length > 4
                ? digits.slice(0,2) + '/' + digits.slice(2,4) + '/' + digits.slice(4)
                : digits.length > 2
                    ? digits.slice(0,2) + '/' + digits.slice(2)
                    : digits;
            cutoffInput.value = formatted;
            const nextCursor = cursorDigitCount <= 2
                ? cursorDigitCount
                : cursorDigitCount <= 4
                    ? cursorDigitCount + 1
                    : cursorDigitCount + 2;
            cutoffInput.setSelectionRange(nextCursor,nextCursor);
            if (monthInvalid) {
                cutoffInput.setAttribute('aria-invalid','true');
                cutoffInput.classList.remove('dp-date-shake');
                void cutoffInput.offsetWidth;
                cutoffInput.classList.add('dp-date-shake');
                window.setTimeout(() => cutoffInput.classList.remove('dp-date-shake'), 380);
                dateHelp.textContent = 'Invalid month. Enter a month from 01 to 12.';
            } else {
                cutoffInput.removeAttribute('aria-invalid');
                cutoffInput.classList.remove('dp-date-shake');
                dateHelp.textContent = '';
            }
        });
        nativeDateInput.addEventListener('change',() => {
            inquiryExcludeFromDate = nativeDateInput.value || '';
            cutoffInput.value = formatInquiryCutoffDate(inquiryExcludeFromDate);
            cutoffInput.removeAttribute('aria-invalid');
            clearDateButton.hidden = !inquiryExcludeFromDate;
            renderInquiries(latestInquiries);
        });
        calendarButton.addEventListener('click',() => {
            try {
                if (typeof nativeDateInput.showPicker === 'function') nativeDateInput.showPicker();
                else nativeDateInput.click();
            } catch (_) {
                nativeDateInput.click();
            }
        });
        clearDateButton.addEventListener('click',() => {
            inquiryExcludeFromDate = '';
            cutoffInput.value = '';
            nativeDateInput.value = '';
            cutoffInput.removeAttribute('aria-invalid');
            clearDateButton.hidden = true;
            renderInquiries(latestInquiries);
        });
        dateWrap.append(cutoffInput,calendarButton,helpWrap,clearDateButton,nativeDateInput);
        cutoffLabel.append(dateWrap,dateHelp);
        const sortControls = document.createElement('div');
        sortControls.className = 'dpmax-inquiry-sort';
        const statusOptions = [['all','All inquiries'],['connected','Connected'],['unconnected','Unconnected']];
        const currentStatus = statusOptions.find(([value]) => value === inquiryStatusFilter) || statusOptions[0];
        const sortButton = document.createElement('button');
        sortButton.type = 'button';
        sortButton.className = 'dpmax-inquiry-sort-button';
        sortButton.textContent = 'Show: ' + currentStatus[1] + ' ▾';
        sortButton.setAttribute('aria-label','Choose inquiry display: ' + currentStatus[1]);
        sortButton.setAttribute('aria-haspopup','menu');
        sortButton.setAttribute('aria-expanded','false');
        const sortMenu = document.createElement('div');
        sortMenu.className = 'dpmax-inquiry-sort-menu';
        sortMenu.setAttribute('role','menu');
        sortMenu.hidden = true;
        statusOptions.forEach(([value,label]) => {
            const option = document.createElement('button');
            option.type = 'button';
            option.className = 'dpmax-inquiry-sort-option';
            option.setAttribute('role','menuitemradio');
            option.setAttribute('aria-checked',String(inquiryStatusFilter === value));
            option.textContent = (inquiryStatusFilter === value ? '✓ ' : '') + label;
            option.addEventListener('click',() => {
                inquiryStatusFilter = value;
                renderInquiries(latestInquiries);
            });
            sortMenu.appendChild(option);
        });
        sortButton.addEventListener('click',() => {
            const opening = sortMenu.hidden;
            sortMenu.hidden = !opening;
            sortButton.setAttribute('aria-expanded',String(opening));
        });
        sortControls.append(sortButton,sortMenu);
        controls.append(cutoffLabel,sortControls);
        list.appendChild(controls);

        const visible = allItems.filter(item => {
            if (!inquiryIsBeforeCutoff(item)) return false;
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

        const statusRank = {connected:0,unconnected:1};
        const relationshipByInquiry = new Map();
        const classifiedVisible = visible.map(item => {
            const relationship = matchInquiryToOpenAccount(item);
            relationshipByInquiry.set(item,relationship);
            return {item,relationship};
        }).filter(entry => inquiryStatusFilter === 'all' || entry.relationship.status === inquiryStatusFilter)
          .sort((a,b) => statusRank[a.relationship.status] - statusRank[b.relationship.status]);
        if (!classifiedVisible.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = 'No inquiries in this connection category.';
            list.appendChild(empty);
            return;
        }
        const bureauOrder = ['EXPERIAN', 'EQUIFAX', 'TRANSUNION'];
        const groups = new Map();
        classifiedVisible.forEach(({item}) => {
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

            // General UI rule: bureau groups remain permanently expanded; no collapse control.
            const heading = document.createElement('div');
            heading.className = 'dpmax-simple-name';
            heading.textContent = bureau + ' (' + groups.get(bureau).length + ')';
            section.appendChild(heading);

            groups.get(bureau).forEach(item => {
                const relationship = relationshipByInquiry.get(item);
                const card = document.createElement('article');
                card.className = 'dpmax-simple-card dpmax-inquiry-card-' + relationship.status;

                const name = document.createElement('div');
                name.className = 'dpmax-simple-name';
                name.textContent = item.accountName || item.creditorName || 'Unknown creditor';

                const date = item.inquiryDate || item.date || item.dateReported || item.createdAt || '';
                const dateLine = document.createElement('div');
                dateLine.className = 'dpmax-simple-lines';
                dateLine.textContent = date ? 'Date: ' + normalizeDate(date) : 'Date unavailable';

                const marker=document.createElement('div');
                marker.className='dpmax-inquiry-match dpmax-match-'+relationship.status;
                marker.textContent=relationship.status==='connected'?'CONNECTED TO OPEN ACCOUNT':'UNCONNECTED';
                if(relationship.matches.length)marker.title=relationship.matches.map(x=>x.name+' ('+x.bureau+') · '+x.reason).join(' | ');
                card.append(name,dateLine,marker);
                section.appendChild(card);
            });

            list.appendChild(section);
        });
    }

    function copyActiveView() {
        if (activeView === 'new-negative-items') {
            const items = getNewNegativeItems();
            const copied = items.map(item => [
                item.name || 'Unnamed creditor',
                item.newNegativeClassification || 'Needs Review',
                item.bureau || '',
                item.accountNumber ? 'Account number: ' + item.accountNumber : '',
                item.accountType ? 'Account type: ' + item.accountType : '',
                item.dateOpened ? 'Date opened: ' + item.dateOpened : '',
                item.data?.balance !== undefined && item.data?.balance !== null ? 'Balance: ' + item.data.balance : '',
                item.data?.pastDue !== undefined && item.data?.pastDue !== null ? 'Past due: ' + item.data.pastDue : '',
                item.historyDetail || ''
            ].filter(Boolean).join('\n')).join('\n\n');
            if (copied) copyText(copied, panel.querySelector('#dpmax-copy-table'));
            return;
        }
        if (activeView === 'new-hard-inquiries') {
            const bureauOrder = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
            const groups = new Map(bureauOrder.map(bureau => [bureau, []]));
            getNewHardInquiries().forEach(item => {
                const code = bureauCode(String(item?.bureau || '').trim());
                const bureau = code === 'EQU' ? 'EQUIFAX' : code === 'EXP' ? 'EXPERIAN' : code === 'TU' ? 'TRANSUNION' : '';
                if (!bureau) return;
                const creditor = String(item?.accountName || item?.creditorName || '').trim();
                if (creditor) groups.get(bureau).push(creditor + ' ' + inquiryDateKey(item));
            });
            const output = [...groups.entries()].filter(([,rows]) => rows.length)
                .map(([bureau,rows]) => bureau + ':\n' + rows.join('\n')).join('\n\n');
            if (output) copyText(output, panel.querySelector('#dpmax-copy-table'));
            return;
        }
        if (activeView === 'open') {
            const rows = getPureOpenAccounts();
            const text = rows.map(item => [
                item.bureau, item.name,
                item.data.accountNumber || item.account.accountNumber || '',
                item.data.accountType || item.data.type || '',
                item.data.balance ?? ''
            ].filter(Boolean).join(' | ')).join('\n');
            if (text) copyText(text, panel.querySelector('#dpmax-copy-table'));
            return;
        }
        if (activeView === 'inquiries') {
            if (!latestInquiries.length) return;

            const bureauOrder = ['EQUIFAX', 'EXPERIAN', 'TRANSUNION'];
            const grouped = new Map(bureauOrder.map(bureau => [bureau, []]));

            latestInquiries.filter(item => inquiryIsBeforeCutoff(item) &&
                matchInquiryToOpenAccount(item).status === 'unconnected').forEach(item => {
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

    /** Render normalized negative-account cards without bureau grouping. */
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
    async function loadNegativeItems() {
        if (!list) return;
        const requestGeneration = clientGeneration;
        const requestUrl = latestCreditReportsUrl;
        list.replaceChildren();
        const loading = document.createElement('div');
        loading.className = 'dpmax-empty';
        loading.textContent = 'Loading negative accounts…';
        list.appendChild(loading);

        try {
            if (requestUrl) {
                try {
                    const payload = await requestApiJson(requestUrl, 'Credit report');
                    if (requestGeneration !== clientGeneration || !isActiveClientUrl(requestUrl)) return;
                    const {newest, rows, accounts, inquiries} = getNegativeAccounts(payload);
                    apiAccountsCache = rows;
                    rebuildOpenAccountMatchIndex();
                    latestInquiries = inquiries;
                    latestComparison = compareMfsnReports(payload);
                    latestInquiryComparison = compareMfsnInquiries(payload);
                    updateInquiryCount();
                    latestNegativeAccounts = accounts;
                    updateNegativeCounts(accounts);
                    countLabel.textContent = '';
                    render();
                    return;
                } catch (apiError) {
                    if (requestGeneration !== clientGeneration) return;
                    latestInquiries = [];
                    latestComparison = {items: [], warning: 'MFSN comparison unavailable because the credit-reports API request or validation failed.', metadata: null};
                    latestInquiryComparison = {available:false, items:[], warning:'Credit-report comparison unavailable because the API request or validation failed.', metadata:null};
                    updateInquiryCount();
                    const fallbackAccounts = extractNegativeAccountsFromDom();
                    if (fallbackAccounts.length) {
                        latestNegativeAccounts = fallbackAccounts;
                        updateNegativeCounts(fallbackAccounts);
                        countLabel.textContent = 'Source: DOM fallback · ' +
                            fallbackAccounts.length + ' explicitly identified negative account(s) · API issue: ' +
                            apiError.message;
                        render();
                        return;
                    }
                    throw new Error(apiError.message +
                        ' DOM fallback found no safely identifiable negative accounts.');
                }
            }

            latestInquiries = [];
            latestInquiryComparison = {available:false, items:[], warning:'Credit-report comparison unavailable because the credit-report API could not be loaded.', metadata:null};
            updateInquiryCount();
            const fallbackAccounts = extractNegativeAccountsFromDom();
            if (fallbackAccounts.length) {
                latestNegativeAccounts = fallbackAccounts;
                updateNegativeCounts(fallbackAccounts);
                countLabel.textContent = 'Source: DOM fallback · ' +
                    fallbackAccounts.length + ' explicitly identified negative account(s).';
                render();
                return;
            }
            throw new Error('No credit-report API request has been observed, and no compatible account table with explicit negative indicators was found. Wait for the report to load, then reopen the panel.');
        } catch (error) {
            if (requestGeneration !== clientGeneration) return;
            latestNegativeAccounts = [];
            latestInquiries = [];
            updateInquiryCount();
            updateNegativeCounts([]);
            list.replaceChildren();
            const message = document.createElement('div');
            message.className = 'dpmax-empty';
            message.textContent = error.message || 'Unable to load negative accounts.';
            list.appendChild(message);
        }
    }

    // Copy is deliberately downstream of loading: export the exact normalized list shown.
    async function copyNegativeItems() {
        const button = panel.querySelector('#dpmax-copy-table');
        const accounts = latestNegativeAccounts || [];
        if (!accounts.length) {
            button.title = 'No items loaded';
            setTimeout(() => { button.title = button.getAttribute('aria-label') || 'Copy current view'; }, 1200);
            return;
        }

        button.disabled = true;
        button.title = 'Copying…';
        try {
            const copied = negativeAccountsClipboard(accounts);
            if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
                await navigator.clipboard.write([new ClipboardItem({
                    'text/plain': new Blob([copied.plain], {type: 'text/plain'}),
                    'text/html': new Blob([copied.html], {type: 'text/html'})
                })]);
            } else if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(copied.plain);
            } else {
                legacyCopy(copied.plain, () => {});
            }
            button.title = 'Copied';
            button.classList.add('dp-copied');
        } catch (error) {
            button.title = 'Copy failed';
        } finally {
            setTimeout(() => {
                button.title = button.getAttribute('aria-label') || 'Copy current view';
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

    function render() {
        if (!list) return;
        if (activeView === 'new-negative-items') {
            renderNewNegativeItems();
        } else if (activeView === 'new-hard-inquiries') {
            renderNewHardInquiries();
        } else if (activeView === 'inquiries') {
            renderInquiries(latestInquiries);
        } else if (activeView === 'open') {
            renderOpenAccounts();
        } else if (Array.isArray(latestNegativeAccounts)) {
            renderNegativeAccounts(latestNegativeAccounts);
        } else if (!list.children.length) {
            const empty = document.createElement('div');
            empty.className = 'dpmax-empty';
            empty.textContent = 'Open the panel to load the latest negative accounts.';
            list.appendChild(empty);
        }
        const button = panel.querySelector('#dpmax-copy-table');
        if (button) {
            button.disabled = activeView === 'new-negative-items'
            ? getNewNegativeItems().length === 0
            : activeView === 'new-hard-inquiries' ? getNewHardInquiries().length === 0
            : activeView === 'inquiries' ? latestInquiries.length === 0
            : activeView === 'open' ? getPureOpenAccounts().length === 0
            : !(latestNegativeAccounts || []).length;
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
