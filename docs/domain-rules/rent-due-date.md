# Due date of rent

Status: **not reviewed.** Built on 2026-11-30 from the sources below, which
were read in the original. The interpretation in "What the software does"
needs a lawyer's check; the test cases in
`packages/settlement-engine/fixtures/rent-due-dates-001.json` carry
`"reviewed": false`.

## Sources

### § 556b (1) BGB

Retrieved from https://www.gesetze-im-internet.de/bgb/__556b.html on
2026-11-30:

> (1) Die Miete ist zu Beginn, spätestens bis zum dritten Werktag der
> einzelnen Zeitabschnitte zu entrichten, nach denen sie bemessen ist.

### § 193 BGB

Retrieved from https://www.gesetze-im-internet.de/bgb/__193.html on
2026-11-30:

> Ist an einem bestimmten Tage oder innerhalb einer Frist eine
> Willenserklärung abzugeben oder eine Leistung zu bewirken und fällt der
> bestimmte Tag oder der letzte Tag der Frist auf einen Sonntag, einen am
> Erklärungs- oder Leistungsort staatlich anerkannten allgemeinen Feiertag
> oder einen Sonnabend, so tritt an die Stelle eines solchen Tages der nächste
> Werktag.

§§ 187 and 188 BGB (start and end of periods) were read too; they do not
change the count below, because § 556b counts working days of the period from
its first day on.

### Saturday is not a working day: BGH, judgments of 13 July 2010, VIII ZR 129/09 and VIII ZR 291/09

Press release no. 144/2010 of the Federal Court of Justice, retrieved from
https://www.bundesgerichtshof.de/SharedDocs/Pressemitteilungen/DE/2010/2010144.html
on 2026-11-30 (the judgment itself could not be retrieved, juris answered 403):

> Der Bundesgerichtshof hat heute entschieden, dass bei der Frist zur Zahlung
> der Miete bis zum dritten Werktag eines jeden Monats der Sonnabend nicht
> mitzählt.

> Das widerspräche dem Schutzzweck der Karenzzeit und rechtfertigt es, den
> Sonnabend nicht als Werktag im Sinne des § 556b Abs. 1 BGB und
> entsprechender Mietvertragsklauseln anzusehen. Dies gilt im Interesse
> einheitlicher Handhabung unabhängig von der Zahlungsweise.

### Public holidays per federal state

Public holidays are set by each state's holiday law. The table was taken from
the German Wikipedia article "Gesetzliche Feiertage in Deutschland",
https://de.wikipedia.org/wiki/Gesetzliche_Feiertage_in_Deutschland,
revision 271794065 (last edited 2026-11-01), retrieved on 2026-11-30. The
article cites the holiday law of every state. It is a secondary source: the
state laws themselves were not read.

| Holiday | Date | States |
| --- | --- | --- |
| New Year | 1 January | all |
| Epiphany | 6 January | BW, BY, ST |
| International Women's Day | 8 March | BE since 2019, MV since 2023 |
| Good Friday | Easter − 2 | all |
| Easter Monday | Easter + 1 | all |
| Labour Day | 1 May | all |
| Liberation Day | 8 May | BE in 2020 and 2025 only |
| Ascension Day | Easter + 39 | all |
| Whit Monday | Easter + 50 | all |
| Corpus Christi | Easter + 60 | BW, BY, HE, NW, RP, SL; in SN and TH only in some municipalities |
| Augsburg Peace Festival | 8 August | BY, city of Augsburg only |
| Assumption Day | 15 August | SL; BY only in municipalities with a mostly Catholic population |
| World Children's Day | 20 September | TH since 2019 |
| German Unity Day | 3 October | all (federal law) |
| Reformation Day | 31 October | BB, MV, SN, ST, TH; HB, HH, NI, SH since 2018; every state in 2017 |
| All Saints' Day | 1 November | BW, BY, NW, RP, SL |
| Repentance Day | Wednesday before 23 November | SN |
| Christmas Day, Boxing Day | 25 and 26 December | all |

Easter Sunday and Whit Sunday (and every Sunday in HE) are holidays too, but
always Sundays, so they never change a count of working days. Easter Sunday is
calculated with the anonymous Gregorian algorithm; the test checks it against
the Easter dates 2025–2035 printed in the same article.

## What the software does

| Rule | In the software |
| --- | --- |
| A working day is Monday to Friday and not a public holiday in the federal state of the building. Saturday does not count (BGH above). | `isWorkingDay` in `packages/settlement-engine/src/rules/de/rent-due-date.ts` |
| Rent for a month is due on the third working day counted from the first day of the month. For the first, partial month of a tenancy the count starts on the first day of the tenancy. | `rentDueDate`, used for every rent charge in `packages/db/src/charges.ts` and `tenant-account.ts` |
| Holidays that apply only in some municipalities of a state (Corpus Christi in SN and TH, Assumption Day and the Augsburg Peace Festival in BY) count for the whole state. | The due date can be one day later than the law requires in the other municipalities, never earlier. |
| A building without a federal state counts the holidays of every state. | Same reason: never earlier than the law requires. |
| Due dates of existing charges are recalculated when a building's state changes and every hour by the worker. Charges from an operating cost settlement keep the due date chosen for them. | `refreshDueDates` |

## Open questions

1. **Place of performance.** § 193 BGB refers to holidays "am Erklärungs- oder
   Leistungsort". The software uses the state of the rented building. A tenant
   paying from another state, or a landlord's bank in another state, is not
   considered.
2. **Partial first month.** Whether the three working days start with the
   first day of the tenancy, or the rent of a tenancy starting mid-month is
   due on its first day, depends on the contract; the software uses the
   first reading.
3. **When a payment is on time.** The due date says by when the rent must be
   paid, not whether a bank transfer started on that day counts as paid in
   time (the BGH judgment of 5 October 2016, VIII ZR 222/15, is said to
   answer this; it was not read). Overdue items and payment reminders compare
   the due date with the day the money arrived or with today.
4. **Contracts with another rule** (e.g. rent due on the first day) cannot be
   represented.
5. **Years before 2017** use today's rules except where the table names a
   start year; older changes (e.g. Repentance Day until 1994) are not
   modelled.
