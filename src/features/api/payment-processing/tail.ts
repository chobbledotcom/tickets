/**
 * A paid booking's create batch carries statements on top of the booking:
 * - the buyer's answers
 * - the booking's activity lines
 * - the pending-notification flags
 *
 * They ride the same atomic batch as the attendee insert (see `BatchTail`). A
 * failure in any of them rolls the whole booking back. The payment provider's
 * redelivery then starts the booking again from the beginning. The external
 * sends run only after that batch commits.
 */

import {
  type BookedActivity,
  bookingActivityStatements,
  sealBookedActivities,
} from "#db/activity-log.ts";
import type { BatchTail } from "#db/attendees/create-batch.ts";
import {
  PENDING_NOTIFICATION,
  type PendingNotificationFlag,
} from "#db/attendees/notification-flags.ts";
import { bookedAnswersTail } from "#db/questions/attendee-answers/at-booking.ts";
import {
  groupListingAnswerSets,
  prepareAttendeeAnswerSave,
} from "#db/questions/attendee-answers/save.ts";
import { literal } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { requiredMapValue } from "#fp";
import type { BookingIntent } from "#shared/booking-intent.ts";
import { formatCurrency } from "#shared/currency.ts";
import type { FreeTextAnswers } from "#shared/email/answers.ts";
import { parseListingFields } from "#shared/listing-fields.ts";
import type { ModifierSpec } from "#shared/payments.ts";
import { registeredActivityMessage } from "#shared/webhook/delivery.ts";
import type { ListingWithCount } from "#types";

/** The one attendee a paid booking creates, as the answer sets key it: a
 * placeholder the batch resolves from the booking's own ticket token. */
const PLACEHOLDER_ATTENDEE_ID = 0;

/** What one promo-code modifier did to the charged price. */
export type ModifierApplication = { delta: number; modifierId: number };

/** The activity line a promo code earns: what it changed the price by. The
 * first booked listing carries it, the way the buyer's own confirmation does. */
export const promoActivityLines = (
  specs: ModifierSpec[],
  applications: ModifierApplication[],
  listing: ListingWithCount,
): { listing: ListingWithCount; message: string }[] => {
  const byId = new Map(applications.map((a) => [a.modifierId, a]));
  return specs.map((spec) => {
    const delta = requiredMapValue(byId, spec.id).delta;
    const effect =
      delta < 0 ? `${formatCurrency(-delta)} off` : `+${formatCurrency(delta)}`;
    return {
      listing,
      message: `Promo code '${spec.name}' used: ${effect}`,
    };
  });
};

/** Whether any booked listing collects an email address, so a confirmation
 * email is owed. */
const owesEmailSend = (listings: readonly ListingWithCount[]): boolean => {
  const fields = listings.map((listing) => parseListingFields(listing.fields));
  return fields.some((names) => names.includes("email"));
};

/** Whether any booked listing has a registration webhook, so a webhook send is
 * owed. */
const owesWebhookSend = (listings: readonly ListingWithCount[]): boolean => {
  const urls = listings.map((listing) => listing.webhookUrl);
  return urls.some((url) => url !== "");
};

/** Set one pending-notification flag on the attendee the batch itself
 * inserts. The value is a trusted constant, so it is inlined into the SQL
 * rather than bound as an argument. */
const flagStatement =
  (
    column: "emailPending" | "webhooksPending",
    value: PendingNotificationFlag,
  ): ((tokenIndex: string) => SqlStatement) =>
  (tokenIndex) =>
    update(tables.attendees, { [column]: literal(value) }).where({
      ticketTokenIndex: tokenIndex,
    });

export type PaidBookingTail = {
  /** Text from the verified order for the first confirmation email. */
  freeTexts: FreeTextAnswers | undefined;
  /** The statements the create batch carries after the booking rows. */
  ride: BatchTail;
};

export type PaidBookingTailInput = {
  codeSpecs: ModifierSpec[];
  intent: BookingIntent;
  /** Every listing the booking books, as validated against the checkout. */
  listings: readonly ListingWithCount[];
  modifierApplications: ModifierApplication[];
};

/** Prepare owner-encrypted answers for the booking batch and first email. */
export const paidBookingTail = async ({
  codeSpecs,
  intent,
  listings,
  modifierApplications,
}: PaidBookingTailInput): Promise<PaidBookingTail> => {
  const bookingText = intent.textAnswers?.booking;
  const freeTexts = bookingText
    ? new Map(bookingText.map(({ questionId, text }) => [questionId, text]))
    : undefined;
  const answerSets = groupListingAnswerSets(
    listings.map((listing) => ({
      attendee: { id: PLACEHOLDER_ATTENDEE_ID },
      listing: { id: listing.id },
    })),
    intent.listingAnswerIds ?? {},
  );
  if (bookingText?.length) {
    answerSets.set(PLACEHOLDER_ATTENDEE_ID, {
      answerIds: answerSets.get(PLACEHOLDER_ATTENDEE_ID)?.answerIds ?? [],
      textAnswers: bookingText,
    });
  }
  const answers = await prepareAttendeeAnswerSave(answerSets);

  // The booking's activity lines, sealed with the owner public key before the
  // batch opens.
  const sealedActivities: BookedActivity[] = await sealBookedActivities([
    ...promoActivityLines(codeSpecs, modifierApplications, listings[0]!),
    ...listings.map((listing) => ({
      listing,
      message: registeredActivityMessage(listing.name),
    })),
  ]);

  const emailPending = owesEmailSend(listings)
    ? flagStatement("emailPending", PENDING_NOTIFICATION.online)
    : null;
  const webhooksPending = owesWebhookSend(listings)
    ? flagStatement("webhooksPending", PENDING_NOTIFICATION.online)
    : null;

  return {
    freeTexts,
    ride: (tokenIndex) => [
      ...bookedAnswersTail(
        answers,
        listings.map((listing) => listing.id),
      )(tokenIndex),
      ...bookingActivityStatements(sealedActivities, tokenIndex),
      ...(emailPending === null ? [] : [emailPending(tokenIndex)]),
      ...(webhooksPending === null ? [] : [webhooksPending(tokenIndex)]),
    ],
  };
};
