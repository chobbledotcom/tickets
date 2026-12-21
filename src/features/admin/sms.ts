import { defineAdminRoutes } from "#routes/admin/route-tables.ts";

/**
 * Admin SMS page, reached at `/admin/sms?listing=:id&attendee=:id`.
 *
 * The attendee's phone number is decrypted transiently under the owner's
 * session key, re-encrypted under the SMS Gate E2E key, and only that
 * ciphertext leaves us. Plaintext PII is never persisted. History lives in the
 * encrypted activity log, and `sms_messages` only maps gateway ids to attendees
 * for status webhooks.
 */

import { getAttendeeActivityLog, logActivity } from "#db/activity-log.ts";
import { setAttendeePhoneIndexIfEmpty } from "#db/attendee-phone-index.ts";
import { countRows } from "#db/client.ts";
import { hashPhone, recordContacts } from "#db/contact-preferences.ts";
import { recordSmsMessage } from "#db/sms-messages.ts";
import { t } from "#i18n";
import { pageGuardFor } from "#routes/auth.ts";
import {
  errorRedirect,
  htmlResponse,
  redirect,
  warningRedirect,
} from "#routes/response.ts";
import { formPolicyAt } from "#routes/route-gates.ts";
import { getSearchParam } from "#routes/url.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { createAuthedFormRoute } from "#shared/app-forms.ts";
import { getFlash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import { getSmsMessageForm, getSmsTargetForm } from "#shared/forms/sms.ts";
import { ErrorCode, tryOrLogError } from "#shared/logger.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  buildMessagePayload,
  getSmsGatewayConfig,
  type SmsGatewayFailure,
  sendEncryptedMessage,
} from "#shared/sms/gateway.ts";
import { computePhoneIndex } from "#shared/sms/phone-index.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { type SmsHistoryItem, smsPage } from "#templates/admin/sms.tsx";
import type { AdminSession } from "#types";
import {
  type AttendeeWithListing,
  withAttendee,
} from "./attendees-route-helpers.ts";

/** SMS-related activity-log entries all start with this. */
const SMS_LOG_PREFIX = "SMS";

const smsUrl = (listingId: number, attendeeId: number): string =>
  `/admin/sms?listing=${listingId}&attendee=${attendeeId}`;

/** Conversation history for an attendee, read from the activity log. */
const historyFor = async (attendeeId: number): Promise<SmsHistoryItem[]> =>
  (await getAttendeeActivityLog(attendeeId))
    .filter((e) => e.message.startsWith(SMS_LOG_PREFIX))
    .map((e) => ({ created: e.created, message: e.message }));

/** GET /admin/sms */
const handleSmsGet = (request: Request): Promise<Response> =>
  pageGuardFor(adminDestinationAt("/admin/sms"))(request, async (session) => {
    const listingId = parsePositiveInt(getSearchParam(request, "listing"));
    const attendeeId = parsePositiveInt(getSearchParam(request, "attendee"));
    const flash = getFlash();
    const queueCount = await countRows("sms_messages");
    const configured = getSmsGatewayConfig() !== null;

    if (listingId === null || attendeeId === null) {
      return htmlResponse(
        smsPage(session, { configured, flash, history: [], queueCount }),
      );
    }

    return withAttendee(
      listingId,
      attendeeId,
    )(async (data) =>
      htmlResponse(
        smsPage(session, {
          configured,
          flash,
          history: await historyFor(attendeeId),
          queueCount,
          target: data,
        }),
      ),
    );
  });

const gatewayErrors = {
  "queue-limit": {
    message: () => t("sms.error.queue_limit"),
    refusalStatus: 503,
  },
  refused: { message: () => t("sms.error.refused"), refusalStatus: 502 },
  timeout: { message: () => t("sms.error.timeout") },
  unknown: { message: () => t("sms.error.unknown") },
} satisfies Record<
  SmsGatewayFailure,
  { message: () => string; refusalStatus?: number }
>;

