/** Search parameters as Next.js passes them to a page. */
export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** First value of a search parameter, or undefined. */
export function param(params: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const value = params[name];
  return Array.isArray(value) ? value[0] : value;
}
