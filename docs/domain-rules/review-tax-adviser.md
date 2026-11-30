# Review brief for the tax adviser

Status: **proposal, not reviewed.** Prepared on 2026-11-30 so that a tax
adviser only has to check and decide, not to design. Each section states the
question, the statute as retrieved from gesetze-im-internet.de on 2026-11-30,
what the software does today, a proposal with its reasons, and what changes in
the software if the adviser decides otherwise. Nothing here is tax advice.

Scope: private landlords (natural persons) with 1–20 residential units, income
from letting under § 21 EStG, cash-based (Überschussrechnung), letting
without VAT. The chart of accounts is DATEV SKR 04 "Vermietung und
Verpachtung" (`chart-of-accounts.md`); the posting rules are in
`rent-and-payments.md` and `packages/db/src/posting-rules.ts`.

How to answer: tick "agreed", or write the correct rule next to the item. A
"no" with a short reason is enough; the developer turns it into code and test
cases.

---

## T1. Cash principle and rent charges outside the ledger

**Statute.** § 11 (1) sentence 1 EStG: "Einnahmen sind innerhalb des
Kalenderjahres bezogen, in dem sie dem Steuerpflichtigen zugeflossen sind."
§ 11 (2) sentence 1: "Ausgaben sind für das Kalenderjahr abzusetzen, in dem
sie geleistet worden sind."

**Today.** Rent charges (what a tenant owes) are a subledger and post nothing.
Income is booked when money arrives (bank 180000 to 410500/410800), dated with
the day of receipt. Expenses are booked with the day they are paid.

**Proposal.** Keep it. The ledger then equals the § 21 statement except for
the special cases below (T2, T4, T7).

- [ ] Agreed  - [ ] Not agreed: ______________________

---

## T2. Rent received around the turn of the year

**Statute.** § 11 (1) sentence 2 EStG: "Regelmäßig wiederkehrende Einnahmen,
die dem Steuerpflichtigen kurze Zeit vor Beginn oder kurze Zeit nach
Beendigung des Kalenderjahres, zu dem sie wirtschaftlich gehören, zugeflossen
sind, gelten als in diesem Kalenderjahr bezogen." § 11 (2) sentence 2 applies
the same to expenses.

**Today.** Not treated: January rent received on 30 December counts in the
old year.

**Proposal.** In the Anlage V export (not in the ledger, which keeps the day of
receipt), a rent payment counts in the year of the month it pays for when
1. it covers a monthly charge (base rent or advance, a regularly recurring
   amount), and
2. it was received within 10 days before or after 1 January, and
3. the month it covers is the January after or the December before.

The 10 days and the question whether the charge must also be *due* within that
window are case law that the developer has **not read**; please confirm or
correct both. The same for regularly recurring expenses (e.g. property tax
instalments, loan interest), if the adviser wants it applied to expenses too.

- [ ] Agreed, window ±10 days
- [ ] The due date must also fall within the window: yes / no
- [ ] Apply to recurring expenses as well: yes / no
- [ ] Not agreed: ______________________

---

## T3. Which income account for which payment

**Today** (`posting-rules.ts`):

| Received for | Account |
| --- | --- |
| Base rent, unit let as apartment | 410500 Rent for apartments, without allocated costs |
| Base rent, garage or parking space | 410690 Rent for garages, VAT-exempt |
| Base rent, other room | 410600 Rent for other rooms, without allocated costs |
| Operating cost advance | 410800 Advance payments for operating costs |
| Heating cost advance | 410800 (heating is an operating cost under § 2 no. 4 BetrKV) |
| Balance of an operating cost settlement paid by the tenant | 410850 Settlement payments and refunds |
| Settlement credit paid back to the tenant | 410850 (reduces it) |

**Proposal.** Keep, with two checks:
1. Is 410600 right for a room let as a commercial unit without VAT, or does it
   need its own account?
2. Should heating cost advances have a separate account for the Anlage V line
   "Umlagen", or is one advance account enough?

- [ ] Agreed  - [ ] Changes: ______________________

---

## T4. Overpayments and tenant credit

**Statute.** § 11 (1) sentence 1 EStG (receipt). § 11 (1) sentence 3 allows
spreading income from a "Nutzungsüberlassung" paid in advance over the period
it is paid for (sentence 3 refers to (2) sentence 3: more than five years in
advance).

**Today.** What a payment does not need for open charges is booked to 350000
Other liabilities (tenant credit). When it is used for a later charge, it is
moved from 350000 to income (410500/410800) on the day of use; when a charge
is lowered after it was paid, the excess goes back from income to 350000 on
the day of the correction. Credit paid back is 350000 to bank.

