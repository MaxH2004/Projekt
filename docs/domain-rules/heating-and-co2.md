# Heating, hot water and CO₂ cost allocation (HeizkostenV & CO2KostAufG)

Status: **not reviewed.** Prepared on 2026-12-11 from official German statute
texts published on `gesetze-im-internet.de`. Test cases in
`packages/settlement-engine/fixtures/` (`co2-001-ten-tier-boundaries.json`,
`heating-001-heizkostenv-70-30-combined.json`,
`operating-costs-004-mid-period-changes.json`) are invented and calculated by
hand. Every fixture carries `"reviewed": false` until a property manager or
lawyer has checked it.

## 1. Heating and hot water costs (HeizkostenV)

| Rule | Statutory basis | In the engine |
| --- | --- | --- |
| Space heating costs are split **50–70% by recorded consumption** and **30–50% by living or usable area** (`Wohn- oder Nutzfläche`). | § 7 (1) sentence 1 HeizkostenV | Caller passes `consumptionSharePercent` in `[50, 70]`; base share is `100 - consumptionSharePercent`. |
| For buildings that do not meet the 1994 thermal insulation ordinance (`WärmeschutzV 1994`), are heated with oil or gas, and have uninsulated exposed heating pipes, **70% consumption / 30% area is mandatory**. | § 7 (1) sentence 2 HeizkostenV | When `pre1994UninsulatedOilGas: true` is passed, `consumptionSharePercent` must be `70`; other ratios are rejected. |
| Hot water costs are split **50–70% by recorded consumption** and **30–50% by living or usable area**. | § 8 (1) HeizkostenV | Caller passes `hotWaterConsumptionSharePercent` in `[50, 70]`. |
| Combined heating and hot water systems (`verbundene Anlagen`) separate total fuel/electricity costs into hot water and space heating in proportion to heat energy `Q_WW` and `Q_Heiz = Q_total - Q_WW`. | § 9 (1) & (2) HeizkostenV | Primary: metered heat `Q_WW` and `Q_total` (`method: "heat_meter"`). Fallback when heat metering is unreasonably expensive (§ 9 (2) sentence 2): `Q_WW = 2.5 × V × (t_w - 10)` kWh (`method: "volume_formula"`, `t_w` defaults to 60 °C if not measured). Fallback when neither heat nor volume is metered (§ 9 (2) sentence 4): `Q_WW = 32 kWh/m² × A_wohn` (`method: "area_formula"`). |
| Tenant change base cost split (`Nutzerwechsel`): space heating base costs are split across occupancies either by calendar days (`zeitanteilig`) or by **VDI 2067 / DIN 4713 degree-days (`Gradtagszahlen`)**, weighting winter months higher (Jan 170, Feb 150, Mar 130, Apr 80, May 40, Jun–Aug 40 total = 40/3 each, Sep 30, Oct 80, Nov 120, Dec 160; sum = 1000 ‰). Hot water base costs always use calendar days. | § 9b (2) HeizkostenV, VDI 2067 Blatt 1 | Caller passes `heatingBaseProration: "calendar_days" \| "degree_days"` (default `"calendar_days"`). Sub-month ranges are prorated by exact calendar days within each month using scaled integer arithmetic. |
| Tenant reduction rights (`Kürzungsrecht`): 15% if costs were not billed consumption-dependently despite statutory duty; 3% per violation of remote-readability (§ 5 (2)/(3)) or monthly consumption info (§ 6a) duties. | § 12 (1) HeizkostenV | Supported via explicit optional `reductionPercent` (`0`, `3`, `6`, or `15`) per occupancy; any reduction shifts from the tenant's share to the landlord's share. |

## 2. CO₂ cost split for residential and non-residential buildings (CO2KostAufG)

