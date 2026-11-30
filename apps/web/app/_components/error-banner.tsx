import type { MessageKey, Translate } from "../../lib/messages";
import { hasMessage } from "../../lib/messages";

/** Shows the error code from the URL, translated. Field names are shown as they are sent by the API. */
export function ErrorBanner({ t, error, fields }: { t: Translate; error?: string; fields?: string }) {
  if (!error) return null;
  const key = `error.${error}`;
  return (
    <p role="alert" className="error">
      {hasMessage(key) ? t(key as MessageKey) : t("error.unknown")}
      {fields ? ` (${fields.split(",").map((f) => (hasMessage(`field.${f}`) ? t(`field.${f}` as MessageKey) : f)).join(", ")})` : null}
    </p>
  );
}
