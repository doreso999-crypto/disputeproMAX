# Manual Regression Test Plan

Run the automated suite with `node --test tests/*.test.cjs` after changes to endpoint detection, response parsing, fallback extraction, classification, or rendering. Then run the applicable manual checks below.

## Test environment

Use a test account or a client record authorized for the task. Avoid putting real consumer information into logs, screenshots, fixtures, or GitHub comments.

## API path

- [ ] Load a client report and confirm the website makes a successful credit-reports request.
- [ ] Open the Negatives panel.
- [ ] Confirm the status identifies **Source: API**.
- [ ] Confirm the newest `importedAt` report is selected.
- [ ] Confirm historical report snapshots are not counted as separate accounts.
- [ ] Confirm only bureau records with their own negative evidence appear in the Negatives panel.
- [ ] Confirm an account-level `isNegative: true` flag does not mark every bureau negative.
- [ ] Confirm an account negative at EX only is displayed as EX only when EQU/TU are positive.
- [ ] Confirm an account negative at EX and EQU, but positive at TU, displays only EX and EQU.
- [ ] Confirm all three bureaus appear when all three have negative evidence.
- [ ] Confirm an account with all-positive bureau records is excluded, even if an account-level flag is true.
- [ ] Confirm an explicit bureau-level `isNegative: false` overrides ambiguous descriptive fields such as `typeDetail: "Unknown - credit extension, review, or collection"`.
- [ ] Confirm `typeDetail` alone is not treated as definitive negative evidence when the bureau-level flag is absent.
- [ ] Confirm a closed, paid, current account with zero late counts and no delinquent history is excluded.
- [ ] Confirm a missing bureau record is never inferred to be negative.
- [ ] Confirm bureau-specific late counts, status text, and payment history are evaluated independently.
- [ ] Confirm bureau-specific account numbers remain associated with the correct bureau.
- [ ] Confirm balance and negative classification display correctly.
- [ ] Confirm the Copy button exports the same normalized records shown in the panel.

## Inquiry extraction

- [ ] Confirm the newest report's direct `inquiries[]` records are included.
- [ ] Confirm SmartCredit records nested at `analysis.reportData.inquiries[]` are included.
- [ ] Confirm alternate `reportData.inquiries[]` records are included.
- [ ] Confirm IdentityIQ/root-level inquiry records remain supported.
- [ ] Confirm records in the newest report's `disputeItems[]` are included only when `itemType === "INQUIRY"` (case-insensitive).
- [ ] Confirm charge-offs, collections, and other non-inquiry dispute items are excluded from the Inquiries tab.
- [ ] Confirm historical reports are not combined with the newest report's inquiry records.
- [ ] Confirm duplicate records with the same ID, or the same creditor/bureau/date, are not counted twice.
- [ ] Confirm separate inquiries from the same creditor and bureau are not collapsed when their dates differ or are unavailable.
- [ ] Confirm creditor mapping supports `creditorName` and `accountName`.
- [ ] Confirm hard/soft mapping supports `isHard`, `isHardInquiry`, and `aiRecommendation.isHardInquiry`.
- [ ] Confirm bureau, date, status, and dispute reason display when supplied.
- [ ] Confirm missing optional inquiry fields display safely without breaking the tab.
- [ ] Confirm an empty direct `inquiries[]` array still displays inquiry dispute records when present.
- [ ] Confirm a report with no records in either source displays a clear empty state and a zero count.
- [ ] Confirm Copy Inquiries exports only inquiry records.
- [ ] Confirm inquiry records do not affect Negative Accounts or Negative Items counts.

## Client isolation and asynchronous response safety

- [ ] Load client A, then navigate to client B in the same tab; confirm A's accounts, inquiries, dispute observations, and counts are cleared.
- [ ] Confirm client B's panel uses only B's observed credit-report URL.
- [ ] Confirm a late response from client A cannot repopulate B's panel.
- [ ] Confirm a route change clears captured endpoints and previous client data before the next client request.
- [ ] Confirm no cross-endpoint account-detail merging occurs.
- [ ] Confirm passive dispute observations are capped at 500 records.
- [ ] Confirm a late response from a previous client is ignored after the active client changes.

## Clipboard integrity

- [ ] Copy Inquiries and confirm columns are separated by actual tab characters and records by actual line breaks.
- [ ] Copy Negative Items and confirm each account is separated by actual line breaks.
- [ ] Confirm TSV export normalizes embedded tabs/newlines inside field values without creating extra columns or rows.

## API failure behavior

Where safely testable, simulate or inspect these conditions without changing production data:

- [ ] No endpoint observed.
- [ ] HTTP 401/403.
- [ ] HTTP 404.
- [ ] HTTP 429.
- [ ] Request timeout.
- [ ] Invalid JSON.
- [ ] Valid JSON with an unexpected response envelope.
- [ ] Valid report with an empty accounts array.

Expected result: a clear status/error message, then conservative DOM fallback where possible. Never silently present an invalid API response as a valid empty report.

## DOM fallback

- [ ] Confirm a semantic table with account name, account number, and explicit negative evidence is recognized.
- [ ] Confirm unrelated tables are ignored.
- [ ] Confirm rows without an account name or account number are ignored.
- [ ] Confirm rows without explicit negative evidence are ignored.
- [ ] Confirm the panel status identifies **Source: DOM fallback**.
- [ ] Confirm the limitation is understood: only rows currently rendered in the page can be extracted.

## Existing feature regression

- [ ] Launcher opens and closes the panel.
- [ ] Opening the panel automatically loads the latest negative accounts.
- [ ] Search field and existing panel controls remain present.
- [ ] API Table still opens and displays account/bureau comparisons and payment history.
- [ ] Dispute metadata remains separate from credit-report account data.
- [ ] Copy Negative Items copies the displayed normalized account list.
- [ ] No duplicate accounts appear from historical imports.

## Release gate

Do not release a version until:

- JavaScript syntax validation and all automated regression tests pass in GitHub Actions.
- The API and fallback paths have been tested on the live application.
- Existing panel behavior has been regression-tested.
- Any changed API schema assumptions are documented.
- No consumer report data or authentication material is included in the commit.
