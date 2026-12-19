import { IntegrationNotConnectedError } from "../not-connected.js";
import { BrevoEmailSender, type BrevoEmailConfig } from "./brevo.js";
import type { EmailSender, IncomingEmail, IncomingEmailParser, OutgoingEmail } from "./port.js";

/** Placeholder for the e-mail provider still to be chosen. Sends nothing. */
export class ExternalEmailSender implements EmailSender {
  readonly kind = "external";

  send(): Promise<{ providerMessageId: string }> {
    return Promise.reject(new IntegrationNotConnectedError("email", this.kind));
  }
}

/** Placeholder for inbound mail of the provider still to be chosen. Accepts nothing. */
export class ExternalIncomingEmailParser implements IncomingEmailParser {
  readonly kind = "external";

  parseWebhook(): Promise<IncomingEmail> {
    return Promise.reject(new IntegrationNotConnectedError("email", this.kind));
  }
}

/** Keeps sent mails in memory, for tests and local development. */
export class FakeEmailSender implements EmailSender {
  readonly kind = "fake";
  readonly sent: OutgoingEmail[] = [];

  async send(message: OutgoingEmail): Promise<{ providerMessageId: string }> {
    this.sent.push(message);
    return { providerMessageId: `fake-${this.sent.length}` };
  }
}

export type EmailProviderKind = "none" | "fake" | "external" | "brevo";

export interface EmailSettings {
  readonly kind: string;
  readonly brevo?: BrevoEmailConfig;
}

/** Picks the sender by configuration (EMAIL_PROVIDER). `none` = the product sends no mail. */
export function createEmailSender(kindOrSettings: string | EmailSettings): EmailSender | null {
  const settings: EmailSettings = typeof kindOrSettings === "string" ? { kind: kindOrSettings } : kindOrSettings;
  switch (settings.kind) {
    case "none":
      return null;
    case "fake":
      return new FakeEmailSender();
    case "external":
      return new ExternalEmailSender();
    case "brevo":
      if (!settings.brevo) throw new Error("Brevo settings (BREVO_API_KEY, EMAIL_FROM) are required when EMAIL_PROVIDER=brevo");
      return new BrevoEmailSender(settings.brevo);
    default:
      throw new RangeError(`Unknown EMAIL_PROVIDER: ${settings.kind}`);
  }
}
