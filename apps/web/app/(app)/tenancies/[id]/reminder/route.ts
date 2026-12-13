import { idSchema, isoDateSchema, type DunningLevel, type PaymentReminderRecord, type RentCharge } from "@hv/contracts";
import { renderTemplate, renderTemplatePdf, type PaymentReminderData } from "@hv/pdf-templates";
import { ApiFailure, apiGet } from "../../../../../lib/api";
import { LETTER_HEADERS, loadSender, recipientOf } from "../../../../../lib/letters";
import { getTranslate } from "../../../../../lib/locale";
import { formatMonth, parseMoney, today } from "../../../../../lib/money";
import { loadPortfolio } from "../../../../../lib/portfolio";

/**
 * Payment reminder for a tenancy, either from a recorded reminder snapshot
 * (`?reminderId=<uuid>`) or ad-hoc for current overdue charges (`?payUntil=YYYY-MM-DD`).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return new Response(null, { status: 404 });
  const search = new URL(request.url).searchParams;
  const asPdf = search.get("format") === "pdf";
  const reminderId = search.get("reminderId");

  const portfolio = await loadPortfolio();
  if (!portfolio.tenancy(id)) return new Response(null, { status: 404 });
  const [sender, { locale, t }] = await Promise.all([loadSender(), getTranslate()]);
  const recipient = recipientOf(portfolio, id);

  let letterDate: string;
  let payUntil: string;
  let level: DunningLevel;
  let feeCents: bigint;
  let items: PaymentReminderData["items"];

  if (reminderId) {
    if (!idSchema.safeParse(reminderId).success) return new Response(null, { status: 404 });
    let rec: PaymentReminderRecord;
    try {
      rec = await apiGet<PaymentReminderRecord>(`/reminders/${reminderId}`);
    } catch (err) {
      if (err instanceof ApiFailure && err.code === "not_found") return new Response(null, { status: 404 });
      throw err;
    }
    if (rec.tenancyId !== id) return new Response(null, { status: 404 });
    letterDate = rec.issuedOn;
    payUntil = rec.payUntil;
    level = rec.level;
    feeCents = BigInt(rec.feeCents);
    items = rec.items.map((item) => ({
      dueDate: item.dueDate,
      description: `${t(`rentComponent.${item.kind}`)} ${formatMonth(item.month, locale)}`,
      amountCents: BigInt(item.amountCents),
    }));
  } else {
    const parsedPayUntil = isoDateSchema.safeParse(search.get("payUntil")).data;
    if (!parsedPayUntil) return new Response(null, { status: 400 });
    const rawLevel = Number(search.get("level") ?? "1");
    level = rawLevel === 2 || rawLevel === 3 ? rawLevel : 1;
    const rawFee = search.get("fee")?.trim();
    const parsedFee = rawFee ? parseMoney(rawFee) : 0;
    feeCents = parsedFee !== null && parsedFee >= 0 ? BigInt(parsedFee) : 0n;
    letterDate = today();
    payUntil = parsedPayUntil;
    const overdue = (await apiGet<RentCharge[]>(`/charges?tenancyId=${encodeURIComponent(id)}&status=open`)).filter((c) => c.dueDate < letterDate);
    if (overdue.length === 0) return new Response(null, { status: 404 });
    items = overdue.map((c) => ({
      dueDate: c.dueDate,
      description: `${t(`rentComponent.${c.kind}`)} ${formatMonth(c.month, locale)}`,
      amountCents: BigInt(c.openCents),
    }));
  }

  const payload: PaymentReminderData = {
    ...sender,
    recipientAddress: recipient.address,
    recipientName: recipient.names,
    unitLabel: recipient.unitLabel,
    letterDate,
    payUntil,
    level,
    feeCents,
    items,
  };

  if (asPdf) {
    const pdf = renderTemplatePdf("payment-reminder", locale, payload);
    return new Response(Buffer.from(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="payment-reminder-level-${level}-${letterDate}.pdf"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }

  return new Response(renderTemplate("payment-reminder", locale, payload), { headers: LETTER_HEADERS });
}
