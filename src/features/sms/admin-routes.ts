import { defineAdminRoutes } from "#features/admin/route-tables.ts";

/**
 * Admin SMS page, reached at `/admin/sms?listing=:id&attendee=:id`.
 *
 * The attendee's phone number is decrypted transiently under the owner's
 * session key, re-encrypted under the SMS Gate E2E key, and only that
 * ciphertext leaves us. Plaintext PII is never persisted. History lives in the
 * encrypted activity log, and `sms_messages` only maps gateway ids to attendees
 * for status webhooks.
 */

import * as v from "valibot";
import { attendeeActivityPart, logActivity } from "#db/activity-log.ts";
import { decryptAttendeeFields } from "#db/attendees/pii.ts";
import { countRows } from "#db/client.ts";
import { hashPhone, recordContacts } from "#db/contact-preferences.ts";
import { projectPageRows, readPage } from "#db/fill-together.ts";
import { listingWithAttendeeRawPart } from "#db/listings/attendees.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { withAttendee } from "#features/attendees/route-helpers.ts";
import { type AuthSession, withAuth } from "#features/auth.ts";
import {
  htmlResponse,
  notFoundResponse,
  redirect,
} from "#features/response.ts";
import { formPolicyAt, pageGuardRun } from "#features/route-gates.ts";
import { t } from "#i18n";
import { getFlash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
import { bestEffort } from "#shared/logger.ts";
import { firstOf } from "#shared/required-value.ts";
import { tryResultAsync } from "#shared/result.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { parseParams, singleParam } from "#shared/validation/params.ts";
import { setAttendeePhoneIndexIfEmpty } from "./attendee-phone-index.ts";
import { recordSmsMessage } from "./db.ts";
import {
  buildMessagePayload,
  getSmsGatewayConfig,
  sendEncryptedMessage,
} from "./gateway.ts";
import { SMS_MESSAGE_MAX_LENGTH } from "./message-limit.ts";
import { computePhoneIndex } from "./phone-index.ts";
import { type SmsHistoryItem, smsPage } from "./templates.tsx";

/** SMS-related activity-log entries all start with this. */
const SMS_LOG_PREFIX = "SMS";

const SmsTargetSchema = v.object({
  attendee: singleParam(PositiveIntSchema),
  listing: singleParam(PositiveIntSchema),
});

type SmsTarget = v.InferOutput<typeof SmsTargetSchema>;

// A draft can exceed the send limit, but it must name one recipient.
const SmsDraftSchema = v.object({
  ...SmsTargetSchema.entries,
  message: singleParam(v.string()),
});

const smsDraft = (target: SmsTarget): string => {
  const form = getSavedFormData();
  if (!form) return "";
  const draft = parseParams(form, SmsDraftSchema);
  return draft.ok &&
    draft.value.attendee === target.attendee &&
    draft.value.listing === target.listing
    ? draft.value.message
    : "";
};

const smsMessageSchema = () =>
  v.object({
    message: singleParam(
      v.pipe(
        v.string(),
        v.nonEmpty(t("sms.error.message_empty")),
        v.maxLength(
          SMS_MESSAGE_MAX_LENGTH,
          t("sms.error.message_too_long", { max: SMS_MESSAGE_MAX_LENGTH }),
        ),
      ),
    ),
  });

const smsUrl = ({ attendee, listing }: SmsTarget): string =>
  `/admin/sms?listing=${listing}&attendee=${attendee}`;

const withSmsTarget = ({ attendee, listing }: SmsTarget) =>
  withAttendee(listing, attendee);

/** Conversation history for an attendee, extracted from activity-log rows. */
const smsHistoryOf = (
  entries: readonly { created: string; message: string }[],
): SmsHistoryItem[] =>
  entries
    .filter((e) => e.message.startsWith(SMS_LOG_PREFIX))
    .map((e) => ({ created: e.created, message: e.message }));

const smsQueueCountPart = () =>
  projectPageRows(
    typedSql<RowsStatement<{ n: number }>>(
      sql`SELECT COUNT(*) AS n FROM sms_messages`,
    ),
    (rows) => Number(firstOf(rows, "SMS queue count returned no row")[0].n),
  );

/** GET /admin/sms */
const handleSmsGet = (request: Request): Promise<Response> =>
  pageGuardRun("/admin/sms", request, async (session) => {
    const target = parseParams(request, SmsTargetSchema);
    const flash = getFlash();
    const configured = getSmsGatewayConfig() !== null;

    if (!target.ok) {
      const queueCount = await countRows("sms_messages");
      return htmlResponse(
        smsPage(session, { configured, flash, history: [], queueCount }),
      );
    }

    const { activity, queueCount, raw } = await readPage({
      activity: attendeeActivityPart(target.value.attendee),
      queueCount: smsQueueCountPart(),
      raw: listingWithAttendeeRawPart(
        target.value.listing,
        target.value.attendee,
      ),
    });
    const firstRow = raw?.attendeeRows[0];
    if (raw === null || firstRow === undefined) return notFoundResponse();
    const attendee = await decryptAttendeeFields(
      firstRow,
      await requireRequestPrivateKey(),
    );
    return htmlResponse(
      smsPage(session, {
        configured,
        draft: smsDraft(target.value),
        flash,
        history: smsHistoryOf(activity),
        queueCount,
        target: { attendee, listing: raw.listing },
      }),
    );
  });

/** Send the composed text to the targeted attendee. */
const sendSms = (
  _session: AuthSession,
  form: FormParams,
): Promise<Response> => {
  const target = parseParams(form, SmsTargetSchema);
  if (!target.ok) {
    return Promise.resolve(
      redirect("/admin/sms", t("sms.error.invalid_target"), false),
    );
  }
  const { attendee: attendeeId, listing: listingId } = target.value;
  const backUrl = smsUrl(target.value);

  return withSmsTarget(target.value)(async (data) => {
    const config = getSmsGatewayConfig();
    if (!config) {
      return redirect(backUrl, t("sms.error.gateway_not_configured"), false);
    }

    const messageResult = parseParams(form, smsMessageSchema());
    if (!messageResult.ok) {
      return redirect(backUrl, messageResult.error, false);
    }
    const { message } = messageResult.value;

    const phone = data.attendee.phone.trim();
    if (!phone) {
      return redirect(backUrl, t("sms.error.no_phone_number"), false);
    }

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

    const sent = await tryResultAsync(() =>
      sendEncryptedMessage(config, payload),
    );
    if (!sent.ok) {
      await logActivity(
        `${SMS_LOG_PREFIX} to ${data.attendee.name} could not be queued: ${String(
          sent.error,
        )}`,
        listingId,
        attendeeId,
      );
      return redirect(backUrl, t("sms.error.queue_failed"), false);
    }
    await recordSmsMessage({
      attendeeId,
      listingId,
      providerId: sent.value.providerId,
    });
    // Count the text against this phone contact so the contact record
    // reflects SMS outreach, not just bulk email. Best-effort:
    // the message is already sent, so a contact-history write failure must
    // not report the send as failed. A failure prompt sends the operator to
    // retry, and the retry delivers a duplicate text.
    await bestEffort("SMS contact-history update", async () =>
      recordContacts(
        [await hashPhone(phone)],
        message,
        await requireRequestPrivateKey(),
      ),
    );
    await logActivity(
      `${SMS_LOG_PREFIX} queued for ${data.attendee.name}: ${message}`,
      listingId,
      attendeeId,
    );
    return redirect(backUrl, t("sms.success.queued"), true);
  });
};

/** POST /admin/sms */
const handleSmsPost = (request: Request): Promise<Response> =>
  withAuth(request, formPolicyAt("/admin/sms"), sendSms);

export const adminHandlers = defineAdminRoutes({
  "GET /admin/sms": handleSmsGet,
  "POST /admin/sms": handleSmsPost,
});
