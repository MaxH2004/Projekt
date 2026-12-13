import { apiRequest } from "../../../../lib/api";

/** All data of the organization as one JSON file, as a download. */
export async function GET(request: Request): Promise<Response> {
  const res = await apiRequest("GET", "/organization/export");
  if (res.status === 401) return Response.redirect(new URL("/login", request.url), 307);
  if (!res.ok) return new Response(null, { status: 500 });
  const day = new Date().toISOString().slice(0, 10);
  return new Response(res.body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="flataro-export-${day}.json"`,
      "cache-control": "private, no-store",
    },
  });
}
