import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  EMAIL_PROVIDER_LABELS,
  VALID_EMAIL_PROVIDERS,
} from "#shared/email-providers.ts";

describe("email-providers", () => {
  it("lists every supported provider with its display label", () => {
    expect(EMAIL_PROVIDER_LABELS).toEqual({
      "mailgun-eu": "Mailgun (EU)",
      "mailgun-us": "Mailgun (US)",
      postmark: "Postmark",
      resend: "Resend",
      sendgrid: "SendGrid",
    });
    expect(VALID_EMAIL_PROVIDERS).toEqual(Object.keys(EMAIL_PROVIDER_LABELS));
  });
});
