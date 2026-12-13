import { createHash } from "node:crypto";
import type { CamtStatement } from "./camt.js";
import type { BankTransaction } from "./port.js";

/** Column reference: either a 0-based index or a header column name (case-insensitive). */
export type CsvColumnRef = number | string;

export interface CsvBankMapping {
  readonly delimiter: ";" | "," | "\t";
  readonly decimalSeparator: "," | ".";
  /** "de" accepts DD.MM.YYYY or DD.MM.YY; "iso" accepts YYYY-MM-DD. */
  readonly dateFormat: "de" | "iso";
  readonly hasHeader: boolean;
  /** Number of preamble rows to skip before the header (or first data row). */
  readonly skipRows?: number;
  readonly columns: {
    readonly bookingDate: CsvColumnRef;
    readonly valueDate?: CsvColumnRef;
    readonly amount: CsvColumnRef;
    readonly creditDebit?: CsvColumnRef;
    readonly counterpartyName?: CsvColumnRef;
    readonly counterpartyIban?: CsvColumnRef;
    readonly remittanceInfo?: CsvColumnRef | readonly CsvColumnRef[];
    readonly currency?: CsvColumnRef;
    readonly status?: CsvColumnRef;
  };
}

export class CsvFormatError extends Error {
  constructor(detail: string) {
    super(`Not a readable CSV bank statement: ${detail}`);
    this.name = "CsvFormatError";
  }
}

const IBAN_FORMAT = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/;
const MAX_AMOUNT_CENTS = 100_000_000_000n;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const PENDING_STATUS = /\b(vorgemerkt\w*|pending|pdng|ungebucht|nicht gebucht|storniert|abgelehnt|open)\b/i;
const DEBIT_INDICATOR = /^(s|soll|d|dbit|debit|-)$/i;
const CREDIT_INDICATOR = /^(h|haben|c|crdt|credit|\+)$/i;

/**
 * Parses a bank account statement exported as CSV using an explicit column
 * mapping. Amounts are parsed into exact bigint cents without floating point.
 */
