"use client";

import { useActionState } from "react";
import { confirmTotp, disableTotp, renewRecoveryCodes, startTotp, type CodesState, type TotpState } from "../actions/security";

/** Texts are passed in by the server page; client components have none of their own. */
export interface SecurityTexts {
  readonly start: string;
  readonly secretLabel: string;
  readonly linkLabel: string;
  readonly codeLabel: string;
  readonly secondFactorLabel: string;
  readonly passwordLabel: string;
  readonly confirm: string;
  readonly codesIntro: string;
  readonly renew: string;
  readonly disable: string;
  readonly disabled: string;
  readonly errors: Readonly<Record<string, string>>;
}

const errorText = (texts: SecurityTexts, code?: string): string | null => (code ? (texts.errors[code] ?? texts.errors.unknown ?? null) : null);

function Codes({ codes, texts }: { codes: readonly string[]; texts: SecurityTexts }) {
  return (
    <div className="card">
      <p>{texts.codesIntro}</p>
      <ul className="mono codes">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
    </div>
  );
}

function Alert({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="error">
      {text}
    </p>
  ) : null;
}

export function TotpSetup({ texts }: { texts: SecurityTexts }) {
  const [state, action, pending] = useActionState(
    async (previous: TotpState, form: FormData) => (previous.step === "confirm" ? confirmTotp(previous, form) : startTotp()),
    { step: "start" } as TotpState,
  );
  if (state.step === "codes") return <Codes codes={state.recoveryCodes} texts={texts} />;
  return (
    <form action={action} className="stack">
      <Alert text={errorText(texts, state.error)} />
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

export function TotpManage({ texts }: { texts: SecurityTexts }) {
  const [renewed, renew, renewing] = useActionState(renewRecoveryCodes, {} as CodesState);
  const [disabled, disable, disabling] = useActionState(disableTotp, {} as CodesState);
  if (disabled.done) return <p role="status">{texts.disabled}</p>;
  return (
    <>
      {renewed.recoveryCodes ? <Codes codes={renewed.recoveryCodes} texts={texts} /> : null}
      <form action={renew} className="row">
        <Alert text={errorText(texts, renewed.error)} />
        <label>
          {texts.secondFactorLabel}
          <input name="code" autoComplete="one-time-code" required />
        </label>
        <button type="submit" disabled={renewing}>
          {texts.renew}
        </button>
      </form>
      <form action={disable} className="row">
        <Alert text={errorText(texts, disabled.error)} />
        <label>
          {texts.passwordLabel}
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <label>
          {texts.secondFactorLabel}
          <input name="code" autoComplete="one-time-code" required />
        </label>
        <button type="submit" disabled={disabling}>
          {texts.disable}
        </button>
      </form>
    </>
  );
}
