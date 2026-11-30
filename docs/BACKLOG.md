# Open scope

Everything that belongs to stage 1 and is not finished, everything that was
deliberately skipped or simplified, and everything waiting for a decision.
Stage 1 is defined by the product plan: private landlords with 1–20 units.

**Rule:** whoever skips, defers or simplifies something records it here in the
same commit. An item is removed only when it is done and verified.

Last full review: 2026-11-16.

## 1. Stage 1 features

| Area | Done | Open |
| --- | --- | --- |
| Master data | API for properties, buildings, units with area history, persons, tenancies with rent history, meters and readings · interface to create properties, buildings, units, persons, tenancies, change rent and end a tenancy | Interface: editing and deleting properties, buildings and persons, area history, meters · deposit (amount, where it is held, interest) · logic for graduated and indexed rent (only the type is stored) · number of persons per tenancy over time · rooms per unit · co-ownership shares · owner as an entity · meter replacement |
| Finance | Ledger with immutable balanced entries and reversal · chart of accounts · monthly rent charges by calendar days or 1/30, corrected on rent changes, created hourly by the worker · bank accounts, CAMT.053 import with stored files · assigning payments to tenancies (oldest first or as designated), credit and its refund, undo · posting other transactions to accounts · open items and tenancy balance · posting rules (ADR 0003) · API and interface for all of it | Interface: designation of several items at once, journal view · CSV import of bank-specific formats · see "Finance" in section 3 · payment reminder by e-mail · income and expenses per property |
| Receipts | Port for document extraction | Upload (web, app, e-mail forwarding) · file storage · extraction with user confirmation · assignment to property, cost type and allocability · invoice tables |
| Settlements | Engine core for operating costs with two hand-calculated cases | Heating cost settlement (HeizkostenV) · CO2 cost split (CO2KostAufG) · cost types with BetrKV category per invoice · settlement run stored and frozen with rule set version · API and interface · statement as PDF · sending · the simplifications in section 3 |
| Documents and deadlines | Template system with payment reminder in three languages | Document storage per property and tenancy · templates for rental contract, rent increase, index adjustment, handover record (need a lawyer) · reminders for index adjustment, graduated steps, contract end, maintenance, smoke detectors |
| Tax | Chart of accounts maps to the lines of the § 21 EStG statement | Anlage V export · separate reporting under § 35a EStG |
| Account and subscription | Registration, login, sessions, two-factor authentication, login lock · port for subscription billing | See section 2 · plans and prices · data export · deleting an account and its data |

## 2. Account and security

- No e-mail verification on registration.
- No password reset, no password or e-mail change.
- Registration reveals whether an e-mail address is already registered.
- The login lock (5 failures, 15 minutes) still lets a third party lock an
  account; the rate limit per address (ADR 0004) only slows this down.
- The rate limit covers authentication routes only. Other routes need a
  session, but have no limit per client.
- The content security policy allows inline scripts (Next.js hydration);
  nonces would need per-request rendering of every page.
- The audit log covers financial tables only (see ADR 0004), not master data
  such as persons and properties, and shows records by id, not by name.
- Losing both the authenticator and the recovery codes still locks the user
  out; recovery needs e-mail or support.
- No penetration test. No secret scanning in CI (GitHub's secret scanning is a
  repository setting); dependency updates come from Dependabot, `pnpm audit`
  runs in CI without failing the build.

## 3. Simplifications in what exists

Settlement engine, details in `docs/domain-rules/operating-costs.md`:

- Statute texts were not read in the original; rules come from summaries.
- Persons key: how a vacant unit counts must be passed in; no legal default.
- Consumption is divided by days on tenant change, not by interim reading.
- Area and number of persons are constant for the whole period.
- Cable fees after 2024-06-30 are not blocked by the engine.
- Raising advance payments (§ 560 BGB) is only a suggestion value.
- Heating and hot water are only accepted as finished amounts per unit.

Master data:

- A tenancy and its rent history cannot be corrected or deleted through the
  API, only ended.
- `TenantDb` tells `not_found` from `conflict` on foreign key errors by the
  English message text ("is still referenced"). A database with another
  `lc_messages` would answer `not_found` where `conflict` is right.
