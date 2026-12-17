# Security Policy

## Scope

DisputePro MAX is a browser userscript that reads credit-report information from the active DisputePro tab. Treat all extracted report data as sensitive personal information.

## Reporting a vulnerability

Do not publish vulnerabilities that could expose consumer report data, authenticated sessions, or account identifiers in public issues. Contact the repository owner privately through GitHub's security reporting feature when available.

## Data-handling expectations

- Do not add analytics, telemetry, remote logging, or third-party data transmission.
- Do not persist report contents, authentication cookies, or session tokens.
- Keep extracted records in memory and scoped to the active client.
- Validate every API URL before making an authenticated request.
- Avoid inserting API-derived values with HTML parsing APIs.
