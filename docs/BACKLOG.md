# Open scope

Everything that belongs to stage 1 and is not finished, everything that was
deliberately skipped or simplified, and everything waiting for a decision.
Stage 1 is defined by the product plan: private landlords with 1–20 units.

**Rule:** whoever skips, defers or simplifies something records it here in the
same commit. An item is removed only when it is done and verified.

Last full review: 2026-11-18 (second pass the same day).

## 1. Stage 1 features

| Area | Done | Open |
| --- | --- | --- |
| Master data | API and interface for owners, properties (linked to owners), buildings, units with area history, rooms and co-ownership shares, persons, tenancies with rent changes (separating corrections from non-retroactive increases per L4), graduated steps (§ 557a BGB), indexed rent baseline and adjustment (§ 557b BGB), end and deletion, deposit (amount, where held, § 551 BGB 3× cap warning, deposit interest booked to 355000 per T5/L7), occupants over time, meters with plausible readings and meter replacement chains | — |
| Finance | Ledger with immutable balanced entries and reversal · chart of accounts · API for monthly rent charges, payments with allocation to charges, reversal, open items and balance per tenancy, with posting rules for rent payments · bank statement import (camt.053 with batch booking splits and CSV with configurable column mapping) with suggested tenancies and booking as payment · bank reconciliation view comparing ledger account 180000 against imported statements · expenses split over accounts and properties with BetrKV category, from the bank or private money, booking outgoing transactions · loan repayments split into deductible interest (730000) and non-deductible principal (350000), manual or from outgoing bank transactions · income and expenses per property · tenant credit applied to later charges and paid back · settlement credits paid out · other bank bookings to any account (deposit, refund, private transfer) · interface for all of it, with expenses split over lines and payments assigned to chosen charges | Payment reminder by e-mail |
| Receipts | Port for document extraction (`POST /documents/:id/extract`) with user confirmation UI · file storage (local disk or S3-compatible object storage) · receipt inbox for unassigned receipts uploaded ahead of time and attached once to an expense · receipts uploaded in the web interface, attached to an expense when recording it or later, downloadable, never deletable once attached | Upload by app or e-mail forwarding · external OCR provider connection (section 5) |
| Settlements | Engine core for operating costs (including mid-period area/occupant changes and interim consumption), HeizkostenV (§§ 7, 8, 9, 9b VDI 2067 degree-days, 12), CO2KostAufG residential 10-step & non-residential 50/50 split (§§ 5, 6, 8, 9), and correction diffs with hand-calculated fixtures · settlement per property from expenses (by payment date or service period), tenancies, paid advances and metered consumption (across meter replacements), with preview, combined BetrKV + HeizkostenV + CO2KostAufG finalization, correction statements, balance charges, credits paid out, cancellation, interface and statement as a printable HTML page or binary PDF 1.4 download | Sending · lawyer/manager review of fixtures |
| Documents and deadlines | Deadlines overview: settlements missing for the last two calendar years, tenancy ends and rent changes of the next six months · documents per property and tenancy (contract, correspondence, other) with upload, download and deletion · template system with payment reminder and operating cost statement in three languages as HTML and binary PDF 1.4 · payment reminder for the overdue items of a tenancy as a printable page or PDF download · sender and bank details of the organization on letters | Templates for rental contract, rent increase, index adjustment, handover record (need a lawyer) · reminders for index adjustment, maintenance, smoke detectors (need data that is not recorded) · reminders by e-mail |
| Tax | Chart of accounts maps to the lines of the § 21 EStG statement · Anlage V export (JSON and CSV) with turn-of-year ±10 day rule (T2) and unrefunded tenant credit rule (T4 Proposal C) · non-cash building depreciation entry (AfA, 622100) with reversal · § 35a EStG labour cost recording on expense lines, split in operating cost statements and separate annual report | Tax adviser review of the rules in `review-tax-adviser.md` (section 8) |
| Account and subscription | Registration, login, sessions, OAuth 2.0 / OIDC quick login (Google, Apple, Microsoft with PKCE and JWKS verification), two-factor authentication with recovery codes, login lock, password and e-mail change, with interface · port for subscription billing | See section 2 · OAuth provider credentials (`OAUTH_*`) in staging/production · plans and prices · deleting an account and its data (retention duties for bookkeeping records need a decision) · importing an export |

