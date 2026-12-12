import { isoDateSchema, type RentCharge } from "@hv/contracts";
import { renderTemplate, renderTemplatePdf, type PaymentReminderData } from "@hv/pdf-templates";
import { apiGet } from "../../../../../lib/api";
import { LETTER_HEADERS, loadSender, recipientOf } from "../../../../../lib/letters";
import { getTranslate } from "../../../../../lib/locale";
import { formatMonth, today } from "../../../../../lib/money";
import { loadPortfolio } from "../../../../../lib/portfolio";

/**
 * Payment reminder for the overdue open charges of a tenancy, as a printable
 * HTML page or binary PDF (`?format=pdf`). `payUntil` is the payment deadline.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const search = new URL(request.url).searchParams;
  const payUntil = isoDateSchema.safeParse(search.get("payUntil")).data;
  if (!payUntil) return new Response(null, { status: 400 });
  const asPdf = search.get("format") === "pdf";

  const portfolio = await loadPortfolio();
  if (!portfolio.tenancy(id)) return new Response(null, { status: 404 });
  const day = today();
  const overdue = (await apiGet<RentCharge[]>(`/charges?tenancyId=${encodeURIComponent(id)}&status=open`)).filter((c) => c.dueDate < day);
  if (overdue.length === 0) return new Response(null, { status: 404 });

  const [sender, { locale, t }] = await Promise.all([loadSender(), getTranslate()]);
  const recipient = recipientOf(portfolio, id);
  const payload: PaymentReminderData = {
    ...sender,
    recipientAddress: recipient.address,
    recipientName: recipient.names,
    unitLabel: recipient.unitLabel,
    letterDate: day,
    payUntil,
    items: overdue.map((c) => ({
      dueDate: c.dueDate,
      description: `${t(`rentComponent.${c.kind}`)} ${formatMonth(c.month, locale)}`,
      amountCents: BigInt(c.openCents),
    })),
  };

  if (asPdf) {
    const pdf = renderTemplatePdf("payment-reminder", locale, payload);
    return new Response(Buffer.from(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="payment-reminder-${day}.pdf"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }

  return new Response(renderTemplate("payment-reminder", locale, payload), { headers: LETTER_HEADERS });
}
