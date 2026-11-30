# Review brief for the lawyer

Status: **proposal, not reviewed.** Prepared on 2026-11-30 so that a lawyer
only has to check and decide, not to design. Each section states the question,
the statute as retrieved from gesetze-im-internet.de on 2026-11-30, what the
software does today, a proposal with its reasons, and what changes in the
software if the lawyer decides otherwise. Case law is cited only where it was
read; everything the developer did not read is marked as such.

Scope: residential tenancies (Wohnraummiete) of private landlords with 1–20
units in Germany. The software calculates, reminds and prepares documents; it
does not give advice and never sends anything without the landlord.

How to answer: tick "agreed", or write the correct rule next to the item.

---

## L1. Which debt a payment pays (§§ 366, 367 BGB)

**Statute.** § 366 (1): "so wird diejenige Schuld getilgt, welche er bei der
Leistung bestimmt." § 366 (2): "Trifft der Schuldner keine Bestimmung, so wird
zunächst die fällige Schuld, unter mehreren fälligen Schulden diejenige,
welche dem Gläubiger geringere Sicherheit bietet, unter mehreren gleich
sicheren die dem Schuldner lästigere, unter mehreren gleich lästigen die
ältere Schuld und bei gleichem Alter jede Schuld verhältnismäßig getilgt."
§ 367 (1): with interest and costs owed, a payment goes "zunächst auf die
Kosten, dann auf die Zinsen und zuletzt auf die Hauptleistung".

**Today.** The landlord can record the tenant's designation (which months and
components a payment is for). Without one, the payment covers the oldest due
charge first; within one month base rent, then operating cost advance, then
heating cost advance. Charges not yet due are covered only after all due ones
(as credit applied later).

**Questions.**
1. Is "oldest first" an acceptable reading of § 366 (2), given that
   "geringere Sicherheit" and "lästigere" come before "ältere"? Which rent
   debt is "lästiger" for the tenant: the one closer to the thresholds for
   termination (§ 543 (2) no. 3), i.e. the older one?
2. Within one month: should a payment cover base rent before advances, the
   other way round, or all components in proportion?
3. Once dunning costs or default interest are recorded (L5), § 367 requires
   costs, then interest, then the principal. Agreed that the software then
   applies § 367 before § 366?

**Proposal.** Due before not due; among due debts the older first; within one
month in proportion to the open amounts (the "verhältnismäßig" fallback of
§ 366 (2)), unless the lawyer names a component that is "lästiger"; costs and
interest first once they exist.

- [ ] Agreed  - [ ] Changes: ______________________

---

## L2. Due date of rent (§ 556b (1), § 193 BGB)

Implemented and documented with sources in `rent-due-date.md`: third working
day of the period, Saturday not counted (BGH VIII ZR 129/09, from the press
release), public holidays of the building's state, holidays of only some
municipalities counted for the whole state.

**Questions** (from `rent-due-date.md`):
1. Holidays of which place: the rented building (today), the tenant's bank,
   or the landlord's?
2. First, partial month of a tenancy: three working days from the start of
   the tenancy (today), or due on the first day?
3. Is a payment on time when the tenant's transfer order is given by the due
   date, even if the money arrives later (BGH 5 October 2016, VIII ZR
   222/15, **not read**)? If yes, reminders must wait for the bank's usual
   transfer time.

- [ ] 1: ______  - [ ] 2: ______  - [ ] 3: ______

---

## L3. Rent for part of a month

**Today.** Per tenancy: by calendar days (default) or 1/30 per day (31st not
counted, end of February counted to the 30th). Same for a rent change within
a month.

**Question.** Are these the two common contractual rules, and is "calendar
days" the right default when the contract says nothing?

- [ ] Agreed  - [ ] Changes: ______________________

---

## L4. Correcting rent retroactively

**Today.** When the landlord changes a rent amount from a past date, charges
already created for those months are corrected; money paid beyond a lowered
charge becomes the tenant's credit. This is meant for correcting entry
errors.

**Risk.** A rent *increase* can generally not take effect retroactively
(§§ 557 ff. BGB, **not retrieved**; e.g. § 558b: from the third month after
the request). The software cannot tell an increase from a correction.

**Proposal.** The form separates the two:
- "Correct an entry" (any date, also in the past, for wrong data).
- "Rent increase" (only from a future date; the user chooses the legal basis:
  agreement, § 558 comparison rent, § 559 modernisation, graduated or indexed
  rent) with a reminder of the notice periods the lawyer names.

- [ ] Agreed  - [ ] Changes: ______________________

---

## L5. Default, reminders and interest (§§ 286, 288 BGB)

**Statute.** § 286 (2) no. 1: no reminder is needed "wenn für die Leistung
eine Zeit nach dem Kalender bestimmt ist". § 288 (1): default interest "fünf
Prozentpunkte über dem Basiszinssatz" per year (tenant as consumer).

**Today.** A charge is "overdue" from the day after its due date; the
landlord can print a payment reminder for a tenancy's overdue items. No
interest or fees are calculated.

