import { idSchema, type Settlement } from "@hv/contracts";
import { renderTemplate, renderTemplatePdf, type OperatingCostStatementData } from "@hv/pdf-templates";
import { ApiFailure, apiGet } from "../../../../../../lib/api";
import { LETTER_HEADERS, loadSender, recipientOf } from "../../../../../../lib/letters";
import { getLocale } from "../../../../../../lib/locale";
import { today } from "../../../../../../lib/money";
import { loadPortfolio } from "../../../../../../lib/portfolio";

/**
 * The statement of one tenancy as a printable HTML page or binary PDF (`?format=pdf`)
 * in the user's language.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; tenancyId: string }> }): Promise<Response> {
  const { id, tenancyId } = await params;
  if (!idSchema.safeParse(id).success || !idSchema.safeParse(tenancyId).success) {
    return new Response(null, { status: 404 });
  }
  const asPdf = new URL(request.url).searchParams.get("format") === "pdf";
  let settlement: Settlement;
  try {
    settlement = await apiGet<Settlement>(`/settlements/${encodeURIComponent(id)}`);
  } catch (err) {
    if (err instanceof ApiFailure && err.code === "not_found") return new Response(null, { status: 404 });
    throw err;
  }
  const statement = settlement.result.statements.find((s) => s.tenancyId === tenancyId);
  if (!statement) return new Response(null, { status: 404 });

  const [sender, portfolio, locale] = await Promise.all([loadSender(), loadPortfolio(), getLocale()]);
  const recipient = recipientOf(portfolio, tenancyId);
  const correctionLine = settlement.result.correction?.lines.find((l) => l.tenancyId === tenancyId);

  const payload: OperatingCostStatementData = {
    ...sender,
    recipientAddress: recipient.address,
    recipientName: recipient.names,
    unitLabel: recipient.unitLabel,
    letterDate: today(),
    periodFrom: settlement.from,
    periodTo: settlement.to,
    days: statement.days,
    periodDays: settlement.result.periodDays,
    lines: statement.lines.map((line) => ({
      category: line.category,
      totalCostCents: BigInt(settlement.result.costs.find((c) => c.category === line.category)?.amountCents ?? 0),
      key: line.basis.key,
      ownWeight: line.basis.ownWeight,
      totalWeight: line.basis.totalWeight,
      shareCents: BigInt(line.shareCents),
    })),
    totalCents: BigInt(statement.totalCents),
    advancesPaidCents: BigInt(statement.advancesPaidCents),
    balanceCents: BigInt(statement.balanceCents),
    dueDate: settlement.dueDate,
    ...(statement.section35a
      ? { section35a: { householdCents: BigInt(statement.section35a.householdCents), craftsmanCents: BigInt(statement.section35a.craftsmanCents) } }
      : {}),
    ...(settlement.result.heating && statement.heating
      ? {
          heating: {
            heatingTotalCents: BigInt(settlement.result.heating.heatingTotalCents),
            hotWaterTotalCents: BigInt(settlement.result.heating.hotWaterTotalCents),
            heatingConsumptionSharePercent: settlement.result.heating.heatingConsumptionSharePercent,
            hotWaterConsumptionSharePercent: settlement.result.heating.hotWaterConsumptionSharePercent,
            heatingBaseCents: BigInt(statement.heating.heatingBaseCents),
            heatingConsumptionCents: BigInt(statement.heating.heatingConsumptionCents),
            hotWaterBaseCents: BigInt(statement.heating.hotWaterBaseCents),
            hotWaterConsumptionCents: BigInt(statement.heating.hotWaterConsumptionCents),
            reductionCents: BigInt(statement.heating.reductionCents),
            totalCents: BigInt(statement.heating.totalCents),
            co2: settlement.result.heating.co2
              ? {
                  emissionTenthKgPerSqm: settlement.result.heating.co2.emissionTenthKgPerSqm,
                  tier: settlement.result.heating.co2.tier,
                  landlordPercent: settlement.result.heating.co2.landlordPercent,
                  tenantPercent: settlement.result.heating.co2.tenantPercent,
                  landlordShareCents: BigInt(settlement.result.heating.co2.landlordShareCents),
                  tenantShareCents: BigInt(settlement.result.heating.co2.tenantShareCents),
                }
              : null,
          },
        }
      : {}),
    ...(correctionLine
      ? {
          correction: {
            previousBalanceCents: BigInt(correctionLine.previousBalanceCents),
            deltaBalanceCents: BigInt(correctionLine.deltaBalanceCents),
          },
        }
      : {}),
  };

  if (asPdf) {
    const pdf = renderTemplatePdf("operating-cost-statement", locale, payload);
    return new Response(Buffer.from(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="statement-${settlement.from}-${settlement.to}.pdf"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }

  return new Response(renderTemplate("operating-cost-statement", locale, payload), { headers: LETTER_HEADERS });
}