**Problem.** For § 11 the money was received when it came in. Booking it to a
liability and recognising income only later may move income into the next
year.

**Options.**
- A (today): credit is a liability until used; income on the day of use.
- B: an overpayment is income on the day it arrives (410500/410800 by what it
  will most likely pay for); a refund to the tenant is then negative income
  (or an expense) on the day it is paid back.
- C: as A in the ledger, but the Anlage V export counts credit in the year it
  was received unless it is paid back in the same year.

**Proposal.** C: the ledger keeps the tenant account clean (credit visibly
owed back), and the tax figures follow § 11. Please decide A, B or C.

- [ ] A  - [ ] B  - [ ] C  - [ ] other: ______________________

---

## T5. Deposits (Mietkaution)

**Statute.** § 551 (3) BGB: the landlord must invest a cash deposit
separately from his own assets; "die Erträge [stehen] dem Mieter zu. Sie
erhöhen die Sicherheit."

**Today.** A deposit received by bank can be booked to 355000 Tenant deposits
received (liability). It is not linked to the tenancy; interest is not
recorded.

**Proposal.**
1. Deposit received: 180000 (or a separate deposit bank account) to 355000;
   never income.
2. Interest on the deposit account: belongs to the tenant, so it is booked to
   355000 as well (increases the deposit), not to landlord income.
3. Deposit offset against claims at the end of the tenancy: 355000 to the
   income account of the claim, on the day of the offset (that is when the
   landlord receives the money for § 11 purposes).
4. Deposit paid back: 355000 to bank.

- [ ] Agreed  - [ ] Changes: ______________________

---

## T6. Expenses: maintenance, acquisition-related costs, depreciation

**Statute.** § 9 (1) EStG: Werbungskosten are "Aufwendungen zur Erwerbung,
Sicherung und Erhaltung der Einnahmen", explicitly including debt interest and
property tax (§ 9 (1) sentence 3 no. 1 and 2). § 7 (1) EStG: depreciation in
equal annual amounts over the useful life, reduced by one twelfth per full
month before acquisition in the first year.

**Today.** Every expense goes to the expense account the user chooses (e.g.
645000 maintenance). Depreciation (622100) cannot be booked as an expense
because nothing is paid. There is no rule that turns large maintenance shortly
after purchase into acquisition costs.

**Proposal.**
1. Keep expenses as booked; add a yearly depreciation entry from a recorded
   building value and rate (622100 against a non-cash account), entered by
   the user, not calculated by the software, until the adviser defines the
   calculation.
2. Show a warning, not a rule, when maintenance within three years after
   purchase exceeds 15 % of the building's acquisition costs (the developer
   believes this follows from § 6 (1) no. 1a EStG; **not read**, please
   confirm the article and the figures).
3. Loan instalments: split into interest (730000, expense) and repayment
   (not an expense) at entry; the user enters the split from the bank's
   statement.

- [ ] Agreed  - [ ] Changes: ______________________

---

## T7. Household services and craftsmen (§ 35a EStG) in the operating cost statement

**Statute.** § 35a (2) and (3) EStG: a tax reduction of 20 % of the costs of
household-related services and of craftsmen's work (labour, not material),
for the taxpayer's own household. Tenants can claim their share of such costs
if the landlord shows it.

**Today.** Not shown.

**Proposal.** Each expense line gets an optional "of which labour costs for
§ 35a (2)" and "(3)" amount. The operating cost statement shows each tenant's
share of those amounts, split by the same key as the cost. The software does
not decide whether a cost qualifies; the user enters the amounts from the
invoice.

- [ ] Agreed  - [ ] Changes: ______________________

---

## T8. Mapping to the lines of Anlage V

**Today.** Every account of the chart carries the line of the § 21 statement it
belongs to, as given by DATEV (`chart-of-accounts.md`). No export yet.

**Proposal.** The export sums by Anlage V line and year, per property, with T2
and T4 applied, and lists the entries behind every sum. Please name any
account whose DATEV line does not fit a private landlord.

- [ ] Agreed  - [ ] Accounts to change: ______________________

---

## Not in scope for this review

Commercial letting with VAT, mixed private use of a building, partnerships
(several owners), property bought or sold during the year (pro-rata
depreciation and purchase costs), DATEV export format and licence.

## After the review

The developer records the decisions in `rent-and-payments.md`, removes the
items from `docs/BACKLOG.md` section 8 and adds test cases that the adviser
calculated or checked by hand, marked `"reviewed": true` with name and date.
