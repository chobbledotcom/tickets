import {
  type CreatedEntry,
  sessionSuccess,
} from "#features/api/payment-processing/create.ts";
import type { PaymentResult } from "#features/api/webhook-types.ts";
import type { BookingIntent } from "#shared/booking-intent.ts";
import type { FreeTextAnswers } from "#shared/email/answers.ts";
import type { RegistrationPackageFacts } from "#shared/registration-package-facts.ts";
import { firstOf } from "#shared/required-value.ts";
import { queueRegistrationSends } from "#shared/webhook/delivery.ts";

/**
 * Queue a paid booking's external sends after its create batch committed.
 * The batch already wrote the booking, its answers, its activity lines, and
 * its pending-notification flags. This queues the confirmation email and the
 * registration webhooks without writing the registration activity again. No
 * post-commit database write stands between the committed booking and its
 * sends. A send that never gets accepted leaves its flag up for the admin.
 *
 * A redelivery that finds the booking already exists never reaches this: the
 * ledger replay answers success first, so the sends are queued once.
 */
export const completePaidBooking = async (
  createdEntries: CreatedEntry[],
  intent: BookingIntent,
  ticketTokens: string[],
  notificationPackages: RegistrationPackageFacts,
  freeTexts: FreeTextAnswers | undefined,
): Promise<PaymentResult> => {
  const [firstEntry] = firstOf(
    createdEntries,
    "Paid booking created no entries",
  );
  await queueRegistrationSends(createdEntries, {
    clearPendingFlagsFor: [firstEntry.attendee.id],
    freeTexts,
    packageFacts: notificationPackages,
    siteTokenIndex: intent.siteTokenIndex,
    source: "public",
  });
  return sessionSuccess(firstEntry.listing.id, ticketTokens);
};
