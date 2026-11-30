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
- The **ledger** gets entries only from money that moved: when a bank
  transaction is assigned or posted, and when money already received is moved
  between credit and income (section 5).
- Account `120000 Receivables from tenants` stays unused in stage 1.

Alternative rejected: posting charges as receivables (accrual) and deriving
the cash view for Anlage V. It doubles the entries per month and makes the
ledger disagree with the income statement it is meant to feed.

### 2. Charges

- An **open item** is a tenancy, a calendar month and a rent component
  (`base_rent`, `operating_cost_advance`, `heating_cost_advance`). What it owes
  is the sum of its charge rows: the first row and any corrections.
- **Partial months** follow the tenancy's `proration`, as the rental contract
  says:
  - `calendar_days` (default): every covered day counts with 1 / days of the
    month.
  - `thirty_days`: every covered day counts with 1/30; the 31st does not
    count and the last day of February counts up to the 30th, so a full month
    is always 30/30.
  Days with different amounts (a rent change on the 16th) are weighted with
  their amount. The sum is rounded half up. A full month with one amount
  gives exactly that amount. Neither method is prescribed by law.
- **Generation** (`generateCharges`) brings a month in line with the rent
  data: it creates missing charges and writes a correction row where the rent
  data changed since. It runs
  - on request (`POST /rent-charges/generate`),
  - every hour in the worker for the current month in Germany
    (Europe/Berlin), for every organization,
  - for every month that has charges, whenever a tenancy's rent changes or its
    end date is set. Rent components are cut off at the tenancy's end.
- Charge rows are immutable; a correction is a new row.
- **Due date:** not stored yet. § 556b BGB (third working day) needs a source
  in `docs/domain-rules/`, which could not be fetched yet (backlog).

### 3. Bank statement import

- Format: **CAMT.053** (ISO 20022 bank-to-customer statement), which German
  banks offer for download.
- The parser lives in `packages/integrations` (banking) and yields the
  existing `BankTransaction` type of the banking port, so imported files and a
  later PSD2 provider feed the same pipeline.
- A bank account belongs to the organization and is identified by its IBAN.
  A statement for another IBAN is rejected.
- Every uploaded file is stored as it was sent (`bank_statement_file`, with
  its SHA-256), and every transaction points to the file it came from.
- A transaction is imported once per bank account: its key is the bank's
  reference (`AcctSvcrRef`). When the bank gives none, the key is built from
  booking date, amount, counterparty and remittance information plus the
  position among identical entries in the file. CAMT.053 is an end-of-day
  statement, so two files cover whole days and the positions agree.
- Statements are sent as JSON text (`{ format, content }`, at most about 5 MB).

### 4. Assigning a transaction

A transaction gets at most one active **assignment**:

- **To a tenancy** (incoming only): a rent payment.
  - With a **designation** (§ 366 BGB: the tenant decides what a payment is
    for), the payment settles exactly the designated amounts; each must fit
    what is open on that item and together they must fit the payment.
  - Without one, it settles the **oldest month first**; a month it cannot pay
    in full gets the rest split in proportion to the open amounts of its
    components (largest-remainder method, `allocate`).
  - What is left is the tenancy's **credit**.
- **To a tenancy, outgoing:** a refund of credit to the tenant. It uses up
  the credit of the tenancy's payments, oldest payment first, and may not
  exceed the credit (`refund_exceeds_credit`). A payment whose credit was paid
  back cannot be undone until the refund is undone (`assignment_has_refunds`).
- **To an account** (incoming or outgoing): anything that is not a rent
  payment, such as an expense, with an optional property as cost centre. Not
  allowed: the bank account `180000` and the tenants' credit `350000`.
- An assignment can be **undone**. Every entry it caused is reversed with that
  entry's own booking date, what it paid becomes open again, and the
  transaction can be assigned anew.

After every change to a tenancy's account (charges, assignment, undo) the
account is **rebalanced**:

1. An item that is paid more than it owes (after a correction) releases the
   excess, newest payment first, back to that payment's credit.
2. Credit is applied to open items, oldest payment first, oldest month first,
   as in the default above.

### 5. Posting rules

Every entry derived from a payment carries **the payment's booking date**
(the day the money came in) and the property of the tenancy's unit as cost
centre.

| Event | Debit | Credit |
| --- | --- | --- |
| Rent payment assigned | `180000` Bank: amount | income account per item (below): settled part; `350000` Other liabilities: credit |
| Credit applied to an item | `350000` | income account of the item |
| Excess released after a correction | income account of the item | `350000` |
| Credit refunded | `350000` | `180000` Bank (dated with the transfer) |
| Transaction posted to an account | incoming: `180000` / outgoing: the account | incoming: the account / outgoing: `180000` |
| Undo | the reversing entry of each entry above | |

Income account per item:

| Component | Unit usage | Account |
| --- | --- | --- |
| `base_rent` | `apartment` | `410500` Rent for apartments |
| `base_rent` | `garage` | `410690` Rent for garages |
| `base_rent` | `other` | `410600` Rent for other rooms |
| `operating_cost_advance`, `heating_cost_advance` | any | `410800` Advance payments for operating costs |

Assumptions to be reviewed by the tax adviser:

- Credit is held on `350000`, the only liability account of the chart that
  fits; a dedicated account for rent paid in advance needs a check against the
  DATEV edition. Because applied credit is booked with the date the money came
  in, income still counts in the year it was received.
- Heating cost advances are booked like operating cost advances; heating is
  an operating cost under § 2 no. 4 BetrKV.
- Only letting without VAT.
- A unit's usage applies to postings made after it is set.

The description of every entry is the transaction's remittance information
(or the counterparty's name, or its id), so no text is generated in code.

### 6. Where the code lives

- Pure calculations (proration, allocation order) are in
  `packages/settlement-engine` (`rent.ts`), with hand-calculated tests.
- Charges, assignment, rebalancing and posting are in `packages/db`
  (`finance.ts`), because both the API and the worker need them, like ledger
  posting.
- API modules: `banking` (accounts, import, transactions) and `finance`
  (charges, open items, balance, assignment, posting, undo). `finance` reads
  `bank_transaction`, which `banking` writes.

### 7. Database guarantees

- Charge rows, allocations, credit refunds and bank transactions are
  insert-only.
- An assignment can change only once: from active to undone. At most one
  active assignment per transaction (unique index).
- Checked at commit: no item owes less than zero or is paid more than it owes;
  no assignment allocates less than zero or more than its transaction, or
  anything once undone; allocations belong to the assignment's tenancy; a
  payment never gives more than its amount to items and refunds together; a
  refund uses exactly its amount of credit (none once undone), only from
  payments of its tenancy.
- Every change to a tenancy's account runs under a row lock on the tenancy.

## Consequences

- The tenant's account (charges, payments, open amount, credit) can be shown
  without touching the ledger; the ledger holds the cash flows for Anlage V.
- More ledger entries than one per payment: credit application and releases
  are separate entries, each traceable to its payment.
