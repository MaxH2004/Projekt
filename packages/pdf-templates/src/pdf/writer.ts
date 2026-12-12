/**
 * Zero-dependency PDF 1.4 writer for A4 business letters and statements.
 * Uses standard Type1 Helvetica fonts with WinAnsiEncoding (CP1252), covering
 * German, French and Spanish text including umlauts, accents, §, ² and €.
 */

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN_X = 56;
const MARGIN_TOP = 56;
const MARGIN_BOTTOM = 58;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;

const CP1252_EXTRAS: Readonly<Record<number, number>> = {
  0x20ac: 0x80, // €
  0x201a: 0x82, // ‚
  0x0192: 0x83, // ƒ
  0x201e: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x02c6: 0x88, // ˆ
  0x2030: 0x89, // ‰
  0x0160: 0x8a, // Š
  0x2039: 0x8b, // ‹
  0x0152: 0x8c, // Œ
  0x017d: 0x8e, // Ž
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201c: 0x93, // “
  0x201d: 0x94, // ”
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x02dc: 0x98, // ˜
  0x2122: 0x99, // ™
  0x0161: 0x9a, // š
  0x203a: 0x9b, // ›
  0x0153: 0x9c, // œ
  0x017e: 0x9e, // ž
  0x0178: 0x9f, // Ÿ
};

/** Encodes a Unicode string as a WinAnsi PDF string literal using pure ASCII + octal escapes. */
export function encodePdfString(text: string): string {
  const normalized = text.normalize("NFC");
  let out = "(";
  for (const ch of normalized) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x000d) continue;
    let byte: number;
    if (cp === 0x00a0 || cp === 0x202f || cp === 0x2009 || cp === 0x0009 || cp === 0x000a) {
      byte = 0x20;
    } else if (cp === 0x2212 || cp === 0x2010 || cp === 0x2011) {
      byte = 0x2d; // '-'
    } else if (cp === 0x2082) {
      byte = 0x32; // '2' (e.g. CO₂ -> CO2)
    } else if (cp >= 0x20 && cp <= 0x7e) {
      byte = cp;
    } else if (cp >= 0xa1 && cp <= 0xff) {
      byte = cp;
    } else {
      byte = CP1252_EXTRAS[cp] ?? 0x3f; // '?'
    }

    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) {
      out += `\\${String.fromCharCode(byte)}`;
    } else if (byte >= 0x20 && byte <= 0x7e) {
      out += String.fromCharCode(byte);
    } else {
      out += `\\${byte.toString(8).padStart(3, "0")}`;
    }
  }
  return `${out})`;
}

/** Approximate Helvetica width (in points) for wrapping and right alignment. */
function charWidthEm(ch: string): number {
  const cp = ch.codePointAt(0)!;
  if (cp === 0x20 || cp === 0xa0 || cp === 0x202f) return 0.278;
  if ("ilI!|.,:;`'´·".includes(ch)) return 0.278;
  if ("frtj()[]-/„“”‘’".includes(ch)) return 0.333;
  if (ch === "—") return 1.0;
  if ("mwMW@%Œœ".includes(ch)) return 0.889;
  if ("ABCDGHKNOQRSUVXYZÄÖÜÀÁÂÃÅÇÑÒÓÔÕØÙÚÛ".includes(ch)) return 0.722;
  if ("EFLPTÈÉÊË".includes(ch)) return 0.611;
  return 0.556;
}

export function measureText(text: string, fontSize: number, bold = false): number {
  let sum = 0;
  for (const ch of text) sum += charWidthEm(ch);
  return sum * fontSize * (bold ? 1.05 : 1);
}

