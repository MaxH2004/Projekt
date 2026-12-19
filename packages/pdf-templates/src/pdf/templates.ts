import { formatIban, HEATING_CATEGORY_KEYS } from "@hv/contracts";
import type { Translator } from "../i18n.js";
import type { OperatingCostStatementData } from "../templates/operating-cost-statement.js";
import type { PaymentReminderData } from "../templates/payment-reminder.js";
import { PdfDocument } from "./writer.js";

function senderSummary(name: string, address: readonly string[]): string {
  return [name, ...address].map((part) => part.trim()).filter(Boolean).join(" · ");
}

/** Renders a payment reminder directly as an A4 PDF 1.4 document. */
export function paymentReminderPdf(tr: Translator, data: PaymentReminderData): Uint8Array {
  if (data.items.length === 0) throw new RangeError("A payment reminder needs at least one open item");
  const fee = data.feeCents ?? 0n;
  const total = data.items.reduce((sum, item) => sum + item.amountCents, 0n) + fee;
  const titleKey = data.level === 2 ? "paymentReminder.title.2" : data.level === 3 ? "paymentReminder.title.3" : "paymentReminder.title";
  const title = tr.t(titleKey);

  const doc = new PdfDocument();
  doc.senderLine(senderSummary(data.senderName, data.senderAddress));
  doc.addressBlock(data.recipientAddress);
  doc.dateLine(tr.date(data.letterDate));
  doc.heading(title, 1);
  doc.paragraph(tr.t("paymentReminder.salutation", { name: data.recipientName }));
  doc.paragraph(tr.t("paymentReminder.intro", { unit: data.unitLabel }));
  doc.table(
    [
      { header: tr.t("paymentReminder.column.dueDate"), widthRatio: 0.24, align: "left" },
      { header: tr.t("paymentReminder.column.description"), widthRatio: 0.54, align: "left" },
      { header: tr.t("paymentReminder.column.amount"), widthRatio: 0.22, align: "right" },
    ],
    [
      ...data.items.map((item) => [tr.date(item.dueDate), item.description, tr.money(item.amountCents)]),
      ...(fee > 0n ? [[tr.date(data.letterDate), tr.t("paymentReminder.fee"), tr.money(fee)]] : []),
    ],
    [{ label: tr.t("paymentReminder.total"), value: tr.money(total), bold: true }],
  );
  doc.paragraph(
    data.iban
      ? tr.t("paymentReminder.request", { date: tr.date(data.payUntil), iban: formatIban(data.iban) })
      : tr.t("paymentReminder.requestNoIban", { date: tr.date(data.payUntil) }),
  );
  doc.paragraph(tr.t("paymentReminder.disregard"));
  doc.paragraph(`${tr.t("paymentReminder.closing")}\n${data.senderName}`, { spaceAfter: 0 });
  return doc.toBytes((page, pages) => tr.t("common.page", { page, pages }));
}

