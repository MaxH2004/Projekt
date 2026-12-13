import { createHash } from "node:crypto";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { BankTransaction } from "./port.js";

/**
 * Reader for account statements in ISO 20022 camt.053 (versions 001.02 to
 * 001.08), the format German banks offer for download. Only booked entries in
 * euro become transactions; everything else is reported as skipped.
 *
 * Written against the published structure of the message, not against files
 * of real banks; see docs/BACKLOG.md.
 */
export interface CamtStatement {
  /** IBAN of the account the statement belongs to. */
  readonly iban: string;
  readonly transactions: readonly BankTransaction[];
  readonly skipped: readonly { readonly reason: "not_booked" | "not_eur" | "zero_amount"; readonly bookingDate: string | null }[];
}

export class CamtFormatError extends Error {
  constructor(detail: string) {
    super(`Not a readable camt.053 statement: ${detail}`);
    this.name = "CamtFormatError";
  }
}

/** Placeholders banks put where they have no reference. */
const NO_REFERENCE = new Set(["", "NONREF", "NOTPROVIDED", "NOT PROVIDED"]);

type Node = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  removeNSPrefix: true,
  // Keep every value as written: amounts and references must not become numbers.
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => ["Stmt", "Ntry", "NtryDtls", "TxDtls", "Ustrd"].includes(name),
  processEntities: true,
});

const IBAN_FORMAT = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/;
const MAX_AMOUNT_CENTS = 100_000_000_000n;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export function parseCamt053(xml: string): CamtStatement[] {
  if (xml.includes("\0")) throw new CamtFormatError("NUL bytes are not accepted");
  // Statements need no DTD; refusing one rules out entity expansion attacks.
  if (/<!DOCTYPE/i.test(xml)) throw new CamtFormatError("document type declarations are not accepted");
  const valid = XMLValidator.validate(xml);
  if (valid !== true) {
    throw new CamtFormatError(valid.err?.msg ?? "malformed XML");
  }
  let doc: Node;
  try {
    doc = parser.parse(xml) as Node;
  } catch (err) {
    throw new CamtFormatError(err instanceof Error ? err.message : "invalid XML");
  }
  const statements = path(doc, "Document", "BkToCstmrStmt", "Stmt");
  if (!Array.isArray(statements) || statements.length === 0) throw new CamtFormatError("no statement");

  // Group paginated/multi-day <Stmt> blocks by IBAN before deduplicating keys/refs.
  const entriesByIban = new Map<string, Node[]>();
  for (const rawStmt of statements) {
    const stmt = rawStmt as Node;
    const iban = text(path(stmt, "Acct", "Id", "IBAN"))?.replace(/\s+/g, "").toUpperCase();
    if (!iban || !IBAN_FORMAT.test(iban)) throw new CamtFormatError("statement without valid IBAN");
    const entries = (path(stmt, "Ntry") as Node[] | undefined) ?? [];
    const bucket = entriesByIban.get(iban) ?? [];
    bucket.push(...entries);
    entriesByIban.set(iban, bucket);
  }
  return [...entriesByIban.entries()].map(([iban, entries]) => buildStatement(iban, entries));
}

