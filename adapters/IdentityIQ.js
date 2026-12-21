/* Sana Accurate — IdentityIQ adapter
 * Captures the live JSONP report callback on member.identityiq.com.
 * Does not use sample report values, pdt IDs, cookies, or session tokens.
 */
(() => {
  'use strict';
  const PAGE = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const HOST = PAGE.location.hostname === 'identityiq.com' || PAGE.location.hostname.endsWith('.identityiq.com');
  const BUREAU = { TU: 'TU', TUC: 'TU', TRANSUNION: 'TU', EQ: 'EFX', EFX: 'EFX', EQUIFAX: 'EFX', EXP: 'EXP', EX: 'EXP', EXPERIAN: 'EXP' };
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
  const normalize = payload => {
    let root = payload;
    if (typeof root === 'string') {
      const raw = root.trim().replace(/^JSON_CALLBACK\s*\(/, '').replace(/\);?\s*$/, '');
      try { root = JSON.parse(raw); } catch (_) { return null; }
    }
    const components = root?.BundleComponents?.BundleComponent;
    if (!Array.isArray(components)) return null;
    const reports = components.map(item => item?.TrueLinkCreditReportType).filter(Boolean);
    const partitions = reports.flatMap(report => Array.isArray(report.TradeLinePartition) ? report.TradeLinePartition : []);
    let rawTradeCount = 0;
    for (const partition of partitions) {
      const trades = Array.isArray(partition?.Tradeline) ? partition.Tradeline : partition?.Tradeline ? [partition.Tradeline] : [];
      rawTradeCount += trades.length;
    }
    if (!partitions.length) return null;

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
    const reportHistory = readReportHistory();
    return {
      finalAccountDetails: {
        negative: { open: negativeOpen.filter(a => !negativeMixed.includes(a)), closed: negativeClosed.filter(a => !negativeMixed.includes(a)), mixed: negativeMixed },
        positive: { open: positiveOpen }
      },
      allInquiries: [],
      consumerName: extractConsumerName(root),
      pullHistroy: reportHistory,
      idiqMetadata: { source: 'IdentityIQ', inquiryDetailsAvailable: false, publicRecordsAvailable: false,
        captureDiagnostics: { componentCount: components.length, reportComponentCount: reports.length, partitionCount: partitions.length,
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
          onReport(normalized);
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