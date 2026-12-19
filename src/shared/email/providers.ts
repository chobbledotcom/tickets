// effects: pure
/** Supported email providers and their display labels. */

import * as v from "valibot";
import { guardFor } from "#shared/validation/guard.ts";

export const EMAIL_PROVIDER_LABELS = {
  "mailgun-eu": "Mailgun (EU)",
  "mailgun-us": "Mailgun (US)",
  postmark: "Postmark",
  resend: "Resend",
  sendgrid: "SendGrid",
} as const;

export type EmailProvider = keyof typeof EMAIL_PROVIDER_LABELS;

export const VALID_EMAIL_PROVIDERS = Object.keys(EMAIL_PROVIDER_LABELS) as [
  EmailProvider,
  ...EmailProvider[],
];

export const EmailProviderSchema = v.picklist(VALID_EMAIL_PROVIDERS);

export const isEmailProvider = guardFor(EmailProviderSchema);
