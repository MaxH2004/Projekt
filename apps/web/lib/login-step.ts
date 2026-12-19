export type LoginStep = "credentials" | "totp";

export interface LoginStepTransition {
  readonly requiresTotp?: boolean;
  readonly resetToCredentials?: boolean;
}

/**
 * Computes the next step of the two-step login form without carrying stale
 * `requiresTotp` flags across accounts or leaving users stuck after lockout.
 */
export function nextLoginStep(current: LoginStep, result: LoginStepTransition): LoginStep {
  if (result.requiresTotp) return "totp";
  if (result.resetToCredentials) return "credentials";
  return current;
}