function buildStatement(iban: string, entries: readonly Node[]): CamtStatement {
  const readGroups = entries.map((entry) => readEntry(entry));
  // An entry-level bank reference identifies an entry only if it is unique across entries in the statement.
  const entryRefCount = new Map<string, number>();
  for (const group of readGroups) {
    if (group.kind === "ok" && group.entryRef) entryRefCount.set(group.entryRef, (entryRefCount.get(group.entryRef) ?? 0) + 1);
  }
  type FlatEntry =
    | { kind: "ok"; transaction: Omit<BankTransaction, "providerTransactionId">; endToEndId: string | null; bankRef: string | null }
    | { kind: "skip"; reason: "not_booked" | "not_eur" | "zero_amount"; bookingDate: string | null };

  const read: FlatEntry[] = readGroups.flatMap<FlatEntry>((group) => {
    if (group.kind === "skip") return [group];
    const trustedEntryRef = group.entryRef && entryRefCount.get(group.entryRef) === 1 ? group.entryRef : null;
    return group.items.map((item) => ({
      kind: "ok" as const,
      transaction: item.transaction,
      endToEndId: item.endToEndId,
      bankRef: item.txRef ?? (trustedEntryRef ? (group.items.length > 1 ? `${trustedEntryRef}#${item.batchIndex}` : trustedEntryRef) : null),
    }));
  });
  const refCount = new Map<string, number>();
  for (const r of read) if (r.kind === "ok" && r.bankRef) refCount.set(r.bankRef, (refCount.get(r.bankRef) ?? 0) + 1);
  const keyCount = new Map<string, number>();

  const transactions: BankTransaction[] = [];
  const skipped: CamtStatement["skipped"][number][] = [];
  for (const r of read) {
    if (r.kind === "skip") {
      skipped.push({ reason: r.reason, bookingDate: r.bookingDate });
      continue;
    }
    let id: string;
    if (r.bankRef && refCount.get(r.bankRef) === 1) {
      id = Buffer.byteLength(r.bankRef) > 200 ? `ref:sha256:${sha256(r.bankRef)}` : `ref:${r.bankRef}`;
    } else {
      // No usable reference: hash content plus position among identical entries,
      // bounding external_id safely below PostgreSQL's B-tree tuple limit.
      const t = r.transaction;
      const key = [t.bookingDate, t.amountCents, r.endToEndId ?? "", t.counterpartyIban ?? "", t.remittanceInfo].join("|");
      const n = (keyCount.get(key) ?? 0) + 1;
      keyCount.set(key, n);
      id = `key:sha256:${sha256(key)}#${n}`;
    }
    transactions.push({ ...r.transaction, providerTransactionId: id });
  }
  return { iban, transactions, skipped };
}

interface ReadItem {
  readonly transaction: Omit<BankTransaction, "providerTransactionId">;
  readonly txRef: string | null;
  readonly endToEndId: string | null;
  readonly batchIndex: number;
}

type ReadEntry =
  | { kind: "ok"; entryRef: string | null; items: readonly ReadItem[] }
  | { kind: "skip"; reason: "not_booked" | "not_eur" | "zero_amount"; bookingDate: string | null };

function readEntry(entry: Node): ReadEntry {
  // 001.02 writes <Sts>BOOK</Sts>, later versions <Sts><Cd>BOOK</Cd></Sts>.
  const status = text(path(entry, "Sts", "Cd")) ?? text(path(entry, "Sts"));
  const bookingDate = date(path(entry, "BookgDt"));
  if (status !== "BOOK") return { kind: "skip", reason: "not_booked", bookingDate };
  if (!bookingDate) throw new CamtFormatError("booked entry without booking date");

  const amountNode = path(entry, "Amt") as Node | string | undefined;
  const currency = typeof amountNode === "object" ? text(amountNode["@Ccy"]) : null;
  if (currency !== "EUR") return { kind: "skip", reason: "not_eur", bookingDate };
  const magnitude = cents(typeof amountNode === "object" ? text(amountNode["#text"]) : text(amountNode));
  if (magnitude === 0n) return { kind: "skip", reason: "zero_amount", bookingDate };

  const direction = text(path(entry, "CdtDbtInd"));
  if (direction !== "CRDT" && direction !== "DBIT") throw new CamtFormatError("entry without credit or debit indicator");
  const signedEntry = direction === "CRDT" ? magnitude : -magnitude;
  const entryRef = reference(path(entry, "AcctSvcrRef"));
  const valueDate = date(path(entry, "ValDt"));
  const addtlInfo = text(path(entry, "AddtlNtryInf"));

  const entryDetails = (path(entry, "NtryDtls") as Node[] | undefined) ?? [];
  const allTxDetails = entryDetails.flatMap((d) => (path(d, "TxDtls") as Node[] | undefined) ?? []);

  // Split batch bookings only when every detail has a positive EUR amount whose signed sum matches the entry.
  if (allTxDetails.length > 1) {
    const subAmounts = allTxDetails.map((d) => txDetailAmount(d));
    if (subAmounts.every((a) => a !== null && a.currency === "EUR" && a.magnitude > 0n)) {
      const items = allTxDetails.map((details, index) => {
        const subDir = text(path(details, "CdtDbtInd")) ?? direction;
        if (subDir !== "CRDT" && subDir !== "DBIT") throw new CamtFormatError("transaction detail without credit or debit indicator");
        return buildItem(details, bookingDate, valueDate, subAmounts[index]!.magnitude, subDir === "CRDT", addtlInfo, index + 1);
      });
      const signedSum = items.reduce((sum, item) => sum + item.transaction.amountCents, 0n);
      if (signedSum === signedEntry) {
        return { kind: "ok", entryRef, items };
      }
    }
  }

  const first = allTxDetails[0] ?? {};
  const item = buildItem(first, bookingDate, valueDate, magnitude, direction === "CRDT", addtlInfo, 1);
  return {
    kind: "ok",
    entryRef,
    // Do not adopt a single child's txRef when collapsing an unsplit multi-detail batch.
    items: [allTxDetails.length > 1 ? { ...item, txRef: null } : item],
  };
}

