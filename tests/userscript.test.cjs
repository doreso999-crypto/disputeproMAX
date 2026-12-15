const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const userscriptPath = path.join(__dirname, '..', 'DisputePro-MAX-Negatives-Panel.user.js');
const userscriptSource = fs.readFileSync(userscriptPath, 'utf8');

function createHarness() {
    let clipboardValue = null;
    const window = {
        __DP_MAX_NEGATIVES_INSTALLED__: false,
        history: {
            pushState() {},
            replaceState() {}
        },
        addEventListener() {}
    };
    const document = {
        body: null,
        documentElement: {},
        getElementById() { return null; }
    };
    class FakeXHR {
        open() {}
        send() {}
        addEventListener() {}
    }
    const location = {
        href: 'https://disputepro.net/clients/test-client',
        origin: 'https://disputepro.net',
        pathname: '/clients/test-client',
        search: '',
        hash: ''
    };
    const navigator = {
        clipboard: {
            writeText(value) {
                clipboardValue = value;
                return Promise.resolve();
            }
        }
    };
    const instrumented = userscriptSource.replace(
        '    boot();\n})();',
        `    window.__DP_MAX_TEST_API__ = {
            validateCreditReportsPayload,
            getNegativeBureauEntries,
            formatNegativeAccount,
            classifyApiEndpoint,
            noteClientRequest,
            captureApiEndpoint,
            isActiveClientUrl,
            collect,
            handleObservedApiResponse,
            copyActiveView,
            copyNegativeItems,
            inquiryType,
            copyTable,
            setLatestInquiries(items) { latestInquiries = items; },
            setActiveView(view) { activeView = view; },
            setPanel(value) { panel = value; },
            setNegativeAccounts(items) { window.__DP_MAX_NEGATIVE_ACCOUNTS__ = items; },
            getState() {
                return {
                    activeClientId,
                    clientGeneration,
                    latestCreditReportsUrl,
                    latestDisputesUrl,
                    inquiryCount: latestInquiries.length,
                    negativeCount: (window.__DP_MAX_NEGATIVE_ACCOUNTS__ || []).length,
                    storedDisputeCount: STORE.size
                };
            },
            handlePageNavigation
        };
    })();`
    );
    assert.notEqual(instrumented, userscriptSource, 'test instrumentation anchor must exist');
    const context = vm.createContext({
        window,
        document,
        location,
        navigator,
        XMLHttpRequest: FakeXHR,
        URL,
        AbortController,
        setTimeout() { return 1; },
        clearTimeout() {},
        console
    });
    new vm.Script(instrumented, {filename: 'DisputePro-MAX-Negatives-Panel.user.js'}).runInContext(context);
    return {
        api: window.__DP_MAX_TEST_API__,
        window,
        location,
        get clipboardValue() { return clipboardValue; }
    };
}

function report(overrides = {}) {
    return {
        id: 'synthetic-report',
        source: 'Synthetic',
        importedAt: '2026-12-09T20:33:49.181Z',
        analysis: {reportData: {accounts: []}},
        ...overrides
    };
}

test('userscript parses successfully', () => {
    assert.doesNotThrow(() => new vm.Script(userscriptSource));
});

test('SmartCredit nested inquiries are extracted and historical imports are ignored', () => {
    const {api} = createHarness();
    const payload = {
        reports: [
            report({
                id: 'old-report',
                importedAt: '2026-01-01T00:00:00.000Z',
                analysis: {reportData: {accounts: [], inquiries: [
                    {date: '2025-01-01', bureau: 'EXPERIAN', isHard: true, creditorName: 'OLD CREDITOR'}
                ]}}
            }),
            report({
                source: 'SmartCredit',
                analysis: {reportData: {accounts: [], inquiries: [
                    {date: '2030-04-01', bureau: 'TRANSUNION', isHard: true, creditorName: 'SYNTHETIC BANK A'},
                    {date: '2030-04-01', bureau: 'TRANSUNION', isHard: true, creditorName: 'SYNTHETIC BANK B'}
                ]}}
            })
        ]
    };
    const parsed = api.validateCreditReportsPayload(payload);
    assert.equal(parsed.newest.source, 'SmartCredit');
    assert.deepEqual(Array.from(parsed.inquiries, item => item.creditorName), ['SYNTHETIC BANK A', 'SYNTHETIC BANK B']);
});

