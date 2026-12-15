# Adding a Credit-Monitoring Provider

A provider is not considered supported merely because it returns familiar credit-report information. Each monitoring service can use different JSON paths, field names, bureau labels, date formats, and negative-item semantics.

## Required workflow

1. Obtain a sanitized response sample from an authorized test client. Remove all real names, account numbers, addresses, dates of birth, report IDs, tokens, cookies, and other consumer information.
2. Record the provider's exact `source` value and report schema.
3. Identify where the provider stores:
   - Accounts/tradelines.
   - Bureau-specific records and bureau identifiers.
   - Inquiries, including hard/soft indicators and dates.
   - Balances, account numbers, statuses, late counts, and payment history.
   - Dispute-specific records, if applicable.
4. Add a narrowly scoped parser path or provider adapter. Do not assume that an existing provider's nesting or field names apply.
5. Preserve the common normalized output expected by classification, rendering, search, and clipboard export.
6. Add synthetic regression fixtures for valid data, empty arrays, missing optional fields, malformed required fields, duplicate records, and historical imports.
7. Run `node --test tests/*.test.cjs` and verify GitHub Actions passes.
8. Run the manual regression checklist against an authorized test client in DisputePro.
9. Update the support matrix and API extraction documentation.

## Current inquiry path support

| Source / structure | Inquiry path | Status |
|---|---|---|
| SmartCredit observed sample | `reports[].analysis.reportData.inquiries[]` | Implemented; automated fixture |
| IdentityIQ observed sample | `reports[].inquiries[]` | Implemented; automated fixture |
| Alternate report-data structure | `reports[].reportData.inquiries[]` | Implemented; automated fixture |
| Dispute inquiry records | `reports[].disputeItems[]` where `itemType === "INQUIRY"` | Implemented; automated fixture |

These are known observed structures, not a guarantee that every version of a provider uses the same schema.

## Release rule

Do not label a provider as supported until its sanitized schema has been inspected, its mapping is implemented, automated fixtures pass, and live extraction has been checked in the application. If the provider changes its response format, treat it as a new schema revision and repeat this workflow.
