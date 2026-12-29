// effects: pure
import * as v from "valibot";
import { isValidEmail } from "#shared/validation/email.ts";
import { guardFor } from "#shared/validation/guard.ts";

export const EMAIL_PROVIDER_LABELS = {
  "mailgun-eu": "Mailgun (EU)",
  "mailgun-us": "Mailgun (US)",
  postmark: "Postmark",
  resend: "Resend",
  sendgrid: "SendGrid",
} as const;

export type EmailProvider = keyof typeof EMAIL_PROVIDER_LABELS;

export const EmailProviderSchema = v.picklist(
  Object.keys(EMAIL_PROVIDER_LABELS) as [EmailProvider, ...EmailProvider[]],
);

export const isEmailProvider = guardFor(EmailProviderSchema);

/** A disconnect discards the sender. A blank sender uses the business email. */
export const acceptsSender = (
  provider: string | null,
  address: string,
): boolean => !provider || !address.trim() || isValidEmail(address);
