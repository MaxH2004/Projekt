"use client";

import { isLocale, type Locale } from "@hv/contracts";
import { useEffect, useState } from "react";
import { createTranslate } from "../lib/messages";

/** Shown when a page fails unexpectedly. Texts come from the catalog of the page's language. */
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  const [locale, setLocale] = useState<Locale>("de");
  useEffect(() => {
    const lang = document.documentElement.lang;
    if (isLocale(lang)) setLocale(lang);
  }, []);
  const t = createTranslate(locale);
  return (
    <section className="card narrow">
      <h1>{t("failure.title")}</h1>
      <p>{t("failure.text")}</p>
      <button type="button" onClick={reset}>
        {t("failure.retry")}
      </button>
    </section>
  );
}
