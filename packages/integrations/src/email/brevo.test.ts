import { describe, expect, it, vi } from "vitest";
import { BrevoEmailSender, createEmailSender } from "../index.js";

describe("BrevoEmailSender", () => {
  it("posts transactional mail with api-key header and returns messageId", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ messageId: "<msg-123@brevo.example>" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );

    const sender = new BrevoEmailSender(
      { apiKey: "xkeysib-test", senderEmail: "noreply@flataro.com", senderName: "UnitWerk" },
      { fetchImpl },
    );

    const result = await sender.send({
      to: "user@example.com",
      subject: "Willkommen",
      text: "Hallo Welt",
      html: "<p>Hallo Welt</p>",
      replyTo: "support@flataro.com",
      attachments: [{ filename: "beleg.pdf", contentType: "application/pdf", content: new Uint8Array([1, 2, 3]) }],
    });

    expect(result).toEqual({ providerMessageId: "<msg-123@brevo.example>" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      "api-key": "xkeysib-test",
      "content-type": "application/json",
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toEqual({
      sender: { email: "noreply@flataro.com", name: "UnitWerk" },
      to: [{ email: "user@example.com" }],
      subject: "Willkommen",
      textContent: "Hallo Welt",
      htmlContent: "<p>Hallo Welt</p>",
      replyTo: { email: "support@flataro.com" },
      attachment: [{ name: "beleg.pdf", content: Buffer.from([1, 2, 3]).toString("base64") }],
    });
  });

  it("throws when Brevo returns a non-OK response", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("unauthorized", { status: 401 }));
    const sender = new BrevoEmailSender({ apiKey: "bad-key", senderEmail: "noreply@flataro.com" }, { fetchImpl });

    await expect(sender.send({ to: "user@example.com", subject: "Test", text: "Body" })).rejects.toThrow(/401/);
  });

  it("requires apiKey and senderEmail", () => {
    expect(() => new BrevoEmailSender({ apiKey: "", senderEmail: "noreply@flataro.com" })).toThrow(/BREVO_API_KEY/);
    expect(() => new BrevoEmailSender({ apiKey: "key", senderEmail: "  " })).toThrow(/EMAIL_FROM/);
    expect(() => createEmailSender("brevo")).toThrow(/Brevo settings/);
    const created = createEmailSender({
      kind: "brevo",
      brevo: { apiKey: "key", senderEmail: "noreply@flataro.com" },
    });
    expect(created?.kind).toBe("brevo");
  });
});