## 2. Account and security

Done: audit log of every change to financial data with user and time,
append-only in the database and shown on the account page; password and e-mail change with the current password (a password change
ends the other sessions), recovery codes for two-factor authentication and
switching it off, rate limits per client address on login, registration and
every password check, security headers on API and interface, no CORS, expired
sessions deleted at login and by `deleteExpiredSessions`.

- E-mail verification on registration and e-mail change, password reset, and
  anti-enumeration on registration are implemented via the `EmailSender` port
  (Brevo adapter). They activate automatically once `EMAIL_PROVIDER=brevo`,
  `BREVO_API_KEY`, and `EMAIL_FROM` are configured.
- The login lock (5 failures, 15 minutes) still lets a third party lock an
  account; the rate limit only slows this down.
- The client address for rate limits comes from `X-Forwarded-For` only when
  `TRUST_PROXY` is set, which the deployment must do (the web app forwards the
  header it receives). Limits are counted in the database, so all API
  processes share them; every counted request costs one write.
- The interface's Content-Security-Policy limits everything to the own
  origin but allows inline scripts and styles; Next.js inlines its own and a
  nonce would need per-request rendering. An injected inline script could run
  but cannot load code from or send data to other hosts.
- CSRF protection: `SameSite=Lax` cookies plus the origin check of Next.js
  server actions; the API itself has no CSRF token.
- The data export runs in a single `REPEATABLE READ READ ONLY` snapshot
  transaction so all exported tables are mutually consistent. Uploaded files
  are listed, not included.
- The audit log covers financial tables, the organization's bank details,
  and master data (owners, properties, buildings, units, areas, persons,
  tenancy parties, meters, meter readings, bank accounts, payment reminders).
  It is append-only and exportable as JSON (`/account/audit/export`). Final
  legal retention period (e.g. 10 years under GoBD / § 147 AO) awaits confirmation.
- No penetration test. CI runs secret scanning (gitleaks) and audits
  dependencies: production dependencies fail the build; development tools are
  only reported (one open: picomatch in dependency-cruiser, no fix released
  yet).

## 3. Simplifications in what exists

Settlement engine, details in `docs/domain-rules/operating-costs.md` and
`docs/domain-rules/heating-and-co2.md`:

- BetrKV rules come from summaries; HeizkostenV and CO2KostAufG rules come
  from official `gesetze-im-internet.de` texts (retrieved 2026-12-11). All
  fixtures carry `"reviewed": false` until reviewed by a lawyer or manager.
- Persons key: how a vacant unit counts must be passed in; no legal default.
- Cable fees after 2024-06-30 are not blocked by the engine.
- Raising advance payments (§ 560 BGB) is only a suggestion value.

Settlement in the application, details in `docs/domain-rules/operating-costs.md`:

- Costs count by payment date by default, or by optional expense line service
  period when `costBasis = "service_period"` is chosen.
- Heating and hot water costs can be previewed via `POST /settlements/heating-preview`
  or combined directly into finalized BetrKV + HeizkostenV + CO2KostAufG settlements
  (including correction statements and combined HTML/PDF tenant letters).
- A property is one settlement unit; costs cannot be split between buildings.
- A final settlement can be cancelled while unpaid or superseded by a
  correction statement (`POST /settlements/:id/correct`) that calculates and
  charges only the net balance delta.

Deadlines:

- Settlement deadlines assume calendar-year periods; a property settled for
  a different period shows a deadline that may not apply.

