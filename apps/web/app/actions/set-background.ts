"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { BACKGROUND_COOKIE, isBackgroundPreset } from "../../lib/background";
import { config } from "../../lib/config";

export async function setBackground(formData: FormData): Promise<void> {
  const raw = formData.get("background");
  const value = typeof raw === "string" ? raw : undefined;
  if (!isBackgroundPreset(value)) return;
  (await cookies()).set(BACKGROUND_COOKIE, value, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
    secure: config.cookieSecure,
  });
  revalidatePath("/", "layout");
}
