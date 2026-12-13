import { cookies } from "next/headers";

export const BACKGROUND_COOKIE = "uw_bg";

export const BACKGROUND_PRESETS = ["trees", "misty", "altbau", "terrace", "none"] as const;
export type BackgroundPreset = (typeof BACKGROUND_PRESETS)[number];

const PRESET_PATHS: Record<BackgroundPreset, string | null> = {
  trees: "/backgrounds/trees.jpg",
  misty: "/backgrounds/misty.jpg",
  altbau: "/backgrounds/altbau.jpg",
  terrace: "/backgrounds/terrace.jpg",
  none: null,
};

export function isBackgroundPreset(value: string | undefined): value is BackgroundPreset {
  return value !== undefined && (BACKGROUND_PRESETS as readonly string[]).includes(value);
}

/** Returns the active background preset from the cookie, defaulting to sunlit trees. */
export async function getBackgroundPreset(): Promise<{ id: BackgroundPreset; imagePath: string | null }> {
  const raw = (await cookies()).get(BACKGROUND_COOKIE)?.value;
  const id: BackgroundPreset = isBackgroundPreset(raw) ? raw : "trees";
  return { id, imagePath: PRESET_PATHS[id] };
}

export function backgroundImagePath(id: BackgroundPreset): string | null {
  return PRESET_PATHS[id];
}