export function parseBankCsv(content: string, iban: string, mapping: CsvBankMapping): CamtStatement {
  if (content.includes("\0")) throw new CsvFormatError("NUL bytes are not accepted");
  const normalizedIban = iban.replace(/\s+/g, "").toUpperCase();
  if (!normalizedIban || !IBAN_FORMAT.test(normalizedIban)) throw new CsvFormatError("missing or invalid IBAN");

  const stripped = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const skip = mapping.skipRows ?? 0;
  if (skip < 0 || !Number.isInteger(skip)) throw new CsvFormatError("invalid skipRows");
  // Drop raw preamble lines before RFC-4180 quote parsing so bank metadata banners with stray quotes do not abort import.
  const withoutPreamble = skip > 0 ? dropLeadingLines(stripped, skip) : stripped;
  const rows = parseCsvRows(withoutPreamble, mapping.delimiter);
  const afterSkip = rows.filter((row) => row.some((cell) => cell.trim() !== ""));
  if (afterSkip.length === 0) throw new CsvFormatError("empty CSV");

  let headerIndex: Map<string, number> | null = null;
  let dataRows: string[][];
  if (mapping.hasHeader) {
    const header = afterSkip[0]!;
    headerIndex = new Map<string, number>();
    header.forEach((cell, idx) => {
      const key = normalizeHeader(cell);
      if (key && !headerIndex!.has(key)) headerIndex!.set(key, idx);
    });
    dataRows = afterSkip.slice(1);
  } else {
    dataRows = afterSkip;
  }

  if (dataRows.length === 0) throw new CsvFormatError("no data rows");

  const resolve = (ref: CsvColumnRef, required: boolean): number | null => {
    if (typeof ref === "number") {
      if (!Number.isInteger(ref) || ref < 0) throw new CsvFormatError(`invalid column index ${ref}`);
      return ref;
    }
    if (!headerIndex) throw new CsvFormatError(`column name "${ref}" requires hasHeader=true`);
    const found = headerIndex.get(normalizeHeader(ref));
    if (found === undefined) {
      if (required) throw new CsvFormatError(`column "${ref}" not found in header`);
      return null;
    }
    return found;
  };

  const resolveOptional = (ref: CsvColumnRef | undefined): number | null => (ref === undefined ? null : resolve(ref, true));
  const resolveList = (ref: CsvColumnRef | readonly CsvColumnRef[] | undefined): number[] => {
    if (ref === undefined) return [];
    const list = Array.isArray(ref) ? ref : [ref];
    return list.map((item) => resolve(item, true)!);
  };

  const bookingCol = resolve(mapping.columns.bookingDate, true)!;
  const amountCol = resolve(mapping.columns.amount, true)!;
  const valueCol = resolveOptional(mapping.columns.valueDate);
  const creditDebitCol = resolveOptional(mapping.columns.creditDebit);
  const nameCol = resolveOptional(mapping.columns.counterpartyName);
  const ibanCol = resolveOptional(mapping.columns.counterpartyIban);
  const remittanceCols = resolveList(mapping.columns.remittanceInfo);
  const currencyCol = resolveOptional(mapping.columns.currency);
  const statusCol = resolveOptional(mapping.columns.status);

  const cell = (row: string[], col: number | null): string => (col === null ? "" : (row[col] ?? "").trim());

  const transactions: BankTransaction[] = [];
  const skipped: CamtStatement["skipped"][number][] = [];
  const keyCount = new Map<string, number>();

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i]!;
    const rawDate = cell(row, bookingCol);
    const rawStatus = cell(row, statusCol);
    if (rawStatus && PENDING_STATUS.test(rawStatus)) {
      const parsedDate = rawDate ? tryParseDate(rawDate, mapping.dateFormat) : null;
      skipped.push({ reason: "not_booked", bookingDate: parsedDate });
      continue;
    }

    const bookingDate = parseDate(rawDate, mapping.dateFormat, i + 1);
    const rawCurrency = cell(row, currencyCol).toUpperCase();
    if (rawCurrency && rawCurrency !== "EUR") {
      skipped.push({ reason: "not_eur", bookingDate });
      continue;
    }

    const rawAmount = cell(row, amountCol);
    let amountCents = parseAmountCents(rawAmount, mapping.decimalSeparator, i + 1);
    if (amountCents === 0n) {
      skipped.push({ reason: "zero_amount", bookingDate });
      continue;
    }
    const rawDir = cell(row, creditDebitCol);
    if (rawDir) {
      if (DEBIT_INDICATOR.test(rawDir)) amountCents = amountCents > 0n ? -amountCents : amountCents;
      else if (CREDIT_INDICATOR.test(rawDir)) amountCents = amountCents < 0n ? -amountCents : amountCents;
      else throw new CsvFormatError(`invalid credit/debit indicator "${rawDir}" on row ${i + 1}`);
    }

    const rawValueDate = cell(row, valueCol);
    const valueDate = rawValueDate ? parseDate(rawValueDate, mapping.dateFormat, i + 1) : null;
    const counterpartyName = cell(row, nameCol) || null;
    const rawIban = cell(row, ibanCol).replace(/\s+/g, "").toUpperCase();
    const counterpartyIban = rawIban && IBAN_FORMAT.test(rawIban) ? rawIban : null;
    const remittanceInfo = remittanceCols
      .map((col) => cell(row, col))
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    const key = [bookingDate, amountCents, counterpartyIban ?? "", counterpartyName ?? "", remittanceInfo].join("|");
    const n = (keyCount.get(key) ?? 0) + 1;
    keyCount.set(key, n);

    transactions.push({
      providerTransactionId: `csv:sha256:${sha256(key)}#${n}`,
      bookingDate,
      valueDate,
      amountCents,
      currency: "EUR",
      counterpartyName,
      counterpartyIban,
      remittanceInfo,
    });
  }

  return { iban: normalizedIban, transactions, skipped };
}