function buildItem(
  details: Node,
  bookingDate: string,
  valueDate: string | null,
  magnitude: bigint,
  incoming: boolean,
  addtlInfo: string | null,
  batchIndex: number,
): ReadItem {
  const party = path(details, "RltdPties", incoming ? "Dbtr" : "Cdtr") as Node | undefined;
  const counterpartyName = text(path(party, "Pty", "Nm")) ?? text(path(party, "Nm"));
  const rawIban = text(path(details, "RltdPties", incoming ? "DbtrAcct" : "CdtrAcct", "Id", "IBAN"))?.replace(/\s+/g, "").toUpperCase() ?? null;
  const counterpartyIban = rawIban && IBAN_FORMAT.test(rawIban) ? rawIban : null;
  const unstructured = ((path(details, "RmtInf", "Ustrd") as unknown[] | undefined) ?? []).map(text).filter(Boolean).join(" ");
  const remittanceInfo = unstructured || addtlInfo || "";

  return {
    txRef: reference(path(details, "Refs", "AcctSvcrRef")),
    endToEndId: reference(path(details, "Refs", "EndToEndId")),
    batchIndex,
    transaction: {
      bookingDate,
      valueDate,
      amountCents: incoming ? magnitude : -magnitude,
      currency: "EUR",
      counterpartyName: counterpartyName ?? null,
      counterpartyIban,
      remittanceInfo: remittanceInfo.replace(/\s+/g, " ").trim(),
    },
  };
}

function readAmountNode(node: unknown): { currency: string | null; magnitude: bigint } | null {
  if (node === undefined || node === null) return null;
  const currency = typeof node === "object" ? text((node as Node)["@Ccy"]) : null;
  const raw = typeof node === "object" ? text((node as Node)["#text"]) : text(node);
  if (raw === null) return null;
  return { currency, magnitude: cents(raw) };
}

function txDetailAmount(details: Node): { currency: string | null; magnitude: bigint } | null {
  const candidates = [
    path(details, "Amt"),
    path(details, "AmtDtls", "TxAmt", "Amt"),
    path(details, "AmtDtls", "CntrValAmt", "Amt"),
    path(details, "AmtDtls", "InstdAmt", "Amt"),
  ];
  let firstNonEur: { currency: string | null; magnitude: bigint } | null = null;
  for (const node of candidates) {
    const parsed = readAmountNode(node);
    if (!parsed) continue;
    if (parsed.currency === "EUR") return parsed;
    firstNonEur ??= parsed;
  }
  return firstNonEur;
}

function path(node: unknown, ...keys: string[]): unknown {
  let current = node;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Node)[key];
  }
  return current;
}

function text(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "object" && value !== null && typeof (value as Node)["#text"] === "string") return text((value as Node)["#text"]);
  return null;
}

function reference(value: unknown): string | null {
  const ref = text(value);
  return ref === null || NO_REFERENCE.has(ref.toUpperCase()) ? null : ref;
}

/** <Dt>2026-03-02</Dt> or <DtTm>2026-03-02T10:00:00</DtTm>. */
function date(node: unknown): string | null {
  const value = text(path(node, "Dt")) ?? text(path(node, "DtTm"));
  if (!value) return null;
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new CamtFormatError(`invalid date ${value}`);
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const check = new Date(Date.UTC(y, m - 1, d));
  if (y < 1900 || y > 2199 || check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new CamtFormatError(`invalid date ${value}`);
  }
  return day;
}

function cents(value: string | null): bigint {
  const m = value === null ? null : /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(value);
  if (!m) throw new CamtFormatError(`invalid amount ${value}`);
  const parsed = BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
  if (parsed > MAX_AMOUNT_CENTS) throw new CamtFormatError(`amount exceeds maximum ${value}`);
  return parsed;
}
