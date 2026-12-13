import type { MeResponse } from "@hv/contracts";
import type { ReactNode } from "react";
import { AppShell } from "../../components/app-shell";
import { apiGet } from "../../lib/api";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await apiGet<MeResponse>("/auth/me");
  return <AppShell me={me}>{children}</AppShell>;
}
