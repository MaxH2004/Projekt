import { apiRequest } from "../../../../lib/api";

/** Downloads the Anlage V (§ 21 EStG) report for a year as CSV or JSON. */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const year = url.searchParams.get("year") ?? String(new Date().getUTCFullYear());
  const yearNum = /^\d{4}$/.test(year) ? Number(year) : NaN;
  if (!Number.isInteger(yearNum) || yearNum < 2000 || yearNum > 2100) return new Response(null, { status: 400 });
  const format = url.searchParams.get("format") === "json" ? "json" : "csv";
  const propertyId = url.searchParams.get("propertyId");
  const query = new URLSearchParams({ year, ...(propertyId ? { propertyId } : {}) });
  const apiPath = format === "csv" ? `/tax/anlage-v/csv?${query}` : `/tax/anlage-v?${query}`;
  const res = await apiRequest("GET", apiPath);
  if (res.status === 401) return Response.redirect(new URL("/login", request.url), 307);
  if (!res.ok) return new Response(null, { status: res.status === 400 || res.status === 404 ? res.status : 500 });
  return new Response(res.body, {
    headers: {
      "content-type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="anlage-v-${year}.${format}"`,
      "cache-control": "private, no-store",
    },
  });
}
