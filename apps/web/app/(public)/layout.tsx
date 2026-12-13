import { BrandMark } from "@hv/ui";
import Link from "next/link";
import type { ReactNode } from "react";
import { BrandWordmark } from "../../components/brand-wordmark";
import { getBackgroundPreset } from "../../lib/background";
import { getTranslate } from "../../lib/locale";
import { LanguageSwitcher } from "../language-switcher";

export default async function PublicLayout({ children }: { children: ReactNode }) {
  const [{ locale, t }, bg] = await Promise.all([getTranslate(), getBackgroundPreset()]);
  const bgStyle = bg.imagePath
    ? {
        backgroundImage: `linear-gradient(rgba(248, 250, 252, 0.46), rgba(248, 250, 252, 0.46)), url('${bg.imagePath}')`,
      }
    : undefined;

  return (
    <div className="public" style={bgStyle}>
      <header className="public-header">
        <div className="public-header-left">
          <Link href="/" className="public-back">
            ← {t("nav.home")}
          </Link>
          <Link href="/" className="brand-link">
            <span className="brand-mark">
              <BrandMark size={28} />
            </span>
            <BrandWordmark />
          </Link>
        </div>
        <LanguageSwitcher locale={locale} t={t} />
      </header>
      <main className="public-main">{children}</main>
    </div>
  );
}
