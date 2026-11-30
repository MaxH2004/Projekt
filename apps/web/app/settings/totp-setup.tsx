"use client";

import { useActionState } from "react";
import { confirmTotp, startTotp, type TotpState } from "../actions/security";

/** Texts are passed in by the server page; this component has none of its own. */
export interface TotpTexts {
  readonly start: string;
  readonly secretLabel: string;
  readonly linkLabel: string;
  readonly codeLabel: string;
  readonly confirm: string;
  readonly done: string;
  readonly errors: Readonly<Record<string, string>>;
}

export function TotpSetup({ texts }: { texts: TotpTexts }) {
  const [state, action, pending] = useActionState(
    async (previous: TotpState, form: FormData) => (previous.step === "confirm" ? confirmTotp(previous, form) : startTotp()),
    { step: "start" } as TotpState,
  );
  const error = "error" in state && state.error ? (texts.errors[state.error] ?? texts.errors.unknown) : null;

  if (state.step === "done") return <p role="status" className="ok">{texts.done}</p>;
  return (
    <form action={action} className="stack">
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
      {state.step === "confirm" ? (
        <>
          <p>
            {texts.secretLabel} <code className="mono">{state.setup.secret}</code>
          </p>
          <p>
            <a href={state.setup.uri}>{texts.linkLabel}</a>
          </p>
          <label>
            {texts.codeLabel}
            <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required />
          </label>
          <button type="submit" disabled={pending}>
            {texts.confirm}
          </button>
        </>
      ) : (
        <button type="submit" disabled={pending}>
          {texts.start}
        </button>
      )}
    </form>
  );
}
