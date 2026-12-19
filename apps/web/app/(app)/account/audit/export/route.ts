import type { AuditEntry } from "@hv/contracts";
import { NextResponse } from "next/server";
import { apiRequest } from "../../../../../lib/api";

const PAGE_SIZE = 500;
const MAX_PAGES = 100;

/** Streams the organization's append-only audit log as a JSON file download. */
export async function GET(): Promise<Response> {
  const entries: AuditEntry[] = [];
  let before: number | undefined;
  let truncated = false;

  for (let page = 0; page < MAX_PAGES; page++) {
    const query = before !== undefined ? `&before=${before}` : "";
    const res = await apiRequest("GET", `/organization/audit-log?limit=${PAGE_SIZE}${query}`);
    if (!res.ok) {
      return new NextResponse(null, { status: res.status });
    }
    const batch = (await res.json()) as AuditEntry[];
    entries.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    if (page === MAX_PAGES - 1) truncated = true;
    before = batch[batch.length - 1]!.id;
  }

  const today = new Date().toISOString().slice(0, 10);
  const payload = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      retentionNote: "Append-only audit log; retain financial records for 10 years (GoBD / § 147 AO).",
      count: entries.length,
      truncated,
      entries,
    },
    null,
    2,
  );

  return new NextResponse(payload, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="unitwerk-audit-${today}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
