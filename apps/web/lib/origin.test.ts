import { describe, expect, it } from "vitest";
import { config } from "./config";
import { resolvePublicOrigin } from "./origin";

const headers = (entries: Record<string, string>) => new Headers(entries);

describe("resolvePublicOrigin", () => {
  it("prefers explicit config.publicOrigin over forwarded headers", () => {
    const previous = config.publicOrigin;
    config.publicOrigin = "https://app.unitwerk.example";
    try {
      expect(
        resolvePublicOrigin(
          headers({ "x-forwarded-proto": "http", "x-forwarded-host": "evil.example" }),
          "http://localhost:3000/login",
        ),
      ).toBe("https://app.unitwerk.example");
    } finally {
      config.publicOrigin = previous;
    }
  });

  it("uses validated forwarded proto and host headers", () => {
    const previous = config.publicOrigin;
    config.publicOrigin = undefined;
    try {
      expect(
        resolvePublicOrigin(headers({ "x-forwarded-proto": "https, http", "x-forwarded-host": " app.example.com:8443, proxy.local" })),
      ).toBe("https://app.example.com:8443");
      expect(resolvePublicOrigin(headers({ "x-forwarded-proto": "http", host: "127.0.0.1:3000" }))).toBe("http://127.0.0.1:3000");
    } finally {
      config.publicOrigin = previous;
    }
  });

  it("rejects spoofed host or non-http proto headers and falls back safely", () => {
    const previous = config.publicOrigin;
    config.publicOrigin = undefined;
    try {
      for (const bad of [
        headers({ "x-forwarded-proto": "javascript", "x-forwarded-host": "app.example.com" }),
        headers({ "x-forwarded-proto": "https", "x-forwarded-host": "evil.com/path" }),
        headers({ "x-forwarded-proto": "https", "x-forwarded-host": "user@evil.com" }),
        headers({ "x-forwarded-proto": "https", host: "evil.com\\bad" }),
      ]) {
        expect(resolvePublicOrigin(bad, "https://fallback.example.com/auth/oauth/google")).toBe("https://fallback.example.com");
      }
      expect(resolvePublicOrigin(headers({}), "not a url")).toBe("http://127.0.0.1:3000");
      expect(resolvePublicOrigin(headers({}))).toBe("http://127.0.0.1:3000");
    } finally {
      config.publicOrigin = previous;
    }
  });
});