Payment reminders:

- Reminders are recorded per tenancy with dunning levels (1: friendly reminder,
  2: 1st formal notice, 3: 2nd / final notice), optional dunning fees, and
  historical HTML/PDF re-rendering of the reminded items.
- "Overdue" means due before today. The due date is the third working day
  (§ 556b BGB, see rent-due-date.md); whether a transfer started on that day
  counts as on time is not modelled.
- The suggested payment date of two weeks is a convention, not a legal rule.
- Letters are available as printable HTML pages and direct binary PDF 1.4
  downloads (no headless browser); no sending by e-mail or post yet.
- Only one bank account can be printed on letters.
- The statement letter has not been checked by a lawyer.

Rent charges and payments, details in `docs/domain-rules/rent-and-payments.md`:

- Posting rules and the open questions there are not reviewed by a tax adviser
  or lawyer.
- A payment without explicit allocation covers the oldest charges first; § 366
  BGB is not modelled.
- Due date: third working day under § 556b BGB with the holidays of the
  building's state, see `docs/domain-rules/rent-due-date.md` and its open
  questions (place of performance, partial first month, holidays only in some
  municipalities counted for the whole state, holiday table from a secondary
  source, not reviewed by a lawyer). Buildings without a state count every
  state's holidays until it is entered.
- A unit's usage (apartment, garage, other room) decides the base rent
  account (410500, 410690, 410600) for postings made after it is set; earlier
  entries are not rebooked. Commercial letting with VAT is not covered.
- Charges are corrected only for months that already have charges; a month
  never generated is not created by a correction. A charge the user cancelled
  stays cancelled; there is no manual charge for a single month.
- The rent change form separates entry corrections (any date) from rent
  increases (non-retroactive, per `review-lawyer.md` L4); notice periods and
  legal basis text still await lawyer review.
- Corrections and automatic credit application are booked with the day they
  happen, not with the day the money came in; whether that is right for the
  § 21 statement needs the tax adviser (rent-and-payments.md).
- Settlement balance charges are not corrected (they come from a final
  settlement, which has its own cancellation).
- Allocations of a payment are fixed when it is recorded; reallocating means
  reversing it. A payment whose credit was paid back cannot be reversed until
  the refund is reversed.
- Credit and settlement refunds are booked from the bank (180000) only, not
  in cash.
- Expense accounts are chosen by the user; there is no suggestion from vendor,
  text or BetrKV category, and no check that category and account fit.
- Expense lines carry an optional service period; settlements default to
  payment date and optionally filter by service period (`costBasis`).
- Other bank bookings take one account per transaction; splitting a
  transaction over several accounts is not possible. A deposit booked to
  355000 is not linked to the tenancy (no deposit record yet).
- The income statement is by booking date over all accounts and does not
  apply the tax rules for Anlage V (e.g. depreciation, § 11 EStG).
- Only one bank account (180000) in the ledger, although several bank
  accounts can be imported.

Bank import:

- The camt.053 reader was written against the published structure and
  invented files, not against statements of real banks. Needs anonymised
  sample files from several banks (Sparkasse, Volksbank, a direct bank).
  Batch bookings whose `<TxDtls>` entries each carry a EUR amount are split
  into individual transactions; entries without sub-amounts stay combined.
- Suggestion weights are a first guess and not measured on real data.
- The JSON body limit of the API is raised to 3 MB for all routes because the
  statement travels as a JSON string; a separate upload route would allow a
  smaller limit elsewhere.

Master data:

- A tenancy can be deleted only while nothing refers to it; its start date
  and parties cannot be corrected afterwards.
- Ending a tenancy removes rent and occupant values after the end; ending it
  later again does not bring them back.
- Meter readings must lie between the neighbouring readings; meter
  replacements are linked via `replaced_meter_id` with final and initial
  readings so reading history stays continuous across swaps.
