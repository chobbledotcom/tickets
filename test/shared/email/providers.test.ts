import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  acceptsSender,
  EMAIL_PROVIDER_LABELS,
  EmailProviderSchema,
  isEmailProvider,
} from "#shared/email/providers.ts";

describe("email providers", () => {
  it("lists every supported provider with its display label", () => {
    expect(EMAIL_PROVIDER_LABELS).toEqual({
      "mailgun-eu": "Mailgun (EU)",
      "mailgun-us": "Mailgun (US)",
      postmark: "Postmark",
      resend: "Resend",
      sendgrid: "SendGrid",
    });
    expect(EmailProviderSchema.options).toEqual(
      Object.keys(EMAIL_PROVIDER_LABELS),
    );
    expect(isEmailProvider("resend")).toBe(true);
    expect(isEmailProvider("unknown")).toBe(false);
  });

  it("allows an invalid sender only when disconnecting or blank", () => {
    expect(acceptsSender(null, "not-an-email")).toBe(true);
    expect(acceptsSender("", "not-an-email")).toBe(true);
    expect(acceptsSender("resend", "")).toBe(true);
    expect(acceptsSender("resend", "   ")).toBe(true);
    expect(acceptsSender("resend", "tickets@example.com")).toBe(true);
    expect(acceptsSender("resend", "not-an-email")).toBe(false);
  });
});
