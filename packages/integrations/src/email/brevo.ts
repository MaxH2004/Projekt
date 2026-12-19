import type { EmailSender, OutgoingEmail } from "./port.js";

const BREVO_SEND_URL = "https://api.brevo.com/v3/smtp/email";

export interface BrevoEmailConfig {
  readonly apiKey: string;
  readonly senderEmail: string;
  readonly senderName?: string;
}

export interface BrevoEmailOptions {
  readonly fetchImpl?: typeof fetch;
  readonly endpoint?: string;
  readonly timeoutMs?: number;
}

interface BrevoPayload {
  sender: { email: string; name?: string };
  to: [{ email: string }];
  subject: string;
  textContent: string;
  htmlContent?: string;
  replyTo?: { email: string };
  attachment?: { name: string; content: string }[];
}

/**
 * Outgoing transactional e-mail sender using Brevo's v3 REST API.
 * Uses native `fetch` with zero extra runtime dependencies.
 */
export class BrevoEmailSender implements EmailSender {
  readonly kind = "brevo";
  private readonly fetchImpl: typeof fetch;
  private readonly endpoint: string;
  private readonly timeoutMs: number;

  constructor(
    private readonly config: BrevoEmailConfig,
    options: BrevoEmailOptions = {},
  ) {
    if (!config.apiKey.trim()) throw new Error("BREVO_API_KEY is not set");
    if (!config.senderEmail.trim()) throw new Error("EMAIL_FROM is not set");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.endpoint = options.endpoint ?? BREVO_SEND_URL;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async send(message: OutgoingEmail): Promise<{ providerMessageId: string }> {
    const payload: BrevoPayload = {
      sender: {
        email: this.config.senderEmail,
        ...(this.config.senderName ? { name: this.config.senderName } : {}),
      },
      to: [{ email: message.to }],
      subject: message.subject,
      textContent: message.text,
      ...(message.html ? { htmlContent: message.html } : {}),
      ...(message.replyTo ? { replyTo: { email: message.replyTo } } : {}),
      ...(message.attachments && message.attachments.length > 0
        ? {
            attachment: message.attachments.map((att) => ({
              name: att.filename,
              content: Buffer.from(att.content).toString("base64"),
            })),
          }
        : {}),
    };

    const response = await this.fetchImpl(this.endpoint, {
      method: "POST",
      headers: {
        "api-key": this.config.apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new Error(`Brevo API error (${response.status}): ${detail}`);
    }

    const body = (await response.json()) as { messageId?: string };
    if (!body.messageId) {
      throw new Error("Brevo API response did not include messageId");
    }
    return { providerMessageId: body.messageId };
  }
}