- Persons per tenancy for a settlement are prefilled from the occupants at
  the start of the period; when multiple `tenancy_occupants` segments cover the
  period, person-days are weighted automatically across changes.

Ledger and chart of accounts, details in `docs/domain-rules/chart-of-accounts.md`:

- Only fully deductible accounts; none for mixed use or letting with VAT.
- New accounts of the chart reach existing organizations through the worker
  (chart-sync); renamed or removed accounts are not handled.
- No fiscal years, no period closing, no opening balances.

## 4. Languages

- French and Spanish texts were written by the developer and not reviewed by
  native speakers.
- The user's stored language is applied at login and saved when it is
  switched; documents use the interface language of the moment, e-mails do
  not exist yet.
- Account names of the chart are translated in the interface catalogs (a test
  checks every account); the names stored in the database are English.
- Date inputs use the browser's date picker, whose format follows the browser
  language, not the chosen interface language.
- Statutory documents (statements, rent increases) are only meaningful in
  German law; whether they are offered in other languages is undecided.

## 5. Integrations

All four are ports with a placeholder that rejects every call, plus a fake for
tests. Nothing is connected. (File storage is not one of them: it works on a
local disk and on S3-compatible object storage.)

| Integration | Suggested provider | Waiting for |
| --- | --- | --- |
| Bank data (PSD2) | finAPI or Tink | Decision and contract. File import (camt.053) exists. |
| E-mail, outgoing and incoming | Brevo (chosen; adapter implemented) | Live `BREVO_API_KEY`, sender domain (`EMAIL_FROM`) with SPF/DKIM, inbound webhook |
| Document extraction | Mistral; alternatives Azure Document Intelligence, Mindee | Decision, data processing agreement |
| Subscription billing | Stripe; alternatives Mollie, Paddle | Decision, plans and prices |

## 6. Platform and operations

- Interface: plain server-rendered pages using shared primitives from
  `packages/ui` without an external component library. Forms need JavaScript
  (no fallback without it).
- The interface reaches the API server side only (`API_URL`); in production
  both must run behind one HTTPS origin, which is not set up.
- The worker runs periodic jobs (current month's rent charges, expired
  sessions and OAuth states, due dates, chart sync) every hour and polls a PostgreSQL-backed
  event job queue (`job_queue` via `FOR UPDATE SKIP LOCKED`, ADR 0006) for
  asynchronous tenant tasks with retries and stale-lock reclamation. Automatic
  monthly charge generation can be toggled per organization (`auto_generate_charges`)
  on the account page.
- File storage: local directory or S3-compatible object storage (tested
  against SeaweedFS and Scaleway). Objects are not encrypted by
  the application (only whatever the provider does at rest). No virus scan of uploads (only PDF, JPEG, PNG and WebP are accepted, by
  their content). Letters render directly to PDF 1.4 in `packages/pdf-templates`
  without Chromium (ADR 0006).
- The end-to-end tests run in CI as a separate job, not in `pnpm verify`;
  Playwright is installed there globally, not as a dependency of the
  repository.
- OpenAPI 3.1 description is served at `GET /openapi.json` with request
  schemas from `@hv/contracts`, core response schemas, and route parity checked in tests.
- Staging runs on Scaleway (Paris): managed PostgreSQL 17, Object Storage,
  one instance with Ubuntu 26.04, under an sslip.io name behind the shared
  login; first started with `sha-751f177` (ADR 0005). `setup-server.sh` was
  written for Ubuntu 24.04 and worked unchanged on 26.04. Production is not
  set up.
  - `create-roles.sql` runs with only `CREATEROLE`: done on the Scaleway
    staging database, and the migrations ran there as `hv_owner`. Scaleway
    refuses `BYPASSRLS` and `pg_read_all_data`; `hv_backup` reads through
    row-level security policies instead (migration 0022). Tested locally
    with a CREATEROLE login (dump as `hv_backup`, restore check), not yet on
    Scaleway. Restoring our own dump still needs a superuser, so it goes
    into a self-run PostgreSQL; the managed database is restored from the
    provider's backups.
  - Done on Scaleway staging: `sslmode=verify-full` with the downloaded CA
    as `hv_login` (psql), and `check-object-storage.mjs` including the
    refused overwrite (`If-None-Match: *`).
