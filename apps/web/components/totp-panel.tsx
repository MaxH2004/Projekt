"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { RecoveryCodesResult, TotpSetupResult } from "../app/actions/account";
import type { FormState } from "../lib/form";
import { Field } from "./field";
import { Form } from "./form";

export interface TotpPanelLabels {
  readonly totpTitle: string;
  readonly totpEnabled: string;
  readonly totpIntro: string;
  readonly totpStart: string;
  readonly totpStep1: string;
  readonly totpOpenApp: string;
  readonly totpStep2: string;
  readonly totpEnable: string;
  readonly recoveryCodes: string;
  readonly recoveryCodesHint: string;
  readonly recoveryCodesNoted: string;
  readonly newRecoveryCodes: string;
  readonly totpDisable: string;
  readonly totpDisableHint: string;
  readonly password: string;
  readonly totpCode: string;
  readonly secondFactor: string;
}

/** Manages two-factor setup and one-time recovery codes purely in memory without persisting secrets to cookies. */
export function TotpPanel({
  totpEnabled,
  labels,
  startAction,
  enableAction,
  regenerateAction,
  disableAction,
}: {
  totpEnabled: boolean;
  labels: TotpPanelLabels;
  startAction: (prev: TotpSetupResult, data: FormData) => Promise<TotpSetupResult>;
  enableAction: (prev: RecoveryCodesResult, data: FormData) => Promise<RecoveryCodesResult>;
  regenerateAction: (prev: RecoveryCodesResult, data: FormData) => Promise<RecoveryCodesResult>;
  disableAction: (prev: FormState, data: FormData) => Promise<FormState>;
}) {
  const router = useRouter();
  const [setup, setSetup] = useState<TotpSetupResult["setup"] | null>(null);
  const [codes, setCodes] = useState<readonly string[] | null>(null);

  const handleStart = async (prev: FormState, data: FormData): Promise<FormState> => {
    const res = await startAction(prev, data);
    if (res.setup) setSetup(res.setup);
    return { done: res.done, error: res.error };
  };

  const handleEnable = async (prev: FormState, data: FormData): Promise<FormState> => {
    const res = await enableAction(prev, data);
    if (res.codes) {
      setSetup(null);
      setCodes(res.codes);
      router.refresh();
    }
    return { done: res.done, error: res.error };
  };

  const handleRegenerate = async (prev: FormState, data: FormData): Promise<FormState> => {
    const res = await regenerateAction(prev, data);
    if (res.codes) setCodes(res.codes);
    return { done: res.done, error: res.error };
  };

  const handleDisable = async (prev: FormState, data: FormData): Promise<FormState> => {
    const res = await disableAction(prev, data);
    if (!res.error && res.done) {
      setCodes(null);
      setSetup(null);
      router.refresh();
    }
    return res;
  };

  return (
    <section className="card">
      <h2>{labels.totpTitle}</h2>
      {totpEnabled ? (
        <>
          <p className="ok">{labels.totpEnabled}</p>
          {codes ? (
            <div className="card callout">
              <h3>{labels.recoveryCodes}</h3>
              <p>{labels.recoveryCodesHint}</p>
              <ul className="codes">
                {codes.map((c) => (
                  <li key={c}>
                    <code className="secret">{c}</code>
                  </li>
                ))}
              </ul>
              <button type="button" className="primary" onClick={() => setCodes(null)}>
                {labels.recoveryCodesNoted}
              </button>
            </div>
          ) : null}
          <div className="columns">
            <details className="card">
              <summary>{labels.newRecoveryCodes}</summary>
              <Form action={handleRegenerate} submit={labels.newRecoveryCodes}>
                <Field label={labels.password}>
                  <input name="password" type="password" autoComplete="current-password" required />
                </Field>
                <Field label={labels.secondFactor}>
                  <input name="code" autoComplete="one-time-code" required maxLength={24} data-field="totpCode recoveryCode" />
                </Field>
              </Form>
            </details>
            <details className="card">
              <summary>{labels.totpDisable}</summary>
              <p className="muted">{labels.totpDisableHint}</p>
              <Form action={handleDisable} submit={labels.totpDisable}>
                <Field label={labels.password}>
                  <input name="password" type="password" autoComplete="current-password" required />
                </Field>
                <Field label={labels.secondFactor}>
                  <input name="code" autoComplete="one-time-code" required maxLength={24} data-field="totpCode recoveryCode" />
                </Field>
              </Form>
            </details>
          </div>
        </>
      ) : setup ? (
        <>
          <p>{labels.totpStep1}</p>
          {/* The QR code encodes the same otpauth URI as the key below; generated on the server, never by a third party. */}
          <div className="qr" dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
          <p>
            <code className="secret">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
          </p>
          <p>
            <a href={setup.uri}>{labels.totpOpenApp}</a>
          </p>
          <p>{labels.totpStep2}</p>
          <Form action={handleEnable} submit={labels.totpEnable} className="form inline">
            <Field label={labels.totpCode}>
              <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required />
            </Field>
          </Form>
        </>
      ) : (
        <>
          <p>{labels.totpIntro}</p>
          <Form action={handleStart} submit={labels.totpStart} className="form inline">
            <Field label={labels.password}>
              <input name="password" type="password" autoComplete="current-password" required />
            </Field>
          </Form>
        </>
      )}
    </section>
  );
}