/** Renders an operating cost statement directly as an A4 PDF 1.4 document. */
export function operatingCostStatementPdf(tr: Translator, data: OperatingCostStatementData): Uint8Array {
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

  const doc = new PdfDocument();
  doc.senderLine(senderSummary(data.senderName, data.senderAddress));
  doc.addressBlock(data.recipientAddress);
  doc.dateLine(tr.date(data.letterDate));
  doc.heading(title, 1);
  doc.paragraph(tr.t("statement.subject", { unit: data.unitLabel, from: tr.date(data.periodFrom), to: tr.date(data.periodTo) }));
  doc.paragraph(tr.t("statement.salutation", { name: data.recipientName }));
  doc.paragraph(tr.t("statement.intro"));
  if (data.days < data.periodDays) {
    doc.paragraph(tr.t("statement.partYear", { days: data.days, periodDays: data.periodDays }));
  }

  const summaryFooter = [
    { label: tr.t("statement.sum"), value: tr.money(data.totalCents), bold: false },
    { label: tr.t("statement.advances"), value: tr.money(-data.advancesPaidCents), bold: false },
    {
      label: tr.t(data.balanceCents >= 0n ? "statement.balanceDue" : "statement.balanceCredit"),
      value: tr.money(data.balanceCents < 0n ? -data.balanceCents : data.balanceCents),
      bold: !data.correction,
    },
    ...(data.correction
      ? [
          { label: tr.t("statement.correction.previous"), value: tr.money(data.correction.previousBalanceCents), bold: false },
          {
            label: tr.t(data.correction.deltaBalanceCents >= 0n ? "statement.correction.deltaDue" : "statement.correction.deltaCredit"),
            value: tr.money(data.correction.deltaBalanceCents < 0n ? -data.correction.deltaBalanceCents : data.correction.deltaBalanceCents),
            bold: true,
          },
        ]
      : []),
  ];

  const operatingColumns = [
    { header: tr.t("statement.column.category"), widthRatio: 0.30, align: "left" as const },
    { header: tr.t("statement.column.total"), widthRatio: 0.17, align: "right" as const },
    { header: tr.t("statement.column.key"), widthRatio: 0.36, align: "left" as const },
    { header: tr.t("statement.column.share"), widthRatio: 0.17, align: "right" as const },
  ];
  const operatingRows = data.lines.map((line) => [tr.t(`category.${line.category}`), tr.money(line.totalCostCents), keyText(line), tr.money(line.shareCents)]);

  if (data.heating) {
    if (operatingRows.length > 0) {
      doc.table(operatingColumns, operatingRows);
    }

    const h = data.heating;
    const hRows: string[][] = [];
    if (h.heatingBaseCents > 0n) {
      hRows.push([tr.t("statement.heatingSection.heatingBase", { percent: 100 - h.heatingConsumptionSharePercent }), tr.money(h.heatingTotalCents), tr.money(h.heatingBaseCents)]);
    }
    if (h.heatingConsumptionCents > 0n) {
      hRows.push([tr.t("statement.heatingSection.heatingConsumption", { percent: h.heatingConsumptionSharePercent }), tr.money(h.heatingTotalCents), tr.money(h.heatingConsumptionCents)]);
    }
    if (h.hotWaterBaseCents > 0n) {
      hRows.push([tr.t("statement.heatingSection.hotWaterBase", { percent: 100 - h.hotWaterConsumptionSharePercent }), tr.money(h.hotWaterTotalCents), tr.money(h.hotWaterBaseCents)]);
    }
    if (h.hotWaterConsumptionCents > 0n) {
      hRows.push([tr.t("statement.heatingSection.hotWaterConsumption", { percent: h.hotWaterConsumptionSharePercent }), tr.money(h.hotWaterTotalCents), tr.money(h.hotWaterConsumptionCents)]);
    }
    if (h.reductionCents > 0n) {
      hRows.push([tr.t("statement.heatingSection.reduction"), "-", tr.money(-h.reductionCents)]);
    }
    if (hRows.length > 0) {
      doc.heading(tr.t("statement.heatingSection.title"), 2);
      doc.table(
        [
          { header: tr.t("statement.column.category"), widthRatio: 0.56, align: "left" },
          { header: tr.t("statement.column.total"), widthRatio: 0.22, align: "right" },
          { header: tr.t("statement.column.share"), widthRatio: 0.22, align: "right" },
        ],
        hRows,
        [{ label: tr.t("statement.heatingSection.subtotal"), value: tr.money(h.totalCents), bold: true }],
      );
      if (h.co2) {
        doc.paragraph(
          h.co2.tier === 0
            ? tr.t("statement.heatingSection.co2NonResidential", {
                landlordPercent: h.co2.landlordPercent,
                landlordAmount: tr.money(h.co2.landlordShareCents),
                tenantPercent: h.co2.tenantPercent,
                tenantAmount: tr.money(h.co2.tenantShareCents),
              })
            : tr.t("statement.heatingSection.co2", {
                tier: h.co2.tier,
                emission: tr.decimal(h.co2.emissionTenthKgPerSqm / 10, 1),
                landlordPercent: h.co2.landlordPercent,
                landlordAmount: tr.money(h.co2.landlordShareCents),
                tenantPercent: h.co2.tenantPercent,
                tenantAmount: tr.money(h.co2.tenantShareCents),
              }),
        );
      }
    }

    doc.heading(tr.t("statement.summaryTitle"), 2);
    doc.table(
      [
        { header: tr.t("statement.column.category"), widthRatio: 0.78, align: "left" },
        { header: tr.t("statement.column.share"), widthRatio: 0.22, align: "right" },
      ],
      [],
      summaryFooter,
    );
  } else {
    doc.table(operatingColumns, operatingRows, summaryFooter);
  }

  const effectiveBalance = data.correction ? data.correction.deltaBalanceCents : data.balanceCents;
  const balanceText =
    effectiveBalance > 0n
      ? data.iban
        ? tr.t("statement.payIban", { amount: tr.money(effectiveBalance), date: tr.date(data.dueDate), iban: formatIban(data.iban) })
        : tr.t("statement.pay", { amount: tr.money(effectiveBalance), date: tr.date(data.dueDate) })
      : effectiveBalance < 0n
        ? tr.t("statement.refund", { amount: tr.money(-effectiveBalance) })
        : tr.t(data.correction ? "statement.correction.even" : "statement.even");
  doc.paragraph(balanceText, { bold: true });

  const s35Rows: string[][] = [];
  if (data.section35a && data.section35a.householdCents > 0n) {
    s35Rows.push([tr.t("statement.section35a.household"), tr.money(data.section35a.householdCents)]);
  }
  if (data.section35a && data.section35a.craftsmanCents > 0n) {
    s35Rows.push([tr.t("statement.section35a.craftsman"), tr.money(data.section35a.craftsmanCents)]);
  }
  if (s35Rows.length > 0) {
    doc.heading(tr.t("statement.section35a.title"), 2);
    doc.paragraph(tr.t("statement.section35a.intro"));
    doc.table(
      [
        { header: tr.t("statement.column.category"), widthRatio: 0.78, align: "left" },
        { header: tr.t("statement.column.share"), widthRatio: 0.22, align: "right" },
      ],
      s35Rows,
    );
  }

  if (!data.heating && !data.lines.some((l) => HEATING_CATEGORY_KEYS.includes(l.category))) {
    doc.paragraph(tr.t("statement.heating"));
  }
  doc.paragraph(tr.t("statement.inspection"));
  doc.paragraph(`${tr.t("statement.closing")}\n${data.senderName}`, { spaceAfter: 0 });
  return doc.toBytes((page, pages) => tr.t("common.page", { page, pages }));
}
