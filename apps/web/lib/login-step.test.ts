import { describe, expect, it } from "vitest";
import { nextLoginStep } from "./login-step";

describe("nextLoginStep", () => {
  it("moves from credentials to totp when the API requires a second factor", () => {
    expect(nextLoginStep("credentials", { requiresTotp: true })).toBe("totp");
  });

  it("returns from totp to credentials on lockout or invalid credentials", () => {
    expect(nextLoginStep("totp", { resetToCredentials: true })).toBe("credentials");
  });

  it("keeps credentials on a regular error even after backing out of totp", () => {
    const afterBack = "credentials";
    expect(nextLoginStep(afterBack, { resetToCredentials: false })).toBe("credentials");
    expect(nextLoginStep(afterBack, {})).toBe("credentials");
  });

  it("stays on totp when an invalid 2FA code is submitted", () => {
    expect(nextLoginStep("totp", { resetToCredentials: false })).toBe("totp");
  });
});
