# API Extraction — Technical Notes

## Observed primary endpoint

The current script recognizes the following route pattern from requests made by the DisputePro application:

```http
GET /api/clients/{clientId}/credit-reports
```

The URL is captured from the active page's own successful Fetch or XMLHttpRequest traffic. The script does not construct a client ID or guess an endpoint URL.

The current implementation also recognizes:

```http
GET /api/clients/{clientId}/disputes
```

The disputes response is kept separate from the credit-report source. It is used for dispute-specific metadata and the existing API observation status.

## Known response envelope

The primary endpoint has been observed returning either:

```json
{
  "reports": [
    {
      "id": "synthetic-report-id",
      "importedAt": "2026-01-01T00:00:00Z",
      "analysis": {
        "reportData": {
          "accounts": []
        }
      }
    }
  ]
}
```

or a top-level array of report objects.

The parser supports account arrays at either:

- `reports[n].analysis.reportData.accounts[]`
- `reports[n].reportData.accounts[]`

The newest report is selected by `importedAt`. Historical imports are not combined, because they may contain duplicate tradelines from prior snapshots. The selected report must contain an `accounts[]` array at one of the supported paths; an empty array is valid, but a missing or malformed array is an error.

## Account selection

An account is included only when at least one bureau record in `account.bureaus` independently has negative evidence. A bureau-level `isNegative` boolean is authoritative in both directions. An explicit `false` is not overridden by descriptive fields. Account-level `isNegative` does not mark all bureaus negative. If the bureau flag is missing, only documented bureau-specific status, late-count, or payment-history evidence rules may qualify it.

## Inquiry source paths

Inquiry records are extracted only from the newest report. Supported locations are:

- `reports[n].inquiries[]` (root-level provider records).
- `reports[n].analysis.reportData.inquiries[]` (observed SmartCredit structure).
- `reports[n].reportData.inquiries[]` (alternate report-data structure).
- `reports[n].disputeItems[]` filtered to `itemType === "INQUIRY"` (case-insensitive).

The parser combines these known locations and deduplicates by record ID, or by creditor/bureau/date when no ID exists. Other item types are excluded. The provider's `source` value is retained as provenance; it is not used to guess an unverified schema.

## Client isolation

The script extracts the client ID from the observed same-origin `/api/clients/{clientId}/...` request path. When a different client ID is observed, client-scoped endpoints, inquiry/account arrays, dispute observations, and counters are reset. Responses and in-flight loads associated with a previous client are ignored. A page-route change also invalidates the current state. The script does not merge account details across cached endpoints or client IDs. Passive dispute observations are capped at 500 records to keep memory use bounded.

## API request policy

The shared `requestApiJson()` helper:

- Accepts only recognized same-origin credit-reports or disputes routes.
- Uses GET.
- Reuses the active browser session with `credentials: 'include'`.
- Requests JSON and disables cached responses.
- Aborts after 20 seconds.
- Distinguishes HTTP errors, timeout, and invalid JSON.

The script does not add guessed authentication headers or attempt to bypass access controls.

## Endpoint and schema changes

| Symptom | Likely cause | Investigation |
|---|---|---|
| Endpoint not observed | Website route or loading sequence changed | Inspect Network and confirm the report request |
| HTTP 401/403 | Session expired or permission changed | Reload/re-authenticate through the website |
| HTTP 404 | Endpoint route changed | Inspect the new successful request URL |
| HTTP 429 | Rate limiting | Reduce repeat requests; do not retry aggressively |
| Invalid JSON | Error page, HTML response, or API format change | Inspect response headers and sanitized body shape |
| Missing `reports[]` | Response envelope changed | Update the validator and fixture |
| Missing `accounts[]` | Report data path changed | Inspect the newest report object |
| Inquiries missing for one provider | Provider uses another nesting path or field names | Inspect that provider's sanitized report structure and add a tested adapter/path |
| Data appears to belong to a previous client | Client navigation or request lifecycle changed | Verify the client ID in the observed URL and confirm state-reset tests pass |
| Empty account list | Valid report with no accounts, or changed account flags | Verify source response before changing filters |

## DOM fallback contract

The fallback is intentionally conservative. It only accepts semantic HTML tables containing:

- A recognizable account-name/creditor-name column.
- A recognizable account-number column.
- An explicit negative flag, or a status/type/remarks column containing a recognized negative classification.

It does not infer negative status from a balance, account age, creditor name, or unrelated page text.

If the live website uses non-semantic div-based or virtualized tables, this fallback may return no records. That is preferable to silently returning unrelated or incorrectly classified data. A site-specific adapter should only be added after inspecting the actual rendered structure.

## Safe diagnostic procedure

1. Open browser DevTools → Network.
2. Filter for `credit-reports`.
3. Select the request initiated by the website itself.
4. Confirm request method, URL path, status, and response shape.
5. Inspect whether the response contains all report records or uses pagination.
6. Use sanitized examples only when documenting schema changes.

Never copy real consumer names, account numbers, addresses, dates of birth, report IDs, tokens, cookies, or full report payloads into source control, issue trackers, or test fixtures.
