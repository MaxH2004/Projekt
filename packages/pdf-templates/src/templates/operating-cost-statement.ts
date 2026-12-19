import { formatIban, HEATING_CATEGORY_KEYS, type OperatingCostCategoryKey, type SettlementKey } from "@hv/contracts";
import { html } from "../html.js";
import type { Translator } from "../i18n.js";
import { letterLayout, senderLine } from "./layout.js";

export interface OperatingCostStatementData {
  readonly senderName: string;
  /** Sender's postal address, one line per entry; may be empty. */
  readonly senderAddress: readonly string[];
  /** Account for the balance, without spaces; null if the sender has none on record. */
  readonly iban: string | null;
  /** Postal address of the recipient, one line per entry. */
  readonly recipientAddress: readonly string[];
  readonly recipientName: string;
  /** Property and unit as the tenant knows them, e.g. "Linden Street 5, ground floor left". */
  readonly unitLabel: string;
  readonly letterDate: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  /** Days of the tenancy in the period, and the days of the period. */
  readonly days: number;
  readonly periodDays: number;
  readonly lines: readonly {
    readonly category: OperatingCostCategoryKey;
    readonly totalCostCents: bigint;
    readonly key: SettlementKey;
    /** Weight of the unit or tenancy and the total, as used for the share (area in centi-m²). */
    readonly ownWeight: number;
    readonly totalWeight: number;
    readonly shareCents: bigint;
  }[];
  readonly totalCents: bigint;
  readonly advancesPaidCents: bigint;
  /** Positive: the tenant pays. Negative: the tenant gets it back. */
  readonly balanceCents: bigint;
  readonly dueDate: string;
  /** Optional tenant share of § 35a EStG labour costs included in the settled expenses. */
  readonly section35a?: { readonly householdCents: bigint; readonly craftsmanCents: bigint };
  /** Present when HeizkostenV + CO2KostAufG heating & hot water costs are settled in the same statement. */
  readonly heating?: {
    readonly heatingTotalCents: bigint;
    readonly hotWaterTotalCents: bigint;
    readonly heatingConsumptionSharePercent: number;
    readonly hotWaterConsumptionSharePercent: number;
    readonly heatingBaseCents: bigint;
    readonly heatingConsumptionCents: bigint;
    readonly hotWaterBaseCents: bigint;
    readonly hotWaterConsumptionCents: bigint;
    readonly reductionCents: bigint;
    readonly totalCents: bigint;
    readonly co2?: {
      readonly emissionTenthKgPerSqm: number;
      readonly tier: number;
      readonly landlordPercent: number;
      readonly tenantPercent: number;
      readonly landlordShareCents: bigint;
      readonly tenantShareCents: bigint;
    } | null;
  };
  /** Present on correction statements: bills/refunds only the delta against the superseded statement. */
  readonly correction?: { readonly previousBalanceCents: bigint; readonly deltaBalanceCents: bigint };
}

/**
 * Statement of operating costs for one tenancy. It shows for every cost type
 * the total, the key with the tenant's and the total weight, and the share,
 * then the advances paid and the balance.
 */
