"use client";

import { useActionState, useRef, useState } from "react";
import type { LoginFormState } from "../app/actions/auth";
import { nextLoginStep, type LoginStep } from "../lib/login-step";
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
 * Keeps the password only in a JS ref between steps (never rendered in a hidden DOM input).
 */
export function LoginForm({
  action,
  labels,
}: {
  action: (previous: LoginFormState, data: FormData) => Promise<LoginFormState>;
  labels: LoginFormLabels;
}) {
  const [step, setStep] = useState<LoginStep>("credentials");
  const [email, setEmail] = useState("");
  const [hideError, setHideError] = useState(false);
  const passwordRef = useRef("");

  const [state, formAction, pending] = useActionState(async (prev: LoginFormState, data: FormData) => {
    setHideError(false);
    if (step === "credentials") {
      const submittedEmail = String(data.get("email") ?? "");
      const submittedPassword = String(data.get("password") ?? "");
      setEmail(submittedEmail);
      passwordRef.current = submittedPassword;
    } else {
      data.set("email", email);
      data.set("password", passwordRef.current);
    }

    const next = await action(prev, data);
    const targetStep = nextLoginStep(step, next);
    setStep(targetStep);
    if (targetStep === "credentials" || (!next.error && !next.requiresTotp)) {
      passwordRef.current = "";
    }
    return next;
  }, INITIAL);

  const handleBack = () => {
    passwordRef.current = "";
    setStep("credentials");
    setHideError(true);
  };

  return (
    <form action={formAction} className="form">
      {state.error && !hideError ? (
        <p className="error" role="alert">
          {state.error.message}
        </p>
      ) : null}

      {step === "totp" ? (
        <>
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
            <input name="email" type="email" autoComplete="username" required defaultValue={email} />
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