/** Splits a single word that exceeds maxWidth into character chunks that fit. */
function breakLongToken(token: string, maxWidth: number, fontSize: number, bold: boolean): string[] {
  if (measureText(token, fontSize, bold) <= maxWidth) return [token];
  const chunks: string[] = [];
  let cur = "";
  for (const ch of token) {
    const next = cur + ch;
    if (cur.length > 0 && measureText(next, fontSize, bold) > maxWidth) {
      chunks.push(cur);
      cur = ch;
    } else {
      cur = next;
    }
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

/**
 * Wraps text into lines fitting within maxWidth points, preserving explicit
 * newlines and non-breaking spaces (NBSP/NNBSP from Intl.NumberFormat).
 */
function wrapText(text: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const result: string[] = [];
  for (const para of text.replace(/\r\n?/g, "\n").split("\n")) {
    const rawWords = para.replace(/^[ \t]+|[ \t]+$/g, "").split(/[ \t]+/).filter(Boolean);
    if (rawWords.length === 0) {
      result.push("");
      continue;
    }
    const words = rawWords.flatMap((w) => breakLongToken(w, maxWidth, fontSize, bold));
    let line = words[0]!;
    for (let i = 1; i < words.length; i++) {
      const candidate = `${line} ${words[i]}`;
      if (measureText(candidate, fontSize, bold) <= maxWidth) {
        line = candidate;
      } else {
        result.push(line);
        line = words[i]!;
      }
    }
    result.push(line);
  }
  return result;
}

const fmt = (n: number) => n.toFixed(2);

export interface PdfTableColumn {
  readonly header: string;
  /** Fraction of content width; all columns should sum to 1. */
  readonly widthRatio: number;
  readonly align?: "left" | "right";
}

export interface PdfTableFooterRow {
  readonly label: string;
  readonly value: string;
  readonly bold?: boolean;
}

export class PdfDocument {
  private readonly pages: string[][] = [[]];
  private y = PAGE_HEIGHT - MARGIN_TOP;

  private get ops(): string[] {
    return this.pages[this.pages.length - 1]!;
  }

  private ensureSpace(needed: number): void {
    if (this.y - needed < MARGIN_BOTTOM) {
      this.pages.push([]);
      this.y = PAGE_HEIGHT - MARGIN_TOP;
    }
  }

  private drawText(x: number, y: number, text: string, opts: { size: number; bold?: boolean; gray?: number; align?: "left" | "right"; width?: number }): void {
    const font = opts.bold ? "F2" : "F1";
    let drawX = x;
    if (opts.align === "right" && opts.width !== undefined) {
      const w = measureText(text, opts.size, opts.bold);
      drawX = x + Math.max(0, opts.width - w);
    }
    const gray = opts.gray ?? 0.1;
    this.ops.push(`BT /${font} ${fmt(opts.size)} Tf ${fmt(gray)} g 1 0 0 1 ${fmt(drawX)} ${fmt(y)} Tm ${encodePdfString(text)} Tj ET`);
  }

  private drawLine(x1: number, y1: number, x2: number, y2: number, gray = 0.8, width = 0.6): void {
    this.ops.push(`q ${fmt(width)} w ${fmt(gray)} G ${fmt(x1)} ${fmt(y1)} m ${fmt(x2)} ${fmt(y2)} l S Q`);
  }

  private drawRect(x: number, y: number, w: number, h: number, fillGray: number): void {
    this.ops.push(`q ${fmt(fillGray)} g ${fmt(x)} ${fmt(y)} ${fmt(w)} ${fmt(h)} re f Q`);
  }

  space(points: number): void {
    this.y -= points;
  }

  senderLine(text: string): void {
    this.ensureSpace(18);
    this.drawText(MARGIN_X, this.y, text, { size: 8, gray: 0.4 });
    this.drawLine(MARGIN_X, this.y - 3, MARGIN_X + CONTENT_WIDTH * 0.62, this.y - 3, 0.78, 0.5);
    this.y -= 16;
  }

  addressBlock(lines: readonly string[]): void {
    const nonEmpty = lines.filter((l) => l.trim().length > 0);
    if (nonEmpty.length === 0) return;
    const lineHeight = 13.5;
    this.ensureSpace(nonEmpty.length * lineHeight + 10);
    for (const line of nonEmpty) {
      this.drawText(MARGIN_X, this.y, line, { size: 10 });
      this.y -= lineHeight;
    }
    this.y -= 8;
  }

  dateLine(text: string): void {
    this.ensureSpace(20);
    this.drawText(MARGIN_X, this.y, text, { size: 10, align: "right", width: CONTENT_WIDTH });
    this.y -= 22;
  }

  heading(text: string, level: 1 | 2 = 1): void {
    const size = level === 1 ? 15 : 11.5;
    const lineHeight = size * 1.35;
    const lines = wrapText(text, CONTENT_WIDTH, size, true);
    this.ensureSpace(lines.length * lineHeight + (level === 1 ? 12 : 8));
    if (level === 2) this.y -= 4;
    for (const line of lines) {
      this.drawText(MARGIN_X, this.y, line, { size, bold: true });
      this.y -= lineHeight;
    }
    this.y -= level === 1 ? 6 : 3;
  }

  paragraph(text: string, opts: { bold?: boolean; gray?: number; size?: number; spaceAfter?: number } = {}): void {
    const size = opts.size ?? 10;
    const lineHeight = size * 1.4;
    const lines = wrapText(text, CONTENT_WIDTH, size, opts.bold);
    for (const line of lines) {
      this.ensureSpace(lineHeight);
      if (line.length > 0) this.drawText(MARGIN_X, this.y, line, { size, bold: opts.bold, gray: opts.gray });
      this.y -= lineHeight;
    }
    this.y -= opts.spaceAfter ?? 7;
  }

  table(columns: readonly PdfTableColumn[], rows: readonly (readonly string[])[], footerRows: readonly PdfTableFooterRow[] = []): void {
    const colWidths = columns.map((c) => c.widthRatio * CONTENT_WIDTH);
    const colXs: number[] = [];
    let cursor = MARGIN_X;
    for (const w of colWidths) {
      colXs.push(cursor);
      cursor += w;
    }
    const fontSize = 9;
    const lineHeight = 12.2;
    const cellPadX = 4;
    const cellPadY = 5;

    const headerWrapped = columns.map((col, idx) => wrapText(col.header, colWidths[idx]! - cellPadX * 2, fontSize, true));
    const headerLines = Math.max(1, ...headerWrapped.map((w) => w.length));
    const headerHeight = headerLines * lineHeight + 7;

    const preparedRows = rows.map((row) => {
      const wrapped = columns.map((_, idx) => wrapText(row[idx] ?? "", colWidths[idx]! - cellPadX * 2, fontSize));
      const maxLines = Math.max(1, ...wrapped.map((w) => w.length));
      return { wrapped, rowHeight: maxLines * lineHeight + cellPadY * 2 };
    });

    const drawHeader = (minRowHeight: number) => {
      this.ensureSpace(headerHeight + minRowHeight);
      this.drawRect(MARGIN_X, this.y - headerHeight + 4, CONTENT_WIDTH, headerHeight, 0.94);
      columns.forEach((col, idx) => {
        const lines = headerWrapped[idx]!;
        lines.forEach((line, lineIdx) => {
          this.drawText(colXs[idx]! + cellPadX, this.y - 9 - lineIdx * lineHeight, line, {
            size: fontSize,
            bold: true,
            align: col.align ?? "left",
            width: colWidths[idx]! - cellPadX * 2,
          });
        });
      });
      this.drawLine(MARGIN_X, this.y - headerHeight + 4, MARGIN_X + CONTENT_WIDTH, this.y - headerHeight + 4, 0.5, 0.8);
      this.y -= headerHeight + 2;
    };

    const firstRowHeight = preparedRows[0]?.rowHeight ?? lineHeight + cellPadY * 2;
    drawHeader(firstRowHeight);

    for (const { wrapped, rowHeight } of preparedRows) {
      if (this.y - rowHeight < MARGIN_BOTTOM) {
        this.pages.push([]);
        this.y = PAGE_HEIGHT - MARGIN_TOP;
        drawHeader(rowHeight);
      }
      const startY = this.y - cellPadY - 3;
      columns.forEach((col, idx) => {
        const lines = wrapped[idx]!;
        lines.forEach((line, lineIdx) => {
          this.drawText(colXs[idx]! + cellPadX, startY - lineIdx * lineHeight, line, {
            size: fontSize,
            align: col.align ?? "left",
            width: colWidths[idx]! - cellPadX * 2,
          });
        });
      });
      this.y -= rowHeight;
      this.drawLine(MARGIN_X, this.y + 3, MARGIN_X + CONTENT_WIDTH, this.y + 3, 0.86, 0.45);
    }

    if (footerRows.length > 0) {
      const lastColIdx = columns.length - 1;
      const labelWidth = CONTENT_WIDTH - colWidths[lastColIdx]! - cellPadX * 2;
      const preparedFooter = footerRows.map((f) => {
        const bold = f.bold ?? true;
        const lines = wrapText(f.label, labelWidth, fontSize, bold);
        return { f, bold, lines, rowHeight: Math.max(1, lines.length) * lineHeight + cellPadY * 2 };
      });
      const footerTotalHeight = preparedFooter.reduce((sum, item) => sum + item.rowHeight, 0);
      this.ensureSpace(footerTotalHeight);
      this.drawLine(MARGIN_X, this.y + 3, MARGIN_X + CONTENT_WIDTH, this.y + 3, 0.4, 0.8);
      for (const { f, bold, lines, rowHeight } of preparedFooter) {
        const textY = this.y - cellPadY - 3;
        lines.forEach((line, lineIdx) => {
          this.drawText(MARGIN_X + cellPadX, textY - lineIdx * lineHeight, line, { size: fontSize, bold });
        });
        this.drawText(colXs[lastColIdx]! + cellPadX, textY, f.value, {
          size: fontSize,
          bold,
          align: "right",
          width: colWidths[lastColIdx]! - cellPadX * 2,
        });
        this.y -= rowHeight;
      }
    }
    this.y -= 10;
  }

  /** Serializes the document as valid PDF 1.4 bytes without mutating internal page state. */
  toBytes(pageFooter?: (page: number, total: number) => string): Uint8Array {
    const total = this.pages.length;
    const renderedPages = this.pages.map((pageOps, i) => {
      if (!pageFooter) return pageOps;
      const label = pageFooter(i + 1, total);
      const w = measureText(label, 8.5, false);
      const x = MARGIN_X + Math.max(0, CONTENT_WIDTH - w);
      return [...pageOps, `BT /F1 8.50 Tf 0.45 g 1 0 0 1 ${fmt(x)} 32.00 Tm ${encodePdfString(label)} Tj ET`];
    });

    const objects: string[] = [];
    const pageObjIds: number[] = [];
    for (let i = 0; i < total; i++) {
      pageObjIds.push(6 + i * 2);
    }

    // 1: Catalog, 2: Pages, 3: Helvetica, 4: Helvetica-Bold
    objects.push("<< /Type /Catalog /Pages 2 0 R >>");
    objects.push(`<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${total} >>`);
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");

    for (let i = 0; i < total; i++) {
      const contentObjId = 5 + i * 2;
      const stream = renderedPages[i]!.join("\n");
      objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
      objects.push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(PAGE_WIDTH)} ${fmt(PAGE_HEIGHT)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>`,
      );
    }

    const chunks: Uint8Array[] = [];
    const encoder = new TextEncoder();
    let offset = 0;
    const pushBytes = (bytes: Uint8Array) => {
      chunks.push(bytes);
      offset += bytes.length;
    };
    const pushAscii = (str: string) => pushBytes(encoder.encode(str));

    pushAscii("%PDF-1.4\n");
    // Four non-ASCII comment bytes per PDF 1.4 § 3.4.1 so binary transfer tools preserve bytes.
    pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    const offsets: number[] = [0];
    objects.forEach((body, idx) => {
      offsets.push(offset);
      pushAscii(`${idx + 1} 0 obj\n${body}\nendobj\n`);
    });

    const xrefOffset = offset;
    pushAscii(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
    for (let i = 1; i <= objects.length; i++) {
      pushAscii(`${String(offsets[i]!).padStart(10, "0")} 00000 n \n`);
    }
    pushAscii(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

    const out = new Uint8Array(offset);
    let pos = 0;
    for (const c of chunks) {
      out.set(c, pos);
      pos += c.length;
    }
    return out;
  }
}
