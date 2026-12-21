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
          try { response.clone().json().then(parsed => { const data = parsed?.data || parsed; if (valid(data)) onReport(withConsumerName(data)); }).catch(() => {}); } catch (_) {}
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
            if (valid(data)) onReport(withConsumerName(data));
          } catch (_) {}
        }
      });
      return originalSend.call(this, body);
    };
  };
  window.SanaAccurateMFSNAdapter = { install, valid };
})();