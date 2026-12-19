"use client";

import { useActionState, useState } from "react";
import type { LoginFormState } from "../app/actions/auth";
import { Field } from "./field";

export interface LoginFormLabels {
  readonly email: string;
  readonly password: string;
  readonly totpCode: string;
  readonly totpStepHint: string;
  readonly submit: string;
  readonly verify: string;
  readonly back: string;
}

const INITIAL: LoginFormState = {};

/**
 * Two-step login form:
 * 1. Shows only e-mail and password.
 * 2. Shows the authenticator app / recovery code input only when the account actually has 2FA enabled.
 */
export function LoginForm({
  action,
  labels,
}: {
  action: (previous: LoginFormState, data: FormData) => Promise<LoginFormState>;
  labels: LoginFormLabels;
}) {
  const [credentials, setCredentials] = useState<{ email: string; password: string }>({ email: "", password: "" });
  const [dismissedTotp, setDismissedTotp] = useState(false);

  const [state, formAction, pending] = useActionState(async (prev: LoginFormState, data: FormData) => {
    setDismissedTotp(false);
    const email = String(data.get("email") ?? "");
    const password = String(data.get("password") ?? "");
    const next = await action(prev, data);
    if (next.requiresTotp) {
      setCredentials({ email, password });
    } else if (!next.error) {
      setCredentials({ email: "", password: "" });
    }
    return next;
  }, INITIAL);

  const showTotpStep = Boolean(state.requiresTotp && !dismissedTotp);

  const handleBack = () => {
    setDismissedTotp(true);
    setCredentials((prev) => ({ email: prev.email, password: "" }));
  };

  return (
    <form action={formAction} className="form">
      {state.error ? (
        <p className="error" role="alert">
          {state.error.message}
        </p>
      ) : null}

      {showTotpStep ? (
        <>
          <input type="hidden" name="email" value={credentials.email} />
          <input type="hidden" name="password" value={credentials.password} />
          <p className="muted">{labels.totpStepHint}</p>
          <Field label={labels.totpCode}>
            <input
              name="totpCode"
              autoComplete="one-time-code"
              inputMode="text"
              maxLength={24}
              required
              autoFocus
              data-field="totpCode recoveryCode"
            />
          </Field>
          <div className="row" style={{ gap: "0.75rem", alignItems: "center" }}>
            <button type="submit" className="primary" disabled={pending}>
              {labels.verify}
            </button>
            <button type="button" className="link-button" onClick={handleBack} disabled={pending}>
              {labels.back}
            </button>
          </div>
        </>
      ) : (
        <>
          <Field label={labels.email}>
            <input name="email" type="email" autoComplete="username" required defaultValue={credentials.email} />
          </Field>
          <Field label={labels.password}>
            <input name="password" type="password" autoComplete="current-password" required />
          </Field>
          <button type="submit" className="primary" disabled={pending}>
            {labels.submit}
          </button>
        </>
      )}
    </form>
  );
}
