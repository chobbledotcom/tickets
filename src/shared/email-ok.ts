/**
 * Send one email and report whether the provider accepted it.
 *
 * `email.ts` is imported on demand. Callers on the every-request path (the
 * message forms, the superuser settings nag) do not drag the email rendering
 * stack into the eager cold-start graph.
 */

import type {
  EmailConfig,
  EmailDeliveryResult,
  EmailMessage,
} from "#shared/email.ts";

/** Send an email via the configured provider and return the delivery result. */
export const sendEmailReport = async (
  config: EmailConfig,
  message: EmailMessage,
): Promise<EmailDeliveryResult> => {
  const { sendEmail } = await import("#shared/email.ts");
  return sendEmail(config, message);
};

/** Send an email via the configured provider, returning true on a 2xx status. */
export const sendEmailOk = async (
  config: EmailConfig,
  message: EmailMessage,
): Promise<boolean> => (await sendEmailReport(config, message)).delivered;