| Rule | Statutory basis | In the engine |
| --- | --- | --- |
| Annual specific CO₂ emission of the building = `totalCo2Kg / totalLivingAreaSqm`, rounded commercially (half up) to **one decimal place** (`kg CO₂/m²/a`). | § 5 (1) & (2) CO2KostAufG | Computed in exact scaled integer arithmetic (no floating point). |
| Residential 10-step tier table (`Stufenmodell`) assigns the landlord share from 0% to 95% and the tenant share from 100% to 5%. | § 6 (1) & Annex (zu §§ 5, 6, 7) CO2KostAufG | Exact lookup table below (`buildingType: "residential"`, default). |
| Non-residential / commercial buildings (`Nichtwohngebäude`, or mixed-use buildings with ≥ 50% non-residential area) use a **flat 50% landlord / 50% tenant** split. | § 8 (1) CO2KostAufG | Caller passes `buildingType: "non_residential"` (`tier: 0`, `landlordPercent: 50`, `tenantPercent: 50`; § 9 restrictions still apply). |
| Statutory restrictions on energetic renovation (e.g. monument protection, milieu protection) halve the landlord's share (`"half"`) or reduce it to 0% (`"exempt"`). | § 9 CO2KostAufG | Optional `restriction: "none" \| "half" \| "exempt"`. |
| Landlord's CO₂ cost share is deducted from the allocable heating/hot-water fuel costs before allocating the remaining tenant share. | § 6 (1), § 7 (3) CO2KostAufG | `settleHeatingCosts` deducts `co2.landlordShareCents` into `landlord` and allocates `totalCostCents - co2.landlordShareCents`. |

### Annex 10-step table (residential buildings)

| Tier | Specific emission (`kg CO₂/m²/a`, rounded to 1 decimal) | Tenant share | Landlord share |
| --- | --- | --- | --- |
| 1 | `< 12.0` | 100% | 0% |
| 2 | `12.0` to `< 17.0` | 90% | 10% |
| 3 | `17.0` to `< 22.0` | 80% | 20% |
| 4 | `22.0` to `< 27.0` | 70% | 30% |
| 5 | `27.0` to `< 32.0` | 60% | 40% |
| 6 | `32.0` to `< 37.0` | 50% | 50% |
| 7 | `37.0` to `< 42.0` | 40% | 60% |
| 8 | `42.0` to `< 47.0` | 30% | 70% |
| 9 | `47.0` to `< 52.0` | 20% | 80% |
| 10 | `>= 52.0` | 5% | 95% |

## 3. Mid-period changes, interim meter readings and corrections

- **Mid-period floor area change:** When a unit's recorded area changes during
  the settlement period, weights are computed in **area-days**
  (`Σ(areaCentiSqm × overlapDays)`) per occupancy segment and vacant segment.
- **Mid-period occupant count change:** When `tenancy_occupants` changes during
  the settlement period, person-days are summed across each segment
  (`Σ(persons × overlapDays)`).
- **Interim meter readings at tenant change:** When a move-out/move-in meter
  reading exists for a tenancy, metered consumption is assigned directly to
  that occupancy (`consumptionByOccupancy`) rather than split flat by days.
- **Correction statements:** A correction settlement compares each occupancy's
  new balance against the superseded finalized settlement's balance and reports
  the exact cent delta (`correctedBalanceCents - previousBalanceCents`).

## Open questions for review

1. **Self-supplied tenants (§ 6 (2), § 8 (2) CO2KostAufG):** Direct tenant reimbursement
   claims for apartment-level gas boilers (Etagenheizung) are not modelled.
2. **Fuel calorific value conversion (§ 9 (2) HeizkostenV):** The caller
   supplies total heat energy `Q_total` in kWh; automatic conversion from
   litres of heating oil or m³ of gas via `H_i` is left to the user.

## Sources (retrieved 2026-12-11 / updated 2026-12-13)

- HeizkostenV §§ 7, 8, 9, 9b, 12: https://www.gesetze-im-internet.de/heizkostenv/
- CO2KostAufG §§ 5, 6, 7, 8, 9 and Annex (Anlage): https://www.gesetze-im-internet.de/co2kostaufg/
- VDI 2067 Blatt 1 / DIN 4713 monthly degree-day table (`Gradtagszahlen`, 1000 ‰).
