import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { ApiFailure } from "./api";

/** Text value of a form field, trimmed; empty is "". */
export function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** Builds `path?error=code&fields=a,b`, keeping existing query parameters. */
export function withError(path: string, code: string, fields?: readonly string[]): string {
  const [base, query = ""] = path.split("?") as [string, string?];
  const params = new URLSearchParams(query);
  params.delete("error");
  params.delete("fields");
  params.set("error", code);
  if (fields?.length) params.set("fields", fields.join(","));
  return `${base}?${params.toString()}`;
}

/**
 * Runs a form action against the API. On an API error the user goes back to
 * `back` with the error code in the URL; on success to `next` (default `back`).
 */
export async function submit(back: string, action: () => Promise<string | void>): Promise<never> {
  let target: string;
  try {
    target = (await action()) ?? back;
  } catch (err) {
    if (err instanceof ApiFailure) redirect(withError(back, err.body.code, err.body.fields));
    throw err;
  }
  revalidatePath("/", "layout");
  redirect(target);
}

/** Goes back with `validation_failed` for the given fields. */
export function invalid(back: string, fields: readonly string[]): never {
  redirect(withError(back, "validation_failed", fields));
}
