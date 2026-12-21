/**
 * POST /api/admin/attendees — create a booking through the admin JSON API.
 *
 * The create mirrors the manual-add form. It can overbook. A line can carry
 * an agreed per-unit `price`. The body can record `payments`, named
 * `adjustments`, and the buyer's `answers`. The ledger posts every leg at
 * creation. It never emails the buyer. The attendee rows, lines, ledger legs,
 * answers, and external link commit together. A caller `ticketToken` or an
 * external id makes a retried create a no-op.
 */

import type { AttendeeCreationWork } from "#db/attendees/create-batch.ts";
import { decryptAttendeeFields } from "#db/attendees/pii.ts";
import { getAttendeeRawByToken } from "#db/attendees/queries.ts";
import { linkNewAttendee } from "#db/external-sources/new-record-link.ts";
import { settingsRead } from "#db/settings/read.ts";
import { byId } from "#fp";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { ADMIN_API, withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import {
  type CreateAdjustment,
  taxableChargeAmounts,
} from "#shared/checkout-complete.ts";
import { listPriceOrder, type PricedOrder } from "#shared/checkout-pricing.ts";
import { ATTENDEE_FEATURE_KEYS } from "#shared/records/attendee-answer-keys.ts";
import { withoutHiddenKeys } from "#shared/records/write-access.ts";
import { answerParsed } from "#shared/rest/crud-parsers.ts";
import { featureOffResponse } from "#shared/rest/resource-feature.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { Attendee } from "#types";
import {
  type ApiExternalLink,
  holderOfExternalLink,
} from "./api-attendees-external.ts";
import {
  type ApiLine,
  type ParsedApiCreate,
  parseCreateBody,
} from "./api-attendees-parse.ts";
import { logLinkActivity } from "./api-external-sources.ts";
import { saveAttendeeCreate } from "./attendee-create-save.ts";

/** One attendee booking row as the admin API answers with it: the decrypted
 * roster row minus the sealed PII blob and its blind index. Storage details go
 * the same way slug_index goes from listing responses. */
export type AdminApiAttendee = Omit<
  Attendee,
  "parent_listing_id" | "pii_blob" | "ticket_token_index"
>;

/** One attendee as the API answers with it. The answer leaves out the
 *  sealed fields, and each key whose feature is off. */
export const toApiAttendee = ({
  parent_listing_id: ___,
  pii_blob: _,
  ticket_token_index: __,
  ...attendee
}: Attendee): Record<string, unknown> =>
  withoutHiddenKeys(ATTENDEE_FEATURE_KEYS, attendee);

/** The gross ledger order for an API-created booking. Every line is at the
 *  listing's list price unless the caller agreed a per-unit price for it. It
 *  carries no extras. The taxable adjustments join the tax basis. The other
 *  receipts (payments, adjustments) ride the poster. */
const toLedgerOrder = (
  lines: ApiLine[],
  adjustments: CreateAdjustment[],
): PricedOrder =>
  listPriceOrder(
    lines.map((line) => ({
      listing: line.listing,
      quantity: line.quantity,
      ...(line.price === undefined ? {} : { unitPrice: line.price }),
    })),
    settingsRead.tax,
    taxableChargeAmounts(adjustments),
  );

/** The answer for an attendee that already exists, as the API reads it now. */
const existingAttendeeResponse = async (
  existing: Attendee,
): Promise<Response> =>
  jsonResponse({
    attendee: toApiAttendee(
      await decryptAttendeeFields(existing, await requireRequestPrivateKey()),
    ),
  });

/** The answer for a retried create, or null when the create is new. A caller
 *  token and an external id each name the attendee. An external id that
 *  another kind of record holds is a refusal. The unique ticket_token_index
 *  and the guarded link insert are the backstop for a race. Two concurrent
 *  creates can both see the retry keys as fresh. */
const retriedAttendeeResponse = async ({
  externalLink,
  ticketToken,
}: ParsedApiCreate): Promise<Response | null> => {
  if (ticketToken !== undefined) {
    const byToken = await getAttendeeRawByToken(ticketToken);
    if (byToken !== null) return existingAttendeeResponse(byToken);
  }
  if (externalLink === undefined) return null;
  const holder = await holderOfExternalLink(externalLink);
  if (holder.kind === "attendee") {
    return existingAttendeeResponse(holder.attendee);
  }
  return holder.kind === "refused"
    ? apiErrorResponse(holder.refusal.message, holder.refusal.status)
    : null;
};

/** The link write for one created attendee. It rides the create transaction,
 *  so a failing link rolls the booking back. */
const linkCreationWork =
  (externalLink: ApiExternalLink): AttendeeCreationWork =>
  (tx, attendeeId) =>
    linkNewAttendee(
      tx,
      externalLink.source.id,
      externalLink.externalId,
      attendeeId,
    );

/** Run the atomic create for a validated body and answer with the attendee.
 *  A concurrent create under the same caller token or external id can win
 *  between the fresh-key check and the insert. The unique token index or the
 *  guarded link insert then refuses the loser, whose idempotent answer is the
 *  booking the winner stored. Any other failure is re-raised. */
const createFromParsed = async (parsed: ParsedApiCreate): Promise<Response> => {
  const {
    adjustments,
    answers,
    bookings,
    created,
    externalLink,
    lines,
    notifications,
    payments,
    statusId,
    ticketToken,
  } = parsed;
  const outcome = await saveAttendeeCreate(
    {
      activity: `Customer '${parsed.name}' added via API`,
      answers,
      bookings,
      contact: parsed,
      extraWork:
        externalLink === undefined ? [] : [linkCreationWork(externalLink)],
      listingsById: byId(lines.map((line) => line.listing)),
      notifications,
      options: {
        orderParentsAnnotated: true,
        ...(created === undefined ? {} : { created }),
        ...(ticketToken === undefined ? {} : { ticketToken }),
      },
      order: toLedgerOrder(lines, adjustments),
      receipts: { adjustments, payments },
      statusId,
    },
    () => retriedAttendeeResponse(parsed),
  );
  if (!outcome.ok) {
    return outcome.reason === "recovered"
      ? outcome.recovered
      : apiErrorResponse("The order could not be created", 409);
  }
  if (externalLink !== undefined) {
    await logLinkActivity(
      "added to",
      externalLink.externalId,
      externalLink.source,
    );
  }
  return jsonResponse({ attendee: toApiAttendee(outcome.attendee) }, 201);
};

/** Handle POST /api/admin/attendees. Staff-only, matching the dashboard's
 *  attendee create surface (areas-a-l.ts "attendees"). */
export const handleCreateAttendee: RouteHandlerFn = (request) =>
  withAuth(request, ADMIN_API, async (_session, body) =>
    answerParsed(parseCreateBody(body), async (parsedValue) => {
      if (
        parsedValue.externalLink !== undefined &&
        !settingsRead.features.externalSources
      ) {
        return featureOffResponse("externalSources");
      }
      // A caller token or external id makes a retry a no-op. The booking
      // exists under it, so nothing is written. The existing attendee is
      // returned.
      const retried = await retriedAttendeeResponse(parsedValue);
      return retried !== null ? retried : createFromParsed(parsedValue);
    }),
  );