const recordSmsActivity = (
  listingId: number,
  attendeeId: number,
  detail: string,
) =>
  tryOrLogError(
    ErrorCode.DB_QUERY,
    () => "SMS activity log write failed",
    () => logActivity(detail, listingId, attendeeId),
  );

/** Each record can still help the operator if another write fails. */
const recordAcceptance = async (
  { attendee, listing }: AttendeeWithListing,
  message: string,
  providerId: string,
): Promise<boolean> => {
  const mapping = await tryOrLogError(
    ErrorCode.DB_QUERY,
    () => "SMS gateway ID write failed",
    () =>
      recordSmsMessage({
        attendeeId: attendee.id,
        listingId: listing.id,
        providerId,
      }),
  );
  const activity = await recordSmsActivity(
    listing.id,
    attendee.id,
    `${SMS_LOG_PREFIX} queued for ${attendee.name}: ${message}`,
  );
  const contact = await tryOrLogError(
    ErrorCode.DB_QUERY,
    () => "SMS contact history write failed",
    async () =>
      recordContacts(
        [await hashPhone(attendee.phone)],
        message,
        await requireRequestPrivateKey(),
      ),
  );
  return mapping !== null && activity !== null && contact !== null;
};

const gatewayFailureResponse = async (
  session: AdminSession,
  target: AttendeeWithListing,
  reason: SmsGatewayFailure,
  form: FormParams,
): Promise<Response> => {
  const failure = gatewayErrors[reason];
  const error = failure.message();
  await recordSmsActivity(
    target.listing.id,
    target.attendee.id,
    `${SMS_LOG_PREFIX}: ${error}`,
  );
  // A refresh must not repeat a POST that the gateway can still deliver.
  if (!("refusalStatus" in failure))
    return warningRedirect("/admin/sms", error);
  return htmlResponse(
    smsPage(session, {
      draft: { message: form.getRaw("message") },
      error,
      target,
    }),
    failure.refusalStatus,
  );
};

/** POST /admin/sms — send the composed text to the targeted attendee. */
const sendSms = (
  session: AdminSession,
  listingId: number,
  attendeeId: number,
  form: FormParams,
): Promise<Response> => {
  const backUrl = smsUrl(listingId, attendeeId);

  return withAttendee(
    listingId,
    attendeeId,
  )(async (data) => {
    const config = getSmsGatewayConfig();
    if (!config) {
      return errorRedirect(
        backUrl,
        t("sms.error.gateway_not_configured"),
        undefined,
        503,
      );
    }

    const phone = data.attendee.phone.trim();
    if (!phone) {
      return errorRedirect(
        backUrl,
        t("sms.error.no_phone_number"),
        undefined,
        409,
      );
    }

    const parsed = getSmsMessageForm().validate(form);
    if (!parsed.valid) return errorRedirect(backUrl, parsed.error);
    const { message } = parsed.values;

    // Record a blind-index of the number so inbound replies can be matched
    // back to this attendee (lazy, set once).
    await setAttendeePhoneIndexIfEmpty(
      attendeeId,
      await computePhoneIndex(phone),
    );

    const payload = await buildMessagePayload(
      phone,
      message,
      config.passphrase,
    );

    const sent = await sendEncryptedMessage(config, payload);
    if (!sent.ok) {
      return gatewayFailureResponse(session, data, sent.error, form);
    }

    const recorded = await recordAcceptance(data, message, sent.value.id);
    return recorded
      ? redirect(backUrl, t("sms.success.queued"), true)
      : warningRedirect("/admin/sms", t("sms.error.record_failed"));
  });
};

/** POST /admin/sms */
const handleSmsPost = createAuthedFormRoute({
  auth: formPolicyAt("/admin/sms"),
  errorRedirect: "/admin/sms",
  form: getSmsTargetForm,
  onValid: ({ form, session, values: { attendee, listing } }) =>
    sendSms(session, listing, attendee, form),
});

export const adminHandlers = defineAdminRoutes({
  "GET /admin/sms": handleSmsGet,
  "POST /admin/sms": handleSmsPost,
});
