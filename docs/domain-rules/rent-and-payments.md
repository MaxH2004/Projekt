# Rent charges, payments, expenses and open items

Status: **not reviewed.** Built on 2026-11-18 without a tax adviser or lawyer.
The points under "Open questions" need one before go-live. The statutes named
there are cited from memory and were not read in the original; none of them is
implemented.

## What the software does

| Step | Rule | Where |
| --- | --- | --- |
| Charge | For every month, each rent component valid in that month becomes one charge per tenancy (`base_rent`, `operating_cost_advance`, `heating_cost_advance`). Running a month again only adds what is missing. Credit of a tenancy that got new charges is applied to them right away (see Credit). | `packages/db/src/charges.ts`, table `rent_charge` |
| Correction | After a rent change, a new end date or another proration, every month that has charges is calculated again. A changed amount is corrected; a charge no longer owed is cancelled by the correction and brought back if it is owed again later; a component now owed in such a month is added. Charges the user cancelled stay cancelled. | `packages/db/src/tenant-account.ts` (`correctCharges`) |
| Release | When a corrected charge is lower than what payments put on it, the difference goes back to the credit of those payments, newest payment first, as a negative allocation with its own journal entry. | same |
| Credit | Credit (payments not used for charges, less refunds) is applied to open charges, oldest charge and oldest payment first: when charges are created, after a correction, and on request. | same (`applyTenancyCredit`) |
| Proration | A component that applies for only part of a month (move-in, move-out, change of amount) is charged by the tenancy's `proration`, as the contract says: `calendar_days` (default), the days it applies over the days of the calendar month; or `thirty_days`, every day 1/30, the 31st not counted and the last day of February counted up to the 30th, so a full month is 30/30. Rounding goes through `allocate`. Neither method is prescribed by law. | `packages/settlement-engine/src/rent.ts`, `packages/db/src/charges.ts` |
| Due date | The third working day (Monday to Friday, no public holiday in the building's state) counted from the first day of the month, or from the first day of the tenancy if it starts later; § 556b (1) BGB. Details and sources in `rent-due-date.md`. | `packages/settlement-engine/src/rules/de/rent-due-date.ts` |
| Payment | Recorded against one tenancy. The caller may say which charges it covers; otherwise it covers the oldest open charges first, within a due date in the order base rent, operating cost advance, heating cost advance. | `finance.service.ts`, tables `payment`, `payment_allocation` |
| Overpayment | What a payment does not cover stays as credit of the tenancy. | same |
| Reversal | A payment can be reversed once. The reversing journal entry mirrors the original; the charges it covered are open again. | same |
| Cancellation | A charge that is not owed can be cancelled while no payment in force covers it. A charge the user cancelled is not created again for the same month. | same |

## Bank statements

| Step | Rule | Where |
| --- | --- | --- |
| Import | A camt.053 file (versions 001.02 to 001.08) is read; booked entries in euro are stored per bank account, pending and foreign currency entries are skipped. The account is created on first import. Importing posts nothing. | `packages/integrations/src/banking/camt.ts`, `apps/api/src/modules/banking/` |
| Duplicates | An entry is identified by the bank's reference (`AcctSvcrRef`) if it is unique in the statement, otherwise by its content and its position among identical entries. Importing an overlapping statement adds only new entries. | same |
| Suggestions | For an open incoming transaction the tenancies are ranked: IBAN booked to the tenancy before (4 points), amount equal to the open amount of a month, all open charges or the monthly rent (2), names of the tenants in payer or remittance text (1). Up to three tenancies are shown; nothing is booked without the user. | `apps/api/src/modules/banking/matching.ts` |
| Booking | Booking an incoming transaction records a payment with its amount and booking date (see above); the database refuses a payment that differs from its transaction. Reversing the payment opens the transaction again. | `banking.service.ts`, `0007_bank_import.sql` |
| Ignoring | A transaction that needs no booking here (private, outgoing) can be marked as ignored and unmarked again, unless it is booked. | same |

## Expenses

| Step | Rule | Where |
| --- | --- | --- |
| Expense | Money paid for one or more properties, split into lines. Each line names an expense account of the chart, a property and, if it may go into an operating cost settlement, a category of § 2 BetrKV. | `apps/api/src/modules/finance/expense.service.ts`, tables `expense`, `expense_line` |
| Paid from | `bank` books against the bank account, `private` against private contributions. An outgoing bank transaction is booked as an expense from the bank with its amount and date. | same, `banking.service.ts` |
| Accounts | Only expense accounts; depreciation (622100) is excluded because it is not a payment. | `posting-rules.ts` |
| Reversal | An expense can be reversed once; a bank transaction it booked is open again. | same |
| Income statement | Income and expense accounts per property for a period, by booking date, from the ledger. Reversals cancel out. | `GET /reports/income-statement` |

The category marks a line as a candidate for the settlement; whether the cost
may be passed on under the contract and BetrKV is decided when settling.

## Posting rules

The income statement under § 21 EStG is cash based, see
`chart-of-accounts.md`. Charges therefore post nothing; a payment posts when it
arrives, dated with the day it was received.

| Event | Debit | Credit |
| --- | --- | --- |
| Payment covering base rent | 180000 Bank | by the unit's usage: 410500 Rent for apartments, 410690 Rent for garages, 410600 Rent for other rooms |
| Payment covering an operating or heating cost advance | 180000 Bank | 410800 Advance payments for operating costs |
| Part of a payment not covering a charge | 180000 Bank | 350000 Other liabilities (tenant credit) |
| Expense paid from the bank | expense account of each line | 180000 Bank |
| Expense paid from private money | expense account of each line | 218000 Private contributions |
| Tenant credit applied to a charge later | 350000 Other liabilities | base rent account by usage / 410800 by charge |
| Credit released from a lowered charge | base rent account by usage / 410800 by charge | 350000 Other liabilities |
| Overpayment paid back | 350000 Other liabilities | 180000 Bank |
| Settlement credit paid back | 410850 Settlement payments and refunds | 180000 Bank |
| Other bank booking (deposit, refund, private) | 180000 Bank or the chosen account, by direction | the other one |
| Reversal of a payment or expense | the original lines with opposite signs | |
| Reversal of a payment with credit applied later | also the entries that applied it | |

Every income and expense line carries the property as cost centre; the bank
and private contribution lines of an expense carry none. The accounts are in
`apps/api/src/modules/finance/posting-rules.ts`.

## Open questions

1. **Tax adviser:** whether an overpayment belongs on 350000 or is income when
   received; regularly recurring payments around the turn of the year
   (§ 11 (1) sentence 2 EStG) are not treated specially; whether 410690
   (garages) and 410600 (other rooms) are the right accounts for units let as
   such, VAT-exempt.
   Credit applied automatically and credit released by a correction are
   booked on the day it happens, not on the day the money was received.
2. **Lawyer:** the order in which a payment covers debts when the tenant does
   not say (§ 366 BGB) is simplified to "oldest first". The due date follows
   § 556b (1) BGB; its open questions are in `rent-due-date.md`. Proration offers calendar days and 1/30 per day;
   other contractual rules cannot be represented.
