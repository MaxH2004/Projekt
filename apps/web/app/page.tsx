import { FORMAT_LOCALE, type MeResponse } from "@hv/contracts";
import { AppShell } from "../components/app-shell";
import { LandingPage, type LandingCopy } from "../components/landing-page";
import { OverviewDashboard } from "../components/overview-dashboard";
import { apiGetOptional } from "../lib/api";
import { getTranslate } from "../lib/locale";

export default async function HomePage() {
  const me = await apiGetOptional<MeResponse>("/auth/me");
  if (me) {
    return (
      <AppShell me={me}>
        <OverviewDashboard />
      </AppShell>
    );
  }

  const { locale, t } = await getTranslate();
  const copy: LandingCopy = {
    login: t("login.title"),
    register: t("register.title"),
    startFree: t("landing.startFree"),
    toLogin: t("landing.toLogin"),
    heroKicker: t("landing.hero.kicker"),
    heroTitle: t("landing.hero.title"),
    heroLead: t("landing.hero.lead"),
    heroHint: t("landing.hero.hint"),
    bankTitle: t("landing.bank.title"),
    bankSubtitle: t("landing.bank.subtitle"),
    bankBadgeOpen: t("landing.bank.badgeOpen", { count: "{count}" }),
    bankBadgeAll: t("landing.bank.badgeAll"),
    bankSuggestionLabel: t("landing.bank.suggestion"),
    bankBooked: t("landing.bank.booked"),
    bankBookRent: t("landing.bank.bookRent"),
    bankBookExpense: t("landing.bank.bookExpense"),
    bankReset: t("landing.bank.reset"),
    bankFootHint: t("landing.bank.footHint"),
    bankFootAll: t("landing.bank.footAll"),
    bankTagKnown: t("landing.bank.tagKnown"),
    bankTagAmount: t("landing.bank.tagAmount"),
    bankTagName: t("landing.bank.tagName"),
    bankTagVendor: t("landing.bank.tagVendor"),
    marquee: [
      t("landing.marquee.1"),
      t("landing.marquee.2"),
      t("landing.marquee.3"),
      t("landing.marquee.4"),
      t("landing.marquee.5"),
      t("landing.marquee.6"),
      t("landing.marquee.7"),
      t("landing.marquee.8"),
    ],
    reliefKicker: t("landing.relief.kicker"),
    reliefTitle: t("landing.relief.title"),
    reliefLead: t("landing.relief.lead"),
    reliefManual: t("landing.relief.manual"),
    reliefAuto: t("landing.relief.auto"),
    reliefTasks: [
      t("landing.relief.task1"),
      t("landing.relief.task2"),
      t("landing.relief.task3"),
      t("landing.relief.task4"),
      t("landing.relief.task5"),
    ],
    reliefAutomatic: t("landing.relief.automatic"),
    reliefPerMonthManual: t("landing.relief.perMonthManual"),
    reliefPerMonthAuto: t("landing.relief.perMonthAuto", { pct: "{pct}" }),
    flowKicker: t("landing.flow.kicker"),
    flowTitle: t("landing.flow.title"),
    flowSteps: [
      { kicker: t("landing.flow.s1.kicker"), title: t("landing.flow.s1.title"), short: t("landing.flow.s1.short"), desc: t("landing.flow.s1.desc") },
      { kicker: t("landing.flow.s2.kicker"), title: t("landing.flow.s2.title"), short: t("landing.flow.s2.short"), desc: t("landing.flow.s2.desc") },
      { kicker: t("landing.flow.s3.kicker"), title: t("landing.flow.s3.title"), short: t("landing.flow.s3.short"), desc: t("landing.flow.s3.desc") },
    ],
    calcKicker: t("landing.calc.kicker"),
    calcTitle: t("landing.calc.title"),
    calcLead: t("landing.calc.lead"),
    calcUnitsLabel: t("landing.calc.unitsLabel"),
    calcUnitSingular: t("landing.calc.unitSingular"),
    calcUnitPlural: t("landing.calc.unitPlural"),
    calcOptSettlement: t("landing.calc.optSettlement"),
    calcOptBank: t("landing.calc.optBank"),
    calcOptTax: t("landing.calc.optTax"),
    calcManualLabel: t("landing.calc.manualLabel"),
    calcAutoLabel: t("landing.calc.autoLabel"),
    calcSavedLabel: t("landing.calc.savedLabel"),
    calcHoursPerYear: t("landing.calc.hoursPerYear", { hours: "{hours}" }),
    calcHoursWord: t("landing.calc.hoursWord"),
    calcDaysNote: t("landing.calc.daysNote", { days: "{days}" }),
    calcCtaPrefix: t("landing.calc.ctaPrefix"),
    calcCtaSuffix: t("landing.calc.ctaSuffix"),
    distKicker: t("landing.dist.kicker"),
    distTitle: t("landing.dist.title"),
    distLead: t("landing.dist.lead"),
    distCostsHeader: t("landing.dist.costsHeader"),
    distSumLabel: t("landing.dist.sumLabel"),
    distKeyArea: t("landing.dist.keyArea"),
    distKeyUnits: t("landing.dist.keyUnits"),
    distKeyUse: t("landing.dist.keyUse"),
    distUnitWord: t("landing.dist.unitWord"),
    distSampleLink: t("landing.dist.sampleLink"),
    distCosts: [
      { id: "water", label: t("landing.dist.c1"), amt: 1840, defaultKey: "area" },
      { id: "waste", label: t("landing.dist.c2"), amt: 960, defaultKey: "units" },
      { id: "ins", label: t("landing.dist.c3"), amt: 1180, defaultKey: "area" },
      { id: "heat", label: t("landing.dist.c4"), amt: 3450, defaultKey: "use" },
    ],
    compareKicker: t("landing.compare.kicker"),
    compareTitle: t("landing.compare.title"),
    compareCols: [
      { kicker: t("landing.compare.c1.kicker"), title: t("landing.compare.c1.title"), body: t("landing.compare.c1.body") },
      { kicker: t("landing.compare.c2.kicker"), title: t("landing.compare.c2.title"), body: t("landing.compare.c2.body") },
      { kicker: t("landing.compare.c3.kicker"), title: t("landing.compare.c3.title"), body: t("landing.compare.c3.body") },
    ],
    faqKicker: t("landing.faq.kicker"),
    faqTitle: t("landing.faq.title"),
    faqs: [
      { q: t("landing.faq.q1"), a: t("landing.faq.a1") },
      { q: t("landing.faq.q2"), a: t("landing.faq.a2") },
      { q: t("landing.faq.q3"), a: t("landing.faq.a3") },
      { q: t("landing.faq.q4"), a: t("landing.faq.a4") },
      { q: t("landing.faq.q5"), a: t("landing.faq.a5") },
      { q: t("landing.faq.q6"), a: t("landing.faq.a6") },
      { q: t("landing.faq.q7"), a: t("landing.faq.a7") },
      { q: t("landing.faq.q8"), a: t("landing.faq.a8") },
    ],
    finalKicker: t("landing.final.kicker"),
    finalTitle: t("landing.final.title"),
    footerTagline: t("landing.footer.tagline"),
  };

  return <LandingPage copy={copy} locale={FORMAT_LOCALE[locale]} />;
}
