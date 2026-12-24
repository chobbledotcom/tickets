/**
 * Shared building blocks for the "send us a message" email forms. The delivery
 * policy — recipient, Reply-To, anti-spoofing — differs per form and lives in
 * each form's own module.
 *
 * An address arrives already validated as `ValidEmail`, from a trusted source
 * or the form's own validation, so the send path never re-validates one.
 */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import type { EmailConfig } from "#shared/email.ts";
import { sendEmailReport } from "#shared/email-ok.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import type { ValidEmail } from "#shared/validation/email.ts";

export type MessageResult = "sent" | "failed" | "unknown";

export const messageFailureText = (
  result: Exclude<MessageResult, "sent">,
): string =>
  result === "unknown"
    ? t("public.message_unknown")
    : t("public.message_failed");

export const validateMessageText = (message: string): string | null => {
  if (!message) return "Please enter a message.";
  if (message.length > MAX_TEXTAREA_LENGTH) {
    return `Message must be ${MAX_TEXTAREA_LENGTH} characters or fewer.`;
  }
  return null;
};

/** Body content for a notification email: sender label shown to the reader,
 * the message itself, and an optional bold warning prepended to both bodies. */
export type MessageBody = {
  /** Address shown in the "From:" line of the body (not the envelope sender). */
  fromLabel: string;
  message: string;
  warning?: string | null;
};

/** HTML body: optional bold warning, the intro line, then from + message. */
export const buildMessageHtml = (body: MessageBody, intro: string): string => {
  const warningHtml = body.warning
    ? `<p><strong>${escapeHtml(body.warning)}</strong></p>`
    : "";
  return (
    warningHtml +
    `<p>${escapeHtml(intro)}</p>` +
    `<p><strong>From:</strong> ${escapeHtml(body.fromLabel)}</p>` +
    `<p><strong>Message:</strong></p><p>${escapeHtml(body.message).replace(/\n/g, "<br>")}</p>`
  );
};

/** Plain-text body mirroring {@link buildMessageHtml}. */
export const buildMessageText = (body: MessageBody, intro: string): string => {
  const warningText = body.warning ? `${body.warning}\n\n` : "";
  return `${warningText}${intro}\n\nFrom: ${body.fromLabel}\n\nMessage:\n${body.message}`;
};

/** Resolve the email provider config (DB settings, then host env), logging when
 * neither is configured. Returned config carries the envelope `fromAddress`. */
export const resolveMessageEmailConfig =
  async (): Promise<EmailConfig | null> => {
    const { getActiveEmailConfig } = await import("#shared/email.ts");
    const config = getActiveEmailConfig();
    if (!config) {
      logError({
        code: ErrorCode.EMAIL_SEND,
        detail: "message form: no email provider configured",
      });
    }
    return config;
  };

/**
 * Send a built notification via the resolved provider. The envelope sender is
 * the provider's from address. Caller-supplied `to` and `replyTo` are already
 * valid addresses. Returns "sent" on 2xx, "failed" on definite 4xx (not 408),
 * and "unknown" when acceptance cannot be ruled out.
 */
export const deliverMessage = async (
  config: EmailConfig,
  opts: {
    to: ValidEmail;
    replyTo?: ValidEmail;
    subject: string;
    intro: string;
    body: MessageBody;
  },
): Promise<MessageResult> => {
  const { delivered, status } = await sendEmailReport(config, {
    html: buildMessageHtml(opts.body, opts.intro),
    replyTo: opts.replyTo,
    subject: opts.subject,
    text: buildMessageText(opts.body, opts.intro),
    to: opts.to,
  });
  if (delivered) return "sent";
  // A timeout or server error can follow acceptance.
  return status !== undefined && status >= 400 && status < 500 && status !== 408
    ? "failed"
    : "unknown";
};
