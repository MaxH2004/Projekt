# 0003 – Rent charges, bank import and posting rules

Date: 2026-11-30

Status: accepted for stage 1. **The posting rules need a review by a tax
adviser** (see `docs/BACKLOG.md`, section 8). Nothing here is tax advice.

## Context

Landlords need to see every month who has paid and who has not, and the
income has to end up in the ledger in a form that feeds the income statement
under § 21 EStG (Anlage V). Bank data comes from statement files first; a PSD2
connection comes later (ADR 0001, `docs/BACKLOG.md` section 5).

## Decisions

### 1. The ledger records cash, charges are open items outside it

The chart of accounts is the DATEV chart for the cash-based statement under
§ 21 EStG (`docs/domain-rules/chart-of-accounts.md`). Income counts when it is
received. Therefore:

- A **rent charge** (what a tenancy owes for one month and one rent component)
  is a row in `rent_charge`, not a journal entry. Charges and the payments
  allocated to them are the tenant's account and the list of open items.
- The **ledger** gets an entry only when money moves: when an incoming bank
  transaction is assigned to a tenancy.
- Account `120000 Receivables from tenants` stays unused in stage 1.

Alternative rejected: posting charges as receivables (accrual) and deriving
the cash view for Anlage V. It doubles the entries per month and makes the
ledger disagree with the income statement it is meant to feed.

### 2. Charge amounts

- One charge per tenancy, calendar month and rent component
  (`base_rent`, `operating_cost_advance`, `heating_cost_advance`).
- The amount is exact to the day: for every day of the month that the tenancy
  covers, the monthly amount valid on that day is counted; the sum is divided
  by the number of days in the month and rounded half up. A full month with
  one amount gives exactly that amount; a tenancy that starts on the 16th of
  a 30-day month owes 15/30; a rent change on the 16th gives 15/30 of each
  amount.
- This is a **product default**, not a statement of law. Contracts may
  agree on something else (for example 1/30 per day); that is not supported
  yet.
- Charges are created explicitly per month (`POST /rent-charges/generate`).
  Repeating the call creates only what is missing. A later run by the worker
  is planned once it has a job queue.
- Charges are immutable. A rent change that is recorded after the charges of
  a month exist does not change them. Corrections are open (backlog).
- No due date is stored. The statutory due date depends on working days
  (§ 556b BGB) and is left for the payment reminder feature, which needs a
  source in `docs/domain-rules/`.

### 3. Bank statement import

- Format: **CAMT.053** (ISO 20022 bank-to-customer statement), which German
  banks offer for download. Bank-specific CSV formats are left out.
- The parser lives in `packages/integrations` (banking) and yields the
  existing `BankTransaction` type of the banking port, so imported files and a
  later PSD2 provider feed the same pipeline.
- A bank account belongs to the organization and is identified by its IBAN.
  A statement for another IBAN is rejected.
- A transaction is imported once per bank account: its key is the bank's
  reference (`AcctSvcrRef`). When the bank gives none, the key is built from
  booking date, amount, counterparty and remittance information plus the
  position among identical entries in the file. Two files that overlap only
  partly on a day with identical entries can then still produce duplicates.
- Statements are sent as JSON text (`{ format, content }`, at most about
  5 MB); there is no file storage yet.
- Imported transactions are **not posted**. They are posted when they are
  assigned. The chart has no suspense account that was checked against the
  DATEV edition, and accounts are not added from memory.

### 4. Assigning a payment to a tenancy

- An incoming transaction is assigned to exactly one tenancy.
- Its amount is allocated to that tenancy's open charges, **oldest month
  first**. Within a month the amount that does not cover the whole month is
  split across the components in proportion to their open amounts
  (largest-remainder method, `allocate` from the engine).
- This order is a **product default**. Which debt a payment settles is
  governed by §§ 366, 367 BGB (the tenant may decide); manual allocation is
  open (backlog).
- If the amount is larger than everything open, the assignment is refused
  (`payment_exceeds_open_items`). The user creates the next month's charges
  first. Credit balances are open (backlog).
- Outgoing transactions cannot be assigned to a tenancy.

### 5. Posting rules

One journal entry per assigned transaction, booking date = the bank's booking
date, cost centre = the property of the tenancy's unit on every line.

| Line | Account | Amount |
| --- | --- | --- |
| Debit | `180000` Bank | transaction amount |
| Credit | `410500` Rent for apartments, without allocated costs | part allocated to `base_rent` |
| Credit | `410800` Advance payments for operating costs | part allocated to `operating_cost_advance` and `heating_cost_advance` |

Credit lines with zero amount are left out. Assumptions to be reviewed:

- Every unit is treated as an apartment (`410500`). Garages (`410690`) and
  other rooms (`410600`) need a unit type, which does not exist yet.
- Heating cost advances are booked like operating cost advances; heating is
  an operating cost under § 2 no. 4 BetrKV.
- Only letting without VAT.

The journal entry's description is the transaction's remittance information
(or the counterparty's name), so no text is generated in code.

### 6. Modules

- `banking`: bank accounts, statement import, list of transactions.
- `finance`: rent charges, open items, assigning a transaction to a tenancy
  and posting it. `finance` reads and marks rows of `bank_transaction`; the
  table belongs to `banking`. This is accepted for stage 1 to avoid a
  module-to-module call for one UPDATE.

### 7. Database guarantees

- `payment_allocation` is insert-only. A constraint trigger checks at commit
  that no charge is paid more than its amount and no transaction is
  allocated more than its amount.
- A transaction that has a journal entry cannot be changed.

## Consequences

- The tenant account (charges, payments, open amount) can be shown without
  touching the ledger; the ledger holds exactly the cash flows for Anlage V.
- Undoing an assignment needs a reversing entry and a way to release the
  allocations; not built yet (backlog).