- Buckets have versioning on: a deleted or replaced file stays as an older
  version. `infra/scripts/apply-bucket-lifecycle.mjs` sets a rule that
  removes such versions after 30 days (applied on Scaleway staging, which
  reports it back). Not checked: that Scaleway really deletes them on
  time, and the empty delete markers that stay behind. Whether 30 days fits
  the retention duties for receipts needs the tax adviser.
- No copy of the file bucket elsewhere. The nightly database dump
  (`backup-to-bucket.sh`) goes to a second bucket in the same project and
  with the same keys, so whoever has the application's keys can delete it;
  tested locally (dump in the `postgres:17` image, upload to SeaweedFS), not
  yet on Scaleway. No regular restore check of the uploaded dumps.
- No monitoring and no error tracking.
- Production deployment is by hand (set `TAG` in `.env`, restart); staging
  follows green `main` through a timer (`infra/scripts/auto-deploy.sh`) with a
  health check, a rollback to the previous commit and a message to
  `NOTIFY_URL`. Health check, rollback, messages and the token warning are
  tested only with stubbed `docker` and `curl`. A rollback does not undo
  migrations; it relies on migrations staying compatible with the version
  before. The health check does not open a page through Caddy. No
  infrastructure as code.
- The registry token on the staging server (`read:packages`, classic) expires
  after a year; `auto-deploy.sh` warns from 30 days before, but only with
  `NOTIFY_URL` set. Renewing it is manual.
- Staging may run under an sslip.io name (a free third-party DNS service)
  until there is a domain; production needs its own domain.
- Images are pushed to the GitHub container registry, outside the EU; they
  carry no personal data. Scaleway's registry is the alternative.
- Unit and API tests still run as superuser; the end-to-end job runs as
  `hv_login`.
- TypeScript is pinned to 5.9; version 7 was not tried.

## 7. Deviations from earlier decisions

Recorded in `docs/adr/0002-identity-and-data-access.md`:

- Plain SQL instead of Drizzle.
- Authentication built on Node's crypto functions instead of a library.

## 8. Waiting for the product owner or third parties

- Reviewed settlement cases from a property manager or lawyer (20–30 planned).
- Lawyer: review brief ready in `docs/domain-rules/review-lawyer.md`
  (payment order, due date, partial months, retroactive corrections versus
  rent increases, default and reminders, termination thresholds, deposit,
  operating cost settlement, the product itself); contract templates come
  after it.
- Tax adviser: review brief ready in `docs/domain-rules/review-tax-adviser.md`
  (cash principle, turn of the year, income accounts, tenant credit, deposits,
  depreciation and maintenance, § 35a, Anlage V mapping).
- DATEV: licence for account numbers and names inside the product; yearly
  update of the chart.
- Providers for the four integrations.
- Production on Scaleway: a second project with database, bucket and server,
  and a domain (docs/OPERATIONS.md). Scaleway's data processing agreement
  must be accepted for the account.
- Data protection: processing agreements, privacy notice, record of
  processing activities, deletion concept, hosting in the EU.
- Company form and liability insurance.

## 9. Not in stage 1 on purpose

From the product plan: tenant portal, several users per organization,
condominium (WEG) management, full professional accounting, native mobile
app. The data model keeps room for them; nothing is built.

## 10. Bugs

Found during end-to-end UI testing on `staging.flataro.com` (2026-12-12):

