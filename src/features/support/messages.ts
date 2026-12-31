/**
 * Admin "Support" feature.
 *
 * When ADMIN_EMAIL_ADDRESS is configured (the same env var used for superuser
 * recovery), the admin area gains a Support page. It shows the host's
 * SUPPORT_PAGE_TEXT markdown and a message form delivered to the host. The site
 * operator is the only sender, so there is no submitter email to collect. The
 * app sends messages from the host's address with the business email as
 * Reply-To and displayed "From:". A configurable post-submit window nags about
 * repeats to discourage duplicates.
 */

import { settings } from "#db/settings.ts";
import { isSupportEnabled } from "#shared/admin/email.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { formatTimeAgo } from "#shared/dates/index.ts";
import { getEnv } from "#shared/env.ts";
import {
  deliverMessage,
  type MessageResult,
  resolveMessageEmailConfig,
} from "#shared/inbound-message.ts";
import { SUPPORT_FORM_NAG_DAYS } from "#shared/limits.ts";
import { nowMs } from "#shared/now.ts";
import { getAdminEmailAddress } from "#shared/superuser.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { parseEmail } from "#shared/validation/email.ts";

/**
 * The Support page's markdown, or null when unset or blank. Two channels write
 * it. SUPPORT_PAGE_MARKDOWN holds the site's own text written via the provider
 * API with real line breaks, read back as stored. SUPPORT_PAGE_TEXT is the
 * hand-set dashboard fallback where `\n` marks breaks, so reading converts each
 * `\n` into a newline.
 */
export const getSupportPageText = (): string | null => {
  const raw = getEnv("SUPPORT_PAGE_MARKDOWN");
  // A set-but-blank markdown key is a deliberate clear: show the
  // placeholder, never fall through to an older hand-set value.
  if (raw !== undefined) return raw.trim() ? raw : null;
  const legacy = getEnv("SUPPORT_PAGE_TEXT");
  if (!legacy?.trim()) return null;
  return legacy.replace(/\\n/g, "\n");
};

/**
 * Whether the support form can be shown and accept submissions: the feature is
 * enabled and a business email is set. The business email receives host
 * replies. Like the contact form, the from address falls back to it when no
 * dedicated sending address is configured.
 */
export const isSupportFormActive = (): boolean =>
  isSupportEnabled() && settings.businessEmail !== "";

/** Subject line for support messages — identifies the originating site. */
/* jscpd:ignore-start -- one-line template string coincidence */
export const supportSubject = (domain: string): string =>
  `Support message from Chobble Tickets site ${domain}`;
/* jscpd:ignore-end */

/**
 * Deliver a support message to ADMIN_EMAIL_ADDRESS. The site operator is the
 * sender, so the site's business email serves as Reply-To and displayed
 * "From:". The envelope sender stays the host's configured address. Returns
 * Returns "failed" when the feature is not configured or the provider refuses
 * the message, and "unknown" when acceptance cannot be ruled out.
 */
export const sendSupportMessage = async (
  message: string,
): Promise<MessageResult> => {
  const to = getAdminEmailAddress();
  const businessEmail = parseEmail(settings.businessEmail);
  if (!to || !businessEmail) return "failed";
  const config = await resolveMessageEmailConfig();
  if (!config) return "failed";
  const domain = getEffectiveDomain();
  return deliverMessage(config, {
    body: { fromLabel: businessEmail, message },
    intro: `You have received a support message from the Chobble Tickets site ${domain}.`,
    replyTo: businessEmail,
    subject: supportSubject(domain),
    to,
  });
};

/** Record that the support form was just submitted (stores an ISO timestamp). */
export const recordSupportSubmission = (): Promise<void> =>
  settings.update.supportFormLastSubmitted();

/**
 * Pure: the "time ago" label to nag with when `last` is a timestamp within
 * `days` of `now`, otherwise null. Never nags for a missing, future, or
 * expired (older than the window) submission.
 */
export const supportNagFor = (
  last: string | null,
  nowMsValue: number,
  days: number,
): string | null => {
  if (!last) return null;
  const ago = formatTimeAgo(last, nowMsValue);
  if (!ago) return null;
  const windowMs = days * DAY_MS;
  return nowMsValue - Date.parse(last) <= windowMs ? ago : null;
};

export const supportNagLabel = (): string | null =>
  supportNagFor(
    settings.supportFormLastSubmitted || null,
    nowMs(),
    SUPPORT_FORM_NAG_DAYS,
  );
