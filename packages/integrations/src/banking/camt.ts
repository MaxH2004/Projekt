import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { BankTransaction } from "./port.js";

/** A CAMT.053 file that cannot be read. `reason` is a code for logs and tests, not a user text. */
export class CamtParseError extends Error {
  constructor(readonly reason: string) {
    super(`Invalid CAMT.053 file: ${reason}`);
    this.name = "CamtParseError";
  }
}

export interface CamtStatement {
  /** IBAN of the account the statement belongs to, upper case without spaces. */
  readonly iban: string;
  /** Booked entries only; pending ones are left out. */
  readonly transactions: readonly BankTransaction[];
}

type Node = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  removeNSPrefix: true,
  // Amounts and IBANs must stay strings: no number conversion.
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  isArray: (name) => ["Stmt", "Ntry", "TxDtls", "Ustrd", "NtryDtls"].includes(name),
});

/**
 * Reads a CAMT.053 bank-to-customer statement (ISO 20022, versions 02 to 08 as
 * used by German banks). Every statement in the file must be for the same
 * account. Only EUR is supported.
 *
 * `providerTransactionId` is the bank's reference (`AcctSvcrRef`). Without one
 * it is built from the entry's fields plus its position among identical
 * entries, so the same file imported twice gives the same ids.
 */
export function parseCamt053(xml: string): CamtStatement {
  // No document type declarations: they enable entity expansion attacks and CAMT needs none.
  if (/<!DOCTYPE/i.test(xml)) throw new CamtParseError("doctype");
  if (XMLValidator.validate(xml) !== true) throw new CamtParseError("not_xml");
  let doc: Node;
  try {
    doc = parser.parse(xml) as Node;
  } catch {
    throw new CamtParseError("not_xml");
  }
  const statements = path<Node[]>(doc, "Document", "BkToCstmrStmt", "Stmt");
  if (!Array.isArray(statements) || statements.length === 0) throw new CamtParseError("no_statement");

  let iban: string | null = null;
  const transactions: BankTransaction[] = [];
  const seen = new Map<string, number>();
  for (const stmt of statements) {
    const stmtIban = normalizeIban(text(path(stmt, "Acct", "Id", "IBAN")));
    if (!stmtIban) throw new CamtParseError("no_iban");
    if (iban !== null && iban !== stmtIban) throw new CamtParseError("several_accounts");
    iban = stmtIban;

    for (const entry of (stmt.Ntry as Node[] | undefined) ?? []) {
      if (status(entry) !== "BOOK") continue;
      const tx = readEntry(entry);
      let id = text(entry.AcctSvcrRef);
      if (!id) {
        const base = ["fields", tx.bookingDate, tx.amountCents.toString(), tx.counterpartyIban ?? "", tx.counterpartyName ?? "", tx.remittanceInfo].join("|");
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        id = `${base}#${n}`;
      }
      transactions.push({ ...tx, providerTransactionId: id });
    }
  }
  return { iban: iban!, transactions };
}

function readEntry(entry: Node): Omit<BankTransaction, "providerTransactionId"> {
  const amountNode = entry.Amt;
  const amountText = text(amountNode);
  const currency = typeof amountNode === "object" && amountNode !== null ? (amountNode as Node)["@Ccy"] : undefined;
  if (currency !== "EUR") throw new CamtParseError("currency");
  const indicator = text(entry.CdtDbtInd);
  if (indicator !== "CRDT" && indicator !== "DBIT") throw new CamtParseError("credit_debit_indicator");
  const cents = toCents(amountText);
  if (cents === 0n) throw new CamtParseError("zero_amount");

  const bookingDate = date(entry.BookgDt);
  if (!bookingDate) throw new CamtParseError("booking_date");

  // Counterparty and remittance only when the entry holds a single transaction (no batch).
  const details = ((entry.NtryDtls as Node[] | undefined) ?? []).flatMap((d) => (d.TxDtls as Node[] | undefined) ?? []);
  const single = details.length === 1 ? details[0]! : null;
  const party = indicator === "CRDT" ? "Dbtr" : "Cdtr";
  const parties = single ? (single.RltdPties as Node | undefined) : undefined;
  const partyNode = parties?.[party] as Node | undefined;
  // From version 08 on the name sits inside <Pty>.
  const name = text(partyNode?.Nm) || text(path(partyNode, "Pty", "Nm"));
  const counterpartyIban = normalizeIban(text(path(parties, `${party}Acct`, "Id", "IBAN")));
  const remittance = single
    ? (((single.RmtInf as Node | undefined)?.Ustrd as unknown[] | undefined) ?? []).map(text).join(" ")
    : "";
  const remittanceInfo = (remittance || text(entry.AddtlNtryInf)).replace(/\s+/g, " ").trim();

  return {
    bookingDate,
    valueDate: date(entry.ValDt),
    amountCents: indicator === "CRDT" ? cents : -cents,
    currency: "EUR",
    counterpartyName: name || null,
    counterpartyIban: counterpartyIban || null,
    remittanceInfo,
  };
}

function status(entry: Node): string {
  const sts = entry.Sts;
  // Up to version 04 a plain code, later <Sts><Cd>BOOK</Cd></Sts>.
  return typeof sts === "object" && sts !== null ? text((sts as Node).Cd) : text(sts);
}

function date(node: unknown): string | null {
  const value = text(path(node, "Dt")) || text(path(node, "DtTm")).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/** "1234.5" → 123450n. Exact; never goes through a floating-point number. */
function toCents(value: string): bigint {
  const m = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(value);
  if (!m) throw new CamtParseError("amount");
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
}

function normalizeIban(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

function text(node: unknown): string {
  if (typeof node === "string") return node.trim();
  if (typeof node === "object" && node !== null && "#text" in node) return String((node as Node)["#text"]).trim();
  return "";
}

function path<T = unknown>(node: unknown, ...keys: string[]): T | undefined {
  let current: unknown = node;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Node)[key];
  }
  return current as T | undefined;
}