function normalizeHeader(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function dropLeadingLines(input: string, count: number): string {
  let idx = 0;
  let dropped = 0;
  while (idx < input.length && dropped < count) {
    const ch = input[idx]!;
    if (ch === "\r") {
      if (input[idx + 1] === "\n") idx++;
      dropped++;
    } else if (ch === "\n") {
      dropped++;
    }
    idx++;
  }
  return input.slice(idx);
}

/** RFC-4180 CSV parser supporting quoted fields, escaped quotes and newlines in quotes. */
function parseCsvRows(input: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let afterClosingQuote = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (afterClosingQuote) {
      if (ch === delimiter) {
        row.push(field);
        field = "";
        afterClosingQuote = false;
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && input[i + 1] === "\n") i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
        afterClosingQuote = false;
      } else if (ch === " " || ch === "\t") {
        continue;
      } else {
        throw new CsvFormatError("unexpected character after closing quote");
      }
      continue;
    }

    if (ch === '"' && field.trim() === "") {
      field = "";
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new CsvFormatError("unterminated quoted field");
  if (field !== "" || row.length > 0 || afterClosingQuote) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function tryParseDate(value: string, format: "de" | "iso"): string | null {
  try {
    return parseDate(value, format, 0);
  } catch {
    return null;
  }
}

function parseDate(value: string, format: "de" | "iso", rowNum: number): string {
  let year: number;
  let month: number;
  let day: number;
  if (format === "de") {
    const m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(value);
    if (!m) throw new CsvFormatError(`invalid German date "${value}" on row ${rowNum}`);
    day = Number(m[1]);
    month = Number(m[2]);
    year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  } else {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m) throw new CsvFormatError(`invalid ISO date "${value}" on row ${rowNum}`);
    year = Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (year < 1900 || year > 2199 || check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new CsvFormatError(`invalid calendar date "${value}" on row ${rowNum}`);
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseAmountCents(raw: string, decimalSeparator: "," | ".", rowNum: number): bigint {
  // Remove spaces and optional leading/trailing currency markers often included by German banks.
  let cleaned = raw.replace(/\s+/g, "").replace(/^(EUR|€)/i, "").replace(/(EUR|€)$/i, "");
  if (!cleaned) throw new CsvFormatError(`missing amount on row ${rowNum}`);
  let sign = 1n;
  if (cleaned.startsWith("-")) {
    sign = -1n;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith("+")) {
    cleaned = cleaned.slice(1);
  } else if (cleaned.endsWith("-")) {
    sign = -1n;
    cleaned = cleaned.slice(0, -1);
  } else if (cleaned.endsWith("+")) {
    cleaned = cleaned.slice(0, -1);
  }

  const thousandsSep = decimalSeparator === "," ? "." : ",";
  // Validate thousands grouping if present, then strip thousands separator.
  const parts = cleaned.split(decimalSeparator);
  if (parts.length > 2) throw new CsvFormatError(`invalid amount "${raw}" on row ${rowNum}`);
  const intRaw = parts[0]!;
  const fracRaw = parts[1];
  if (fracRaw !== undefined && fracRaw === "") {
    throw new CsvFormatError(`invalid amount "${raw}" on row ${rowNum}`);
  }
  if (intRaw.includes(thousandsSep)) {
    const groups = intRaw.split(thousandsSep);
    if (!/^\d{1,3}$/.test(groups[0]!) || groups.slice(1).some((g) => !/^\d{3}$/.test(g))) {
      throw new CsvFormatError(`invalid amount "${raw}" on row ${rowNum}`);
    }
  }
  const intDigits = intRaw.replaceAll(thousandsSep, "");
  if (!/^\d{1,15}$/.test(intDigits) || (fracRaw !== undefined && !/^\d{1,2}$/.test(fracRaw))) {
    throw new CsvFormatError(`invalid amount "${raw}" on row ${rowNum}`);
  }
  const magnitude = BigInt(intDigits) * 100n + BigInt((fracRaw ?? "").padEnd(2, "0"));
  if (magnitude > MAX_AMOUNT_CENTS) throw new CsvFormatError(`amount exceeds maximum "${raw}" on row ${rowNum}`);
  return sign * magnitude;
}