test('IdentityIQ root inquiries and inquiry dispute items are supported; non-inquiries are excluded', () => {
    const {api} = createHarness();
    const parsed = api.validateCreditReportsPayload({
        reports: [report({
            source: 'IdentityIQ',
            inquiries: [{date: '2026-02-01', bureau: 'EQUIFAX', creditorName: 'ROOT INQUIRY'}],
            disputeItems: [
                {id: 'inq-1', itemType: 'INQUIRY', accountName: 'DISPUTE INQUIRY', bureau: 'TRANSUNION'},
                {id: 'co-1', itemType: 'CHARGE_OFF', accountName: 'NOT AN INQUIRY'}
            ]
        })]
    });
    assert.deepEqual(Array.from(parsed.inquiries, item => item.accountName || item.creditorName),
        ['ROOT INQUIRY', 'DISPUTE INQUIRY']);
});

test('reportData-level inquiries are supported as a separate known response path', () => {
    const {api} = createHarness();
    const parsed = api.validateCreditReportsPayload({
        reports: [report({
            reportData: {
                accounts: [],
                inquiries: [{date: '2026-03-03', bureau: 'EXPERIAN', creditorName: 'REPORT DATA INQUIRY'}]
            }
        })]
    });
    assert.equal(parsed.inquiries.length, 1);
    assert.equal(parsed.inquiries[0].creditorName, 'REPORT DATA INQUIRY');
});


test('IdentityIQ native inquiries merge matching dispute items instead of doubling the count', () => {
    const {api} = createHarness();
    const native = [
        {date: '2024-10-31', bureau: 'EXPERIAN', creditorName: 'COVERED/MEDALLION BANK', isHard: true},
        {date: '2025-02-23', bureau: 'TRANSUNION', creditorName: 'LOGIX FEDERA', isHard: true},
        {date: '2025-02-23', bureau: 'EXPERIAN', creditorName: 'FD/LOGIX FEDERAL CREDI', isHard: true},
        {date: '2025-02-23', bureau: 'EQUIFAX', creditorName: 'FCTUALDATA', isHard: true},
        {date: '2025-03-10', bureau: 'EXPERIAN', creditorName: 'LOGIX FEDERAL CU', isHard: true},
        {date: '2025-03-12', bureau: 'TRANSUNION', creditorName: 'TD AUTO FIN', isHard: true},
        {date: '2025-03-12', bureau: 'TRANSUNION', creditorName: 'SWKRDCHVTHOK', isHard: true},
        {date: '2025-03-12', bureau: 'EXPERIAN', creditorName: 'BK OF AMER', isHard: true}
    ];
    const disputes = native.map((item, index) => ({
        id: 'dispute-' + index,
        itemType: 'INQUIRY',
        accountName: item.creditorName,
        bureau: item.bureau,
        status: index % 2 ? 'IDENTIFIED' : 'DISPUTED',
        disputeReason: 'Unauthorized hard inquiry',
        aiRecommendation: {isHardInquiry: true}
    }));
    const parsed = api.validateCreditReportsPayload({
        reports: [report({
            source: 'IdentityIQ',
            analysis: {reportData: {accounts: [], inquiries: native}},
            disputeItems: disputes
        })]
    });
    assert.equal(parsed.inquiries.length, 8);
    assert.equal(parsed.inquiries[0].date, '2024-10-31');
    assert.equal(parsed.inquiries[0].status, 'DISPUTED');
    assert.equal(parsed.inquiries[0].disputeReason, 'Unauthorized hard inquiry');
    assert.equal(parsed.inquiries[1].date, '2025-02-23');
    assert.equal(parsed.inquiries[1].status, 'IDENTIFIED');
});

test('duplicate inquiry IDs and anonymous creditor/bureau/date tuples are deduplicated', () => {
    const {api} = createHarness();
    const parsed = api.validateCreditReportsPayload({
        reports: [report({
            inquiries: [
                {id: 'same-id', creditorName: 'A', bureau: 'EXPERIAN', date: '2026-01-01'},
                {id: 'same-id', creditorName: 'A duplicate', bureau: 'EXPERIAN', date: '2026-01-01'},
                {creditorName: 'B', bureau: 'EQUIFAX', date: '2026-02-02'},
                {creditorName: 'B', bureau: 'EQUIFAX', date: '2026-02-02'}
            ]
        })]
    });
    assert.equal(parsed.inquiries.length, 2);
});