- **Audit log (`/account/audit`) shows untranslated entity keys and raw DB
  column names:** `Was` mixes German labels with raw identifiers (`document ·
  angelegt`, `document · gelöscht`, `tenancy_occupants · angelegt`), and
  `Geänderte Felder` prints raw column names (`deposit_held, deposit_cents`)
  instead of translated field labels. Creation entries (e.g. initial chart of
  accounts rows) leave `Geänderte Felder` blank, making identical rows
  indistinguishable.
- **Unit edit submit button mislabeled (`Umbenennen`) on `/properties/[id]`:**
  Expanding `Bearbeiten` on a unit exposes `Bezeichnung`, `Nutzung`, `Zimmer`,
  and `Miteigentumsanteil (Zähler / Nenner)`, but the save button is still
  labeled `Umbenennen` instead of `Speichern`.
- **Generic validation banner without per-field error indicators (`/persons`,
  `/account`):** Submitting empty required fields, an invalid e-mail on
  `/persons`, or an invalid IBAN checksum on `/account` only shows the generic
  banner `"Bitte prüfen Sie die markierten Eingaben."` without marking the
  offending field or displaying a field-specific reason.
- **Settlement `PDF herunterladen` action clipped on `/settlements/[id]`:**
  Inside the `Abrechnungen je Mietverhältnis` table, the `PDF herunterladen`
  link overflows past the right edge of its card and is clipped (`"PDF h…"`).
- **Expenses table overflows horizontally when expanding actions (`/expenses`):**
  Expanding `Belege (1)` or `Stornieren` inside the narrow rightmost action
  column overflows the card horizontally (scrollbar, clipped helper text, and
  truncated file input `"K…hlt"`).
- **Person inline edit form squeezed into rightmost table cell (`/persons`):**
  Clicking `Bearbeiten` on a person row renders the full vertical edit form
  inside the narrow action `<td>` instead of spanning the row, leaving large
  blank space under `NAME`, `E-MAIL-ADRESSE`, and `TELEFON`.
- **Compact top navigation clips rightmost items (~850 px CSS width, global):**
  At medium/scaled viewport widths (~850 px CSS width), the horizontal
  `Hauptnavigation` strip clips `Abrechnung`, `Auswertung`, and `Fristen`
  off-screen to the right behind a browser scrollbar.
- **Form grid vertical misalignment whenever a sibling field has helper text
  (global):** Multi-column form rows shift controls without `<p>` helper text
  downward relative to siblings with helper text (observed on `/persons`,
  `/properties/[id]`, `/meters/[id]`, `/tenancies`, `/expenses`, and
  `/account`). In `/expenses`, 2-line wrapping `<select>` labels in `Position`
  rows also misalign `Betrag` and `Position entfernen`.
- **Native `<input type="file">` label truncation (global):** Narrow form
  columns truncate Chromium's native file-input text to `"Keine …wählt"` on
  `/properties/[id]`, `/bank`, and `/expenses`.
- **Dashboard 5-card KPI grid and screen-reader currency name (`/`):** The 5th
  KPI card (`Ungebuchte Bankumsätze`) wraps onto a second row in the 4-column
  grid, leaving 3 empty cells inside the outer border; the two Euro KPI links
  expose `"00 € …"` instead of `"0,00 € …"` as their accessible name.
- **Person creation form keeps irrelevant fields enabled for selected `Art`
  (`/persons`):** Switching `Art` to `Firma` leaves `Vorname` and `Nachname`
  visible and enabled (and vice versa `Firma` remains active for
  `Privatperson`), relying only on helper text.
- **Minor formatting and branding inconsistencies:**
  - `/reports`: zero expenses render as `-0,00 €` (negative zero), and the
    `Jahr` input label is `sr-only`.
  - `/account/export`: downloaded JSON file is still named
    `hausverwaltung-export-YYYY-MM-DD.json` instead of using the `flataro`
    brand name.
  - `/bank`: in `Bankabgleich`, the `EINGELESENE UMSÄTZE` header sits tight
    against `IBAN` and the IBAN wraps across two lines.
