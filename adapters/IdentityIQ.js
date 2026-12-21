/* Sana Accurate — IdentityIQ adapter
 * Captures the live JSONP report callback on member.identityiq.com.
 * Does not use sample report values, pdt IDs, cookies, or session tokens.
 */
(() => {
  'use strict';
  const HOST = location.hostname === 'identityiq.com' || location.hostname.endsWith('.identityiq.com');
  const BUREAU = { TU: 'TU', TUC: 'TU', TRANSUNION: 'TU', EQ: 'EFX', EFX: 'EFX', EQUIFAX: 'EFX', EXP: 'EXP', EX: 'EXP', EXPERIAN: 'EXP' };
  const text = value => {
    if (value == null) return '';
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.map(text).filter(Boolean).join(' ');
    if (typeof value === 'object') return text(value.$ ?? value['#text'] ?? value.value ?? value['@description'] ?? value['@abbreviation'] ?? value.Description ?? value.description ?? '');
    return '';
  };
  const get = (obj, key) => obj && obj[key] != null ? obj[key] : '';
  const normalize = payload => {
    let root = payload;
    if (typeof root === 'string') {
      const raw = root.trim().replace(/^JSON_CALLBACK\s*\(/, '').replace(/\);?\s*$/, '');
      try { root = JSON.parse(raw); } catch (_) { return null; }
    }
    const components = root?.BundleComponents?.BundleComponent;
    if (!Array.isArray(components)) return null;
    const merged = components.find(item => text(item?.Type) === 'MergeCreditReports')?.TrueLinkCreditReportType;
    if (!merged || !Array.isArray(merged.TradeLinePartition)) return null;

    const grouped = new Map();
    for (const partition of merged.TradeLinePartition) {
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
        const payStatus = text(trade?.PayStatus) || text(trade?.GrantedTrade?.WorstPayStatus) || 'Unknown';
        const condition = text(trade?.AccountCondition);
        const openClosed = text(trade?.OpenClosed);
        const statusSource = (payStatus + ' ' + condition + ' ' + text(trade?.Remark)).toUpperCase();
        const negative = !/\bCURRENT\b/.test(payStatus.toUpperCase()) ||
          /DELINQUENT|LATE|COLLECTION|CHARGE.?OFF|DEROGATORY|REPOSSESSION|BANKRUPTCY|PAST DUE/.test(statusSource);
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
        const remarks = [payStatus, condition, text(trade?.Remark), text(trade?.GrantedTrade?.WorstPayStatus)].filter(Boolean);
        account.comments[bureau] = [...new Set(remarks)].map(description => ({ description }));
      }
    }
    const accounts = [...grouped.values()];
    const negative = accounts.filter(a => Object.values(a.isNegative).includes('negative'));
    const positiveOpen = accounts.filter(a => Object.values(a.isNegative).every(v => v !== 'negative') && Object.values(a.accountOpen).includes('OPEN'));
    const negativeOpen = negative.filter(a => Object.values(a.accountOpen).includes('OPEN'));
    const negativeClosed = negative.filter(a => Object.values(a.accountOpen).includes('CLOSED'));
    const negativeMixed = negative.filter(a => Object.values(a.accountOpen).includes('OPEN') && Object.values(a.accountOpen).includes('CLOSED'));
    return {
      finalAccountDetails: {
        negative: { open: negativeOpen.filter(a => !negativeMixed.includes(a)), closed: negativeClosed.filter(a => !negativeMixed.includes(a)), mixed: negativeMixed },
        positive: { open: positiveOpen }
      },
      allInquiries: [],
      pullHistroy: [],
      idiqMetadata: { source: 'IdentityIQ', inquiryDetailsAvailable: false, publicRecordsAvailable: false }
    };
  };
  const install = onReport => {
    if (!HOST || typeof onReport !== 'function' || window.__SANA_IDIQ_CAPTURE_INSTALLED__) return;
    window.__SANA_IDIQ_CAPTURE_INSTALLED__ = true;
    let currentCallback = typeof window.JSON_CALLBACK === 'function' ? window.JSON_CALLBACK : null;
    const dispatch = function(payload) {
      try {
        const normalized = normalize(payload);
        if (normalized) onReport(normalized);
      } catch (_) {}
      if (typeof currentCallback === 'function') return currentCallback.apply(this, arguments);
    };
    try {
      Object.defineProperty(window, 'JSON_CALLBACK', {
        configurable: true,
        enumerable: true,
        get() { return dispatch; },
        set(fn) { if (typeof fn === 'function' && fn !== dispatch) currentCallback = fn; }
      });
    } catch (_) {
      const existing = window.JSON_CALLBACK;
      if (typeof existing === 'function') window.JSON_CALLBACK = function(payload) {
        const normalized = normalize(payload);
        if (normalized) onReport(normalized);
        return existing.apply(this, arguments);
      };
    }
  };
  window.SanaAccurateIDIQAdapter = { install, normalize };
})();