test('invalid report envelopes and missing account arrays fail visibly', () => {
    const {api} = createHarness();
    assert.throws(() => api.validateCreditReportsPayload({reports: []}), /no report records/i);
    assert.throws(() => api.validateCreditReportsPayload({reports: [{source: 'Unknown'}]}), /accounts\[\]/i);
    assert.throws(() => api.validateCreditReportsPayload({reports: [report({analysis: {reportData: {accounts: [null]}}})]}), /account objects/i);
    assert.throws(() => api.validateCreditReportsPayload({reports: [null]}), /report records must be objects/i);
});

test('bureau negative evidence is independent and explicit false is authoritative', () => {
    const {api} = createHarness();
    const entries = api.getNegativeBureauEntries({
        isNegative: true,
        bureaus: {
            EXPERIAN: {isNegative: true},
            EQUIFAX: {isNegative: false, accountCondition: 'Collection'},
            TRANSUNION: {accountCondition: 'Current'}
        }
    });
    assert.deepEqual(Array.from(entries, entry => entry.code), ['EXP']);
});

test('negative account formatting contains real line breaks', () => {
    const {api} = createHarness();
    const formatted = api.formatNegativeAccount({
        name: 'SYNTHETIC CREDITOR ALPHA',
        balance: 23546,
        bureaus: {
            EXPERIAN: {isNegative: true, accountNumber: '349993238057'},
            EQUIFAX: {isNegative: true, accountNumber: '3499932380575943'},
            TRANSUNION: {isNegative: false}
        }
    });
    assert.match(formatted.text, /SYNTHETIC CREDITOR ALPHA\n/);
    assert.ok(formatted.text.includes('\n$23,546.00'));
    assert.ok(!formatted.text.includes('\\n'));
});

test('client changes clear client-specific records, endpoint URLs, and generation state', () => {
    const {api, window} = createHarness();
    const clientA = 'https://disputepro.net/api/clients/client-A/credit-reports?full=true';
    const clientB = 'https://disputepro.net/api/clients/client-B/credit-reports?full=true';
    api.noteClientRequest(clientA);
    api.captureApiEndpoint(clientA);
    api.setLatestInquiries([{creditorName: 'CLIENT A INQUIRY'}]);
    api.setNegativeAccounts([{name: 'CLIENT A ACCOUNT'}]);
    api.collect({disputeItems: [{id: 'client-a-item', itemType: 'COLLECTION', accountName: 'CLIENT A'}]});
    const before = api.getState();
    assert.equal(before.activeClientId, 'client-A');
    assert.equal(before.storedDisputeCount, 1);
    api.noteClientRequest(clientB);
    const after = api.getState();
    assert.equal(after.activeClientId, 'client-B');
    assert.ok(after.clientGeneration > before.clientGeneration);
    assert.equal(after.latestCreditReportsUrl, '');
    assert.equal(after.inquiryCount, 0);
    assert.equal(after.negativeCount, 0);
    assert.equal(after.storedDisputeCount, 0);
    assert.equal(window.__DP_MAX_INQUIRIES__.length, 0);
    assert.equal(window.__DP_MAX_NEGATIVE_ACCOUNTS__.length, 0);
    assert.equal(api.isActiveClientUrl(clientA), false);
    assert.equal(api.isActiveClientUrl(clientB), true);
    api.handleObservedApiResponse(clientA, {
        disputeItems: [{id: 'late-client-a', itemType: 'COLLECTION', accountName: 'STALE'}]
    });
    assert.equal(api.getState().storedDisputeCount, 0);
});

test('dispute observation memory is bounded', () => {
    const {api} = createHarness();
    api.noteClientRequest('https://disputepro.net/api/clients/client-A/disputes');
    api.collect({
        disputeItems: Array.from({length: 525}, (_, index) => ({
            id: 'synthetic-' + index,
            itemType: 'COLLECTION',
            accountName: 'SYNTHETIC ' + index,
            dateReported: '2026-01-01'
        }))
    });
    assert.equal(api.getState().storedDisputeCount, 500);
});

