# DisputePro MAX — Architecture

## Design goals

- Prefer structured API responses over rendered page markup.
- Fail visibly when an API response does not match the expected structure.
- Use DOM extraction only as a conservative fallback.
- Keep source acquisition separate from account classification and presentation.
- Avoid storing credentials or report data outside the active page session.
- Keep changes small enough to validate and review.

## Runtime flow

```text
DisputePro page
    |
    +--> Fetch/XHR observer
    |       |
    |       +--> Capture same-origin credit-reports/disputes endpoint URLs
    |       +--> Scope endpoint observations to the active client ID
    |
    +--> Negatives panel opened
            |
            +--> API request using active session
            |       |
            |       +--> HTTP/JSON validation
            |       +--> Report envelope validation
            |       +--> Select newest imported report
            |       +--> Normalize negative account records
            |
            +--> If API fails or schema is incompatible:
                    |
                    +--> Conservative semantic HTML-table fallback
                            |
                            +--> Require account name + account number
                            +--> Require explicit negative indicator
            |
            +--> Shared normalized account records
                    |
                    +--> Classification and formatting
                    +--> Card rendering
                    +--> Clipboard export
```

## Module map

The userscript is intentionally kept as one file for straightforward Tampermonkey installation. Logical modules are separated with numbered section headers.

| Module | Responsibilities |
|---|---|
| 01 — API configuration and request lifecycle | Endpoint allow-list, same-origin checks, timeout, authenticated JSON requests, schema validation |
| 02 — API response observation | Passive fetch/XHR observation, active-client endpoint capture, client-scoped dispute state |
| 03 — Conservative DOM fallback | Semantic table inspection with strict column and negative-evidence requirements |
| 04 — Classification and presentation | Bureau normalization, negative-type classification, account formatting, card rendering, copy |
| 05 — Application bootstrap | Launcher, panel initialization, page startup |

## Data-source precedence

1. **Validated API response:** authoritative source for account data.
2. **DOM fallback:** used only when API discovery, request, or validation fails.
3. **No safe source:** show an explanatory error; do not guess or manufacture account data.

API and DOM records are never merged. Mixing sources could create duplicates or combine values from different report snapshots.

## State and privacy

- Endpoint URLs and report records exist in page memory only.
- Client-specific state is cleared when the observed API client ID changes or the page route changes.
- Responses from a previously active client are ignored. In-flight report loads are guarded by a client-generation counter so an older response cannot overwrite the new client's view.
- The unused cross-endpoint payload cache and heuristic record-merging path are removed; account details are read from the selected report only.
- Passive dispute observations are capped at 500 records and cleared on client changes.
- Requests use `credentials: 'include'` to reuse the current authenticated session.
- Requests are restricted to recognized same-origin DisputePro credit-report and disputes endpoints.
- No credentials, authorization headers, cookies, or consumer report contents should be logged.
- The userscript does not write report data to local storage, IndexedDB, or a remote service.

## Error handling

Errors should identify the failing stage without exposing consumer data:

- Endpoint not observed.
- HTTP status rejected (including session/permission errors and rate limiting).
- Request timeout.
- Invalid JSON.
- Unexpected response envelope.
- Missing account collection.
- DOM fallback could not identify a compatible table.

Do not silently convert an invalid API response into an empty account list. An empty list is only valid after the expected response structure has been validated.

## Change discipline

When the website or a credit-monitoring provider changes:

1. Inspect the Network request and response first.
2. Confirm the endpoint still belongs to the current user's authorized session.
3. Capture a sanitized response shape (remove names, account numbers, IDs, dates, and all other consumer data).
4. Update endpoint detection or the response adapter in one place.
5. Add provider-specific synthetic regression fixtures.
6. Run the automated test suite and manual test plan.
7. Only then change the userscript version.

## Automated verification

The repository runs Node's built-in test runner through GitHub Actions on pushes and pull requests. Tests execute the actual userscript's extraction, classification, and export functions in a browser-like stub environment. They do not replace live DisputePro testing.

## Known limitations

- The credit-reports endpoint and response shape are currently based on observed application traffic, not a public API contract.
- The DOM fallback only supports semantic HTML tables with recognizable headings. It does not attempt to interpret arbitrary React/Vue div structures or virtualized rows.
- DOM fallback cannot recover records that have not been rendered.
- The current implementation does not automatically discover pagination links or undocumented secondary endpoints. Those must be inspected and added deliberately if the report endpoint later becomes paginated.