export function operatingCostStatement(tr: Translator, data: OperatingCostStatementData): string {
  if (data.lines.length === 0 && !data.heating) throw new RangeError("A statement needs at least one cost");
  const title = tr.t(data.correction ? "statement.correction.title" : "statement.title");
  const area = (centiSqm: number) => tr.decimal(centiSqm / 100, 2);
  const keyText = (line: OperatingCostStatementData["lines"][number]) => {
    switch (line.key) {
      case "area":
        return tr.t("statement.key.area", { own: area(line.ownWeight), total: area(line.totalWeight) });
      case "units":
        return tr.t("statement.key.units", { own: line.ownWeight, total: line.totalWeight });
      case "persons":
        return tr.t("statement.key.persons", { own: tr.decimal(line.ownWeight, 0), total: tr.decimal(line.totalWeight, 0) });
      case "consumption":
        return tr.t("statement.key.consumption", { own: tr.decimal(line.ownWeight / 1000, 3), total: tr.decimal(line.totalWeight / 1000, 3) });
      case "direct":
        return tr.t("statement.key.direct");
    }
  };

  const rows = data.lines.map(
    (line) => html`<tr>
<td>${tr.t(`category.${line.category}`)}</td>
<td class="amount">${tr.money(line.totalCostCents)}</td>
<td>${keyText(line)}</td>
<td class="amount">${tr.money(line.shareCents)}</td>
</tr>`,
  );
  const partYear = data.days < data.periodDays;
  const effectiveBalance = data.correction ? data.correction.deltaBalanceCents : data.balanceCents;
  const balance =
    effectiveBalance > 0n
      ? html`<p><strong>${
          data.iban
            ? tr.t("statement.payIban", { amount: tr.money(effectiveBalance), date: tr.date(data.dueDate), iban: formatIban(data.iban) })
            : tr.t("statement.pay", { amount: tr.money(effectiveBalance), date: tr.date(data.dueDate) })
        }</strong></p>`
      : effectiveBalance < 0n
        ? html`<p><strong>${tr.t("statement.refund", { amount: tr.money(-effectiveBalance) })}</strong></p>`
        : html`<p><strong>${tr.t(data.correction ? "statement.correction.even" : "statement.even")}</strong></p>`;
  const hasHeatingLines = Boolean(data.heating) || data.lines.some((l) => HEATING_CATEGORY_KEYS.includes(l.category));

  const heatingRows = data.heating
    ? [
        data.heating.heatingBaseCents > 0n
          ? html`<tr><td>${tr.t("statement.heatingSection.heatingBase", { percent: 100 - data.heating.heatingConsumptionSharePercent })}</td><td class="amount">${tr.money(data.heating.heatingTotalCents)}</td><td class="amount">${tr.money(data.heating.heatingBaseCents)}</td></tr>`
          : null,
        data.heating.heatingConsumptionCents > 0n
          ? html`<tr><td>${tr.t("statement.heatingSection.heatingConsumption", { percent: data.heating.heatingConsumptionSharePercent })}</td><td class="amount">${tr.money(data.heating.heatingTotalCents)}</td><td class="amount">${tr.money(data.heating.heatingConsumptionCents)}</td></tr>`
          : null,
        data.heating.hotWaterBaseCents > 0n
          ? html`<tr><td>${tr.t("statement.heatingSection.hotWaterBase", { percent: 100 - data.heating.hotWaterConsumptionSharePercent })}</td><td class="amount">${tr.money(data.heating.hotWaterTotalCents)}</td><td class="amount">${tr.money(data.heating.hotWaterBaseCents)}</td></tr>`
          : null,
        data.heating.hotWaterConsumptionCents > 0n
          ? html`<tr><td>${tr.t("statement.heatingSection.hotWaterConsumption", { percent: data.heating.hotWaterConsumptionSharePercent })}</td><td class="amount">${tr.money(data.heating.hotWaterTotalCents)}</td><td class="amount">${tr.money(data.heating.hotWaterConsumptionCents)}</td></tr>`
          : null,
        data.heating.reductionCents > 0n
          ? html`<tr><td>${tr.t("statement.heatingSection.reduction")}</td><td class="amount">–</td><td class="amount">${tr.money(-data.heating.reductionCents)}</td></tr>`
          : null,
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : [];
  const heatingBlock =
    data.heating && heatingRows.length > 0
      ? html`<h2>${tr.t("statement.heatingSection.title")}</h2>
<table>
<thead><tr><th>${tr.t("statement.column.category")}</th><th class="amount">${tr.t("statement.column.total")}</th><th class="amount">${tr.t("statement.column.share")}</th></tr></thead>
<tbody>${heatingRows}</tbody>
<tfoot><tr><td colspan="2">${tr.t("statement.heatingSection.subtotal")}</td><td class="amount">${tr.money(data.heating.totalCents)}</td></tr></tfoot>
</table>
${
  data.heating.co2
    ? html`<p>${
        data.heating.co2.tier === 0
          ? tr.t("statement.heatingSection.co2NonResidential", {
              landlordPercent: data.heating.co2.landlordPercent,
              landlordAmount: tr.money(data.heating.co2.landlordShareCents),
              tenantPercent: data.heating.co2.tenantPercent,
              tenantAmount: tr.money(data.heating.co2.tenantShareCents),
            })
          : tr.t("statement.heatingSection.co2", {
              tier: data.heating.co2.tier,
              emission: tr.decimal(data.heating.co2.emissionTenthKgPerSqm / 10, 1),
              landlordPercent: data.heating.co2.landlordPercent,
              landlordAmount: tr.money(data.heating.co2.landlordShareCents),
              tenantPercent: data.heating.co2.tenantPercent,
              tenantAmount: tr.money(data.heating.co2.tenantShareCents),
            })
      }</p>`
    : html``
}`
      : html``;

  const section35aRows = [
    data.section35a && data.section35a.householdCents > 0n
      ? html`<tr><td>${tr.t("statement.section35a.household")}</td><td class="amount">${tr.money(data.section35a.householdCents)}</td></tr>`
      : null,
    data.section35a && data.section35a.craftsmanCents > 0n
      ? html`<tr><td>${tr.t("statement.section35a.craftsman")}</td><td class="amount">${tr.money(data.section35a.craftsmanCents)}</td></tr>`
      : null,
  ].filter((r): r is NonNullable<typeof r> => r !== null);
  const section35aBlock =
    section35aRows.length > 0
      ? html`<h2>${tr.t("statement.section35a.title")}</h2>
<p>${tr.t("statement.section35a.intro")}</p>
<table><tbody>${section35aRows}</tbody></table>`
      : html``;

  const totalsRows = html`<tr><td colspan="3">${tr.t("statement.sum")}</td><td class="amount">${tr.money(data.totalCents)}</td></tr>
<tr><td colspan="3">${tr.t("statement.advances")}</td><td class="amount">${tr.money(-data.advancesPaidCents)}</td></tr>
<tr><td colspan="3">${tr.t(data.balanceCents >= 0n ? "statement.balanceDue" : "statement.balanceCredit")}</td><td class="amount">${tr.money(data.balanceCents < 0n ? -data.balanceCents : data.balanceCents)}</td></tr>
${
  data.correction
    ? html`<tr><td colspan="3">${tr.t("statement.correction.previous")}</td><td class="amount">${tr.money(data.correction.previousBalanceCents)}</td></tr>
<tr><td colspan="3">${tr.t(data.correction.deltaBalanceCents >= 0n ? "statement.correction.deltaDue" : "statement.correction.deltaCredit")}</td><td class="amount">${tr.money(data.correction.deltaBalanceCents < 0n ? -data.correction.deltaBalanceCents : data.correction.deltaBalanceCents)}</td></tr>`
    : html``
}`;

  const bodyTables = data.heating
    ? html`${
        data.lines.length > 0
          ? html`<table>
<thead><tr><th>${tr.t("statement.column.category")}</th><th class="amount">${tr.t("statement.column.total")}</th><th>${tr.t("statement.column.key")}</th><th class="amount">${tr.t("statement.column.share")}</th></tr></thead>
<tbody>${rows}</tbody>
</table>`
          : html``
      }
${heatingBlock}
<h2>${tr.t("statement.summaryTitle")}</h2>
<table><tfoot>${totalsRows}</tfoot></table>`
    : html`<table>
<thead><tr><th>${tr.t("statement.column.category")}</th><th class="amount">${tr.t("statement.column.total")}</th><th>${tr.t("statement.column.key")}</th><th class="amount">${tr.t("statement.column.share")}</th></tr></thead>
<tbody>${rows}</tbody>
<tfoot>${totalsRows}</tfoot>
</table>`;

  return letterLayout(
    tr,
    title,
    html`${senderLine(data.senderName, data.senderAddress)}
<div class="address">${data.recipientAddress.join("\n")}</div>
<p class="date">${tr.date(data.letterDate)}</p>
<h1>${title}</h1>
<p>${tr.t("statement.subject", { unit: data.unitLabel, from: tr.date(data.periodFrom), to: tr.date(data.periodTo) })}</p>
<p>${tr.t("statement.salutation", { name: data.recipientName })}</p>
<p>${tr.t("statement.intro")}</p>
${partYear ? html`<p>${tr.t("statement.partYear", { days: data.days, periodDays: data.periodDays })}</p>` : html``}
${bodyTables}
${balance}
${section35aBlock}
${hasHeatingLines ? html`` : html`<p>${tr.t("statement.heating")}</p>`}
<p>${tr.t("statement.inspection")}</p>
<p>${tr.t("statement.closing")}<br>${data.senderName}</p>`,
  ).value;
}