**Questions.**
1. Is rent due under § 556b "nach dem Kalender bestimmt", so that the tenant
   is in default from the day after the due date without a reminder?
2. May the reminder letter state default interest? Proposal: show it as
   information (rate = base rate + 5 points, the base rate entered by the
   user from the Bundesbank), not add it to the tenant's account
   automatically.
3. Reminder fees: none by default; agreed?
4. Wording of the reminder letter (`packages/pdf-templates`): please review.

- [ ] Agreed  - [ ] Changes: ______________________

---

## L6. Warning before arrears reach the termination thresholds (§ 543 (2) no. 3, § 569 (3) BGB)

**Statute.** § 543 (2) sentence 1 no. 3: important reason if the tenant "a)
für zwei aufeinander folgende Termine mit der Entrichtung der Miete oder eines
nicht unerheblichen Teils der Miete in Verzug ist oder b) in einem Zeitraum,
der sich über mehr als zwei Termine erstreckt, mit der Entrichtung der Miete in
Höhe eines Betrages in Verzug ist, der die Miete für zwei Monate erreicht."
§ 569 (3) no. 1: for residential space the part in a) is "nicht unerheblich"
only "wenn er die Miete für einen Monat übersteigt".

**Today.** Nothing.

**Proposal.** The software shows a neutral notice "arrears may meet the
conditions of § 543 (2) no. 3 BGB – have it checked" when, counting only
charges in default (L5):
- a) arrears from two consecutive months together exceed one month's rent, or
- b) arrears spread over more than two months reach two months' rent.
"Rent" here = base rent plus advances (the developer assumes advances belong
to "Miete"; **please confirm**). The software never drafts a termination.

- [ ] Agreed  - [ ] Changes: ______________________

---

## L7. Deposit (§ 551 BGB, § 569 (2a) BGB)

**Statute.** § 551 (1): at most "das Dreifache der auf einen Monat
entfallenden Miete ohne die als Pauschale oder als Vorauszahlung ausgewiesenen
Betriebskosten". § 551 (2): three equal monthly instalments, the first "zu
Beginn des Mietverhältnisses", the others with the next rent payments.
§ 551 (3): separate investment; returns belong to the tenant.
§ 569 (2a): termination if the tenant is in default with deposit amounting to
two months' rent (excluding operating cost advances).

**Today.** The deposit amount and where it is held are recorded; no checks.

**Proposal.**
1. Warn when the recorded deposit exceeds three times the base rent valid at
   the start of the tenancy.
2. Offer the three instalments as charges due with the first three rents.
3. Record the separate account; interest raises the deposit (see tax brief
   T5).
4. § 569 (2a) notice like L6 when deposit arrears reach two base rents.

- [ ] Agreed  - [ ] Changes: ______________________

---

## L8. Operating cost settlement (§§ 556, 556a, 560 BGB)

**Statute.** § 556 (3): settle yearly; the statement must reach the tenant
"spätestens bis zum Ablauf des zwölften Monats nach Ende des
Abrechnungszeitraums", later claims are excluded unless the landlord is not
responsible. § 556a (1): without agreement by living area; costs depending on
recorded consumption by a key reflecting consumption. § 560 (4): after a
statement either party may adjust advances "auf eine angemessene Höhe" by
declaration in text form.

**Today** (`operating-costs.md`): deadline shown; keys area, units, persons,
consumption, direct chosen per cost; vacancy borne by the landlord; heating
only taken over per unit from a heating cost statement; suggested new advance
= share projected to twelve months.

**Questions.**
1. Persons key: how many persons does a vacant unit count (today: the user
   must enter it; no default)?
2. Tenant change within the period: costs split by days (today) unless an
   interim meter reading exists — agreed as default?
3. § 560 (4): is "share of the last period / 12, rounded" a reasonable
   "angemessene Höhe" to suggest? Proposal: suggest it, the landlord decides,
   the letter states the statement it is based on.
4. Content of the statement (`packages/pdf-templates`): please review against
   the formal requirements (total costs, key, calculation of the share,
   advances deducted).
5. Cable TV after 30 June 2024 (§ 2 no. 15 BetrKV): today only a note; should
   the software block the category for later periods?

- [ ] Answers: ______________________

---

## L9. The product itself

Not code, but needed before go-live:
1. Does preparing statements, reminders and calculations for the landlord's
   own tenancies count as a legal service under the
   Rechtsdienstleistungsgesetz (**not read**)? Proposal: no, the landlord acts
   in his own matter; the software only calculates.
2. Terms of use and limitation of liability for calculation errors.
3. Wording of the notice shown with every calculation ("no legal advice,
   check before sending").
4. Data protection: processing agreement with landlords (tenant data is
   processed on their behalf), privacy notice, deletion concept versus
   retention of bookkeeping records. Possibly a separate review.

- [ ] Answers: ______________________

---

## After the review

The developer records each decision in the domain-rules file it belongs to,
implements it with test cases the lawyer checked (`"reviewed": true`, name,
date), and removes the item from `docs/BACKLOG.md` section 8.
