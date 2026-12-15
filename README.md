# DisputePro MAX

A Tampermonkey userscript that extracts credit-report account data from the active DisputePro session and presents negative accounts in a compact panel.

## Current development version

- Userscript: `DisputePro-MAX-Negatives-Panel.user.js`
- Version: `1.8.0`
- Architecture: API-first, validated response parsing, conservative semantic-table DOM fallback.
- Runtime: browser page context; uses the user's existing authenticated session.
- Storage: in-memory only. The script does not persist report data or credentials.

## Main behavior

1. Observes the website's own same-origin API requests.
2. Identifies the credit-reports endpoint from observed traffic.
3. Requests the latest report using the active tab session.
4. Validates the response envelope and account collection before processing.
5. Selects the newest report import to avoid duplicating historical snapshots.
6. Displays accounts marked negative at account or bureau level.
7. Uses a conservative HTML-table fallback only when the API path fails.
8. Copies the normalized list currently displayed in the panel.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [API extraction and response contract](docs/API-EXTRACTION.md)
- [Manual test plan](docs/TEST-PLAN.md)

## Installation

Install the userscript in Tampermonkey and enable it for the DisputePro site. Refresh the client report page, wait for the report data to load, then open the **Negatives** launcher.

## Important operating notes

- API data is the primary source. DOM fallback can only see rows currently rendered by the page.
- A DOM fallback result is explicitly labeled as such.
- The script does not bypass authentication, permissions, or access controls.
- Do not use the output as a substitute for checking the source credit report before preparing a dispute.
- Test changes against a non-production/test client when available. Never place real consumer report data in GitHub issues, commits, fixtures, or documentation.

## Development policy

Preserve existing panel behavior and account formatting unless a change is explicitly required. Keep extraction, normalization, classification, rendering, and export logic separate. Every API schema assumption must be documented and validated before records are processed.