test('foreign origins and non-GET requests cannot become active client endpoints', () => {
    const {api} = createHarness();
    assert.equal(api.noteClientRequest('https://evil.example/api/clients/x/credit-reports'), '');
    assert.equal(api.noteClientRequest('https://disputepro.net/api/clients/x/credit-reports', 'POST'), '');
    assert.equal(api.classifyApiEndpoint('https://evil.example/api/clients/x/credit-reports'), null);
});

test('page navigation invalidates previously captured client state', () => {
    const {api, location} = createHarness();
    const url = 'https://disputepro.net/api/clients/client-A/credit-reports';
    api.noteClientRequest(url);
    api.captureApiEndpoint(url);
    api.setLatestInquiries([{creditorName: 'A'}]);
    location.pathname = '/clients/client-B';
    api.handlePageNavigation();
    assert.equal(api.getState().activeClientId, '');
    assert.equal(api.getState().latestCreditReportsUrl, '');
    assert.equal(api.getState().inquiryCount, 0);
});

test('inquiry clipboard export uses actual tabs and newlines', async () => {
    const harness = createHarness();
    const {api} = harness;
    const button = {textContent: 'Copy Inquiries', classList: {add() {}, remove() {}}};
    api.setPanel({querySelector() { return button; }});
    api.setActiveView('inquiries');
    api.setLatestInquiries([{
        creditorName: 'SYNTHETIC BANK A',
        bureau: 'TRANSUNION',
        isHard: true,
        date: '2030-04-01'
    }]);
    api.copyActiveView();
    await Promise.resolve();
    assert.ok(harness.clipboardValue.includes('\t'));
    assert.ok(harness.clipboardValue.includes('\n'));
    assert.ok(!harness.clipboardValue.includes('\\t'));
    assert.ok(!harness.clipboardValue.includes('\\n'));
});

test('hard and soft inquiry indicators map consistently', () => {
    const {api} = createHarness();
    assert.equal(api.inquiryType({isHard: true}), 'Hard Inquiry');
    assert.equal(api.inquiryType({isHard: false}), 'Soft Inquiry');
    assert.equal(api.inquiryType({aiRecommendation: {isHardInquiry: true}}), 'Hard Inquiry');
    assert.equal(api.inquiryType({type: 'Soft Inquiry'}), 'Soft Inquiry');
});

test('Copy Negative Items exports account blocks with real line breaks', async () => {
    const harness = createHarness();
    const {api} = harness;
    const button = {textContent: 'Copy Negative Items', classList: {add() {}, remove() {}}};
    api.setPanel({querySelector() { return button; }});
    api.setNegativeAccounts([
        {name: 'SYNTHETIC CREDITOR ALPHA', balance: 100, bureaus: {EXPERIAN: {isNegative: true, accountNumber: '111'}}},
        {name: 'SYNTHETIC CREDITOR BETA', balance: 200, bureaus: {EQUIFAX: {isNegative: true, accountNumber: '222'}}}
    ]);
    await api.copyNegativeItems();
    assert.ok(harness.clipboardValue.includes('SYNTHETIC CREDITOR ALPHA'));
    assert.ok(harness.clipboardValue.includes('SYNTHETIC CREDITOR BETA'));
    assert.ok(harness.clipboardValue.includes('\n\n'));
    assert.ok(!harness.clipboardValue.includes('\\n'));
});

test('generic TSV export normalizes embedded whitespace and uses real separators', async () => {
    const harness = createHarness();
    const {api} = harness;
    const button = {textContent: 'Copy', classList: {add() {}, remove() {}}};
    api.setPanel({querySelector() { return button; }});
    api.copyTable([{key: 'group-1', records: [{accountName: 'TEST', remarks: 'line one\tline two\nline three'}]}]);
    await Promise.resolve();
    assert.ok(harness.clipboardValue.includes('\t'));
    assert.ok(harness.clipboardValue.includes('\n'));
    assert.ok(harness.clipboardValue.includes('line one line two line three'));
    assert.ok(!harness.clipboardValue.includes('\\t'));
    assert.ok(!harness.clipboardValue.includes('\\n'));
});