- Meter readings are not checked for plausibility (a lower reading than the
  previous one is accepted).

Finance, details in `docs/adr/0003-rent-charges-and-payments.md`:

- No due date per charge. § 556b BGB (third working day), the case law on
  whether Saturday counts and the public holidays per state need sources in
  `docs/domain-rules/`. They could not be fetched from the development
  environment on 2026-11-30 (gesetze-im-internet.de, bundesgerichtshof.de and
  wikipedia.org unreachable). Buildings carry their federal state already
  (migration 0009); existing buildings have none until it is entered.
- Transactions are in the ledger only once assigned or posted; until then the
  bank account in the ledger lacks them.
- The worker checks every hour in-process; there is no job queue, no retry and
  no alert when an organization fails (it is only logged).

Ledger and chart of accounts, details in `docs/domain-rules/chart-of-accounts.md`:

- Only fully deductible accounts; none for mixed use or letting with VAT.
- Existing organizations do not get new accounts automatically when the chart
  grows.
- No fiscal years, no period closing, no opening balances.

## 4. Languages

- French and Spanish texts were written by the developer and not reviewed by
  native speakers.
- The user's stored language is not yet used for documents and e-mails.
- Account names of the chart exist in English only.
- Statutory documents (statements, rent increases) are only meaningful in
  German law; whether they are offered in other languages is undecided.

## 5. Integrations

All four are ports with a placeholder that rejects every call, plus a fake for
tests. Nothing is connected.

| Integration | Suggested provider | Waiting for |
| --- | --- | --- |
| Bank data (PSD2) | finAPI or Tink | Decision and contract. File import comes first. |
| E-mail, outgoing and incoming | Brevo; alternatives Mailjet, Postmark | Decision, sender domain with SPF/DKIM |
| Document extraction | Mistral; alternatives Azure Document Intelligence, Mindee | Decision, data processing agreement |
| Subscription billing | Stripe; alternatives Mollie, Paddle | Decision, plans and prices |

## 6. Platform and operations

- Interface: plain server-rendered pages without a component library;
  `packages/ui` waits until a second app needs shared components. No
  pagination (fine for up to 20 units). Two-factor setup shows the key and an
  `otpauth` link, no QR code. Account names of the chart are shown in English
  (section 4).
- Worker has one job (rent charges, hourly, in-process) and no queue.
- No file storage (S3-compatible) and no PDF rendering.
- One end-to-end test (`pnpm e2e`, separate CI job): registration to undoing a payment assignment.
- No OpenAPI description of the API, although ADR 0001 planned one.
- No container images, no deployment, no test server. STACKIT later.
- No script that creates the database login user as a member of `hv_app` and
  `hv_auth`; tests run as superuser.
- No backups, no restore test, no monitoring, no error tracking.
- TypeScript is pinned to 5.9; version 7 was not tried.

## 7. Deviations from earlier decisions

Recorded in `docs/adr/0002-identity-and-data-access.md`:

- Plain SQL instead of Drizzle.
- Authentication built on Node's crypto functions instead of a library.

## 8. Waiting for the product owner or third parties

- Reviewed settlement cases from a property manager or lawyer (20–30 planned).
- Lawyer: persons key and vacancy, contract templates, terms and conditions,
  liability, whether the product counts as legal advice.
- Tax adviser: posting rules (ADR 0003: cash principle and ledger without
  receivables; rent on `410500`/`410600`/`410690`, advances on `410800`;
  tenant credit on `350000` and applied with the date of receipt), Anlage V
  mapping, § 35a.
- DATEV: licence for account numbers and names inside the product; yearly
  update of the chart.
- Providers for the four integrations.
- Test server: provider, domain, deploy access.
- Data protection: processing agreements, privacy notice, record of
  processing activities, deletion concept, hosting in the EU.
- Company form and liability insurance.

## 9. Not in stage 1 on purpose

From the product plan: tenant portal, several users per organization,
condominium (WEG) management, full professional accounting, native mobile
app. The data model keeps room for them; nothing is built.
