/** Result returned by a server action to a form or action button. */
export interface FormState {
  readonly error?: { readonly message: string; readonly fields: readonly string[] };
  /** Increases with every success, so the form knows to clear itself. */
  readonly done?: number;
  /** Optional success message overriding the form's static `success` prop. */
  readonly message?: string;
}

export type FormAction = (previous: FormState, data: FormData) => Promise<FormState>;
