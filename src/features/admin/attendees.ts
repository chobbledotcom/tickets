import { logActivity } from "#db/activity-log.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import {
  type ClaimedNotificationSide,
  claimOutstandingNotificationFlags,
  restoreClaimedNotificationFlags,
} from "#db/attendees/notification-flags.ts";
import { getAttendeeBookingRowsRaw } from "#db/attendees/queries.ts";
import { storedBookingSource } from "#db/contact-tokens.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { hasAnyPaymentReference } from "#db/payment-references.ts";
import {
  getAttendeeLineAnswers,
  getAttendeeTextAnswers,
  textAnswersOf,
} from "#db/questions/attendee-answers/reads.ts";
import { isTicketHeld } from "#db/questions/line-answers.ts";
import { partition } from "#fp";
import { t } from "#i18n";
import { emailPendingForAdminLines } from "#routes/admin/attendees-route-helpers.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
  entityTabRoutes,
} from "#routes/admin/route-tables.ts";
import { formPolicyFor } from "#routes/auth.ts";
import { redirect } from "#routes/response.ts";
import { guardedDestinationRoutes } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { adminDestinationAt, adminPattern } from "#shared/admin-surface.ts";
import { createAuthedFormRoute } from "#shared/app-forms.ts";
import { createdBookingEntries } from "#shared/booking-lines.ts";
import {
  ATTENDEE_DEMO_FIELDS,
  applyDemoOverrides,
} from "#shared/demo/overrides.ts";
import { heldFreeTexts } from "#shared/email/answers.ts";
import type { EmailEntry } from "#shared/email.ts";
import type { FormParams } from "#shared/form-data.ts";
import { validateForm } from "#shared/forms/validation.ts";
import { isIncompletePayment } from "#shared/incomplete-payment.ts";
import { bestEffort } from "#shared/logger.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import {
  logAndNotifyRegistration,
  queueManualAddWebhooks,
  registrationWebhookUrls,
} from "#shared/webhook/delivery.ts";
import type { ChosenSides } from "#shared/webhook/flag-settlement.ts";
import { adminResendNotificationPage } from "#templates/admin/attendees.tsx";
import {
  type AddAttendeeFormValues,
  getAddAttendeeFields,
} from "#templates/fields/add-attendee.ts";
import { extractContact } from "#templates/fields/ticket.ts";
import {
  availableDayCounts,
  isPaidListing,
  type Listing,
  type ListingWithCount,
} from "#types";
import {
  deleteAttendeeAndRedirect,
  handleAdminAttendeeDeleteGet,
  handleAttendeeDelete,
} from "./attendee-delete.ts";
import {
  createAttendeePost,
  editAttendeePost,
  handleAttendeeNewGet,
} from "./attendee-form-routes.ts";
import { hiddenAnswerHandlers } from "./attendee-hidden-answers.ts";
import { handleAttendeeLogisticsPost } from "./attendee-logistics-routes.ts";
import { attendeePage } from "./attendee-page.ts";
import { paymentReviewHandlers } from "./attendee-payment-review.ts";
import {
  handleAttendeeCheckin,
  handleAttendeeCheckinGet,
  redirectIfNoActiveBookingLine,
} from "./attendees-checkin-routes.ts";
import { handleRefreshPayment } from "./attendees-edit.ts";
import {
  handleAttendeesCsvExport,
  handleAttendeesListGet,
} from "./attendees-list.ts";
import { handleMergePost } from "./attendees-merge.ts";
import {
  type AttendeeWithBooking,
  attendeeActions,
  attendeeFormAction,
  attendeeListingEntries,
} from "./attendees-route-helpers.ts";

/**
 * Deletes an attendee with an incomplete payment. The name confirmation does
 * not apply here.
 */
const handleDeleteIncomplete = attendeeFormAction(
  "/admin/listing/:listingId/attendee/:attendeeId/delete-incomplete",
  async (data, _session, _form, listingId, attendeeId) => {
    // The failed-payments delete form lives on the Attendees tab, so both
    // outcomes return there. The operator stays on the table they are
    // clearing instead of bouncing to Overview.
    if (
      !isIncompletePayment(
        data.attendee,
        isPaidListing(data.listing),
        await hasAnyPaymentReference(data.attendee),
      )
    ) {
      return redirect(
        `/admin/listing/${listingId}/attendees`,
        t("error.attendee_no_incomplete_payment"),
        false,
      );
    }

    return deleteAttendeeAndRedirect(
      attendeeId,
      listingId,
      `/admin/listing/${listingId}/attendees`,
      `Incomplete attendee deleted from '${data.listing.name}'`,
      t("success.incomplete_removed"),
    );
  },
);

const buildCreateAttendeeInput = (
  values: AddAttendeeFormValues,
  listing: Pick<
    Listing,
    "customisableDays" | "durationDays" | "fields" | "id" | "listingType"
  >,
) => {
  const { quantity, date } = values;
  const isDaily = listing.listingType === "daily";
  // Customisable daily bookings span the admin's chosen day count. Only a
  // whole number reaches the booking, so a forged select value never books a
  // span the form did not offer. Other bookings use the fixed duration: the
  // form offers a day count for a daily listing only.
  const durationDays =
    isDaily && listing.customisableDays
      ? requireValue(parsePositiveInt(values.dayCount), "Day count missing")
      : listing.durationDays;
  return {
    ...extractContact(values),
    bookings: [
      {
        date: isDaily ? date : null,
        ...(isDaily ? { durationDays } : {}),
        listingId: listing.id,
        quantity,
      },
    ],
    // The confirmation email is owed the moment the attendee exists. The
    // admin add never sends it itself, so the flag stays up until the
    // Re-send notification action gets an accepted send. Webhooks are never
    // owed for a hand-added attendee.
    emailPending: emailPendingForAdminLines([
      { fields: listing.fields, isBooked: quantity > 0 },
    ]),
    source: "admin" as const,
  };
};

const handleAddAttendee: TypedRouteHandler<"POST /admin/listing/:listingId/attendee"> =
  createAuthedFormRoute<
    AddAttendeeFormValues,
    { listingId: number },
    ListingWithCount
  >({
    auth: formPolicyFor(
      adminDestinationAt("/admin/listing/:listingId/attendee"),
    ),
    form: (listing) => ({
      validate: (form) =>
        validateForm<AddAttendeeFormValues>(
          form,
          getAddAttendeeFields(
            listing.fields,
            listing.listingType === "daily",
            listing.customisableDays && listing.listingType === "daily"
              ? availableDayCounts(listing)
              : undefined,
          ),
        ),
    }),
    loadContext: ({ listingId }) => getListingWithCount(listingId),
    onInvalid: ({ error, params }) =>
      redirect(`/admin/listing/${params.listingId}/attendees`, error, false),
    onValid: async ({ context: listing, params, values }) => {
      const createResult = await attendeesApi.createAttendeeAtomic(
        buildCreateAttendeeInput(values, listing),
      );
      if (!createResult.success) {
        // Back to the roster, where the quick-add form is, so the operator can
        // correct the quantity in context.
        return redirect(
          `/admin/listing/${params.listingId}/attendees`,
          t("error.not_enough_spots"),
          false,
        );
      }
      await logActivity(
        `Customer '${values.name}' added manually`,
        params.listingId,
        requireValue(
          createResult.attendees[0],
          "Attendee create returned no rows",
        ).id,
      );
      // Same behavior as the admin form's manual add: the new booking tells
      // the listing's webhooks. The buyer email waits for the "Re-send
      // notification" action, which sends the webhooks again too. The
      // activity line above stays the only create line. A quantity-0 ghost
      // line books nothing, so createdBookingEntries skips it, as the
      // attendee actions refuse a no-quantity row.
      queueManualAddWebhooks(
        createdBookingEntries(
          createResult.attendees,
          new Map([[listing.id, listing]]),
        ),
      );
      // Land on the roster (Attendees tab), where the new attendee and the
      // quick-add form live. The flash and the added row are then both in
      // view.
      return redirect(
        `/admin/listing/${params.listingId}/attendees`,
        t("attendee_form.saved_added", { value: values.name }),
        true,
      );
    },
    preprocessForm: (form) => applyDemoOverrides(form, ATTENDEE_DEMO_FIELDS),
  });

const handleAdminResendNotificationGet = attendeeActions[
  "resend-notification"
].page(
  "/admin/attendees/:attendeeId/resend-notification",
  async ({ attendee }) => {
    // The send choice is part of the page: the webhook option exists only
    // when a live line's listing carries a webhook address.
    const entries = await bookingEntries(attendee.id);
    const hasWebhook =
      registrationWebhookUrls(
        entries.filter((entry) => !entry.attendee.refunded),
      ).length > 0;
    return {
      reason: null,
      render: (data, session, returnUrl, error) =>
        adminResendNotificationPage(
          { ...data, hasWebhook },
          session,
          returnUrl,
          error,
        ),
    };
  },
);

/** Every booking line the attendee holds, rebuilt as notification entries.
 * Each entry comes from its own row and listing. A confirmation never treats
 * one member row as the whole purchase. One member row alone reads wrong in
 * three ways. It collapses a hidden package to one row's quantity and price.
 * It heads a visible one with a lone member. It hides the plan line that
 * bought a site. Refunded rows stay in. The email filters them out below.
 * The assignment's served check needs them to see a claim recorded before
 * the refund. */
const bookingEntries = async (attendeeId: number): Promise<EmailEntry[]> => {
  const pk = await requireRequestPrivateKey();
  const rows = await getAttendeeBookingRowsRaw(attendeeId);
  // The route already verified this attendee's active line, so its booking
  // rows exist, decrypt with the same key, and each names a live listing.
  return attendeeListingEntries(rows, pk);
};

/** The sides a press's form chose. The page defaults to the email, so a
 * form without the field chose the email. A value the form does not offer
 * is a forged or stale form, and refuses the press. */
const resendSides = (form: FormParams): ChosenSides | null => {
  const value = form.get("resendSides") ?? "email";
  switch (value) {
    case "email":
      return { email: true, webhooks: false };
    case "webhooks":
      return { email: false, webhooks: true };
    case "both":
      return { email: true, webhooks: true };
    default:
      return null;
  }
};

/** Re-send the attendee's notification for EVERY booking they hold: every
 * package and every standalone line, one send carrying all of them. A
 * partial resend beside another purchase never delivers that purchase's
 * tickets and never clears its flags. Refuses on a no-quantity ghost row.
 * The verified-action wrapper below runs this after confirming the typed
 * attendee name. */
const resendNotification = async (
  data: AttendeeWithBooking,
  form: FormParams,
): Promise<Response> => {
  const attendeeId = data.attendee.id;
  const actionsTab = `/admin/attendees/${attendeeId}/actions`;
  // The send choice decides what this press sends. The flags decide what
  // is owed. A press whose choice is not owed sends anyway: the
  // customer-service resend for a buyer whose email never arrived.
  const sides = resendSides(form);
  if (sides === null) {
    return redirect(actionsTab, t("attendees.resend_sides_invalid"), false, {
      form,
    });
  }
  // Refuse on a no-quantity ghost row: the customer email/webhook is built
  // from the home listing, so it must not fire for a non-booking.
  const noLineRedirect = await redirectIfNoActiveBookingLine(
    attendeeId,
    data.listing.id,
    actionsTab,
    t("attendees.resend_refused_no_line"),
    { form },
  );
  if (noLineRedirect) return noLineRedirect;

  // Every line the attendee holds, refunded ones included: the site
  // assignment reads them all, because one site serves the whole buyer. A
  // claim recorded on another purchase's plan keeps the buyer served. So
  // does a claim on a line refunded later.
  const entries = await bookingEntries(attendeeId);

  // The webhook reports how the booking was made. It reads the stored
  // booking, not who pressed the button. A booking with no contact history
  // has no stored source, so the payload says "unknown".
  const source =
    (await storedBookingSource(
      data.attendee.email,
      data.attendee.phone,
      data.attendee.ticket_token,
      await requireRequestPrivateKey(),
    )) ?? "unknown";

  // A refunded line bought nothing now, so the resend must not notify it
  // again.
  const notify = entries.filter((entry) => !entry.attendee.refunded);
  if (notify.length === 0) {
    return redirect(actionsTab, t("attendees.resend_refused_refunded"), false, {
      form,
    });
  }

  // The page offers the webhook choice only when a webhook exists, so a
  // webhook choice without one is a forged or stale form.
  if (sides.webhooks && registrationWebhookUrls(notify).length === 0) {
    return redirect(
      actionsTab,
      t("attendees.resend_refused_no_webhook"),
      false,
      { form },
    );
  }

  // An admin session can spend the owner key. The resend is therefore the
  // one path that reads the buyer's free-text answers straight from the
  // strings table.
  const privateKey = await requireRequestPrivateKey();
  const [bookingTexts, lineAnswers] = await Promise.all([
    getAttendeeTextAnswers(attendeeId, privateKey),
    getAttendeeLineAnswers(attendeeId, () => Promise.resolve(privateKey)),
  ]);
  const freeTexts = heldFreeTexts(
    textAnswersOf(bookingTexts),
    lineAnswers.filter(({ unit, quantity }) => isTicketHeld(unit, quantity)),
  );

  // The flags are the record of what never went out, so the claim captures
  // the outstanding sides in one transaction. The press's choice decides
  // what it sends. The claim decides what the press settles. A claimed
  // side the press does not select keeps its flag. Its lease is released
  // here, before the send queues, so the badge keeps saying what is owed.
  const claimed = await claimOutstandingNotificationFlags(attendeeId);
  const [recover, withheld] = partition(
    ({ side }: ClaimedNotificationSide) => sides[side],
  )(claimed);
  if (withheld.length > 0) {
    await restoreClaimedNotificationFlags(attendeeId, withheld);
  }

  try {
    // The activity line lands before the delivery queues. A failed activity
    // write then aborts the press before any send queues, and the claim's
    // release below never races a settle.
    await logActivity(
      `Notification re-sent for attendee '${data.attendee.name}'`,
      data.listing.id,
      attendeeId,
    );
    await logAndNotifyRegistration(notify, {
      // This resend carries every live booking line the attendee holds, so
      // its sends own the attendee's pending-notification flags. The email
      // send clears email_pending when its far side accepts. The webhook
      // send clears webhooks_pending the same way, but only for the
      // claimed sides this press selected. A refused send leaves its flag
      // up, so the badge keeps saying what never went out.
      clearPendingFlagsFor: [attendeeId],
      freeTexts,
      recoverSides: recover,
      sides,
      // One site serves the whole buyer, so the assignment reads every
      // line they hold, refunded ones too. A claim recorded on another
      // purchase's plan keeps the buyer served. So does a claim on a line
      // refunded later.
      siteAssignmentEntries: entries,
      source,
    });
  } catch (error) {
    // The claim is a lease for the selected sends that never ran. Release
    // it, so the flags keep saying what is still owed and the recovery
    // stays retryable. The withheld sides went back above. A failed
    // restore leaves the lease held and is logged, but it must not replace
    // the original failure.
    await bestEffort(
      "Restoring a recovery's claimed flags failed",
      async () => {
        await restoreClaimedNotificationFlags(attendeeId, recover);
      },
    );
    throw error;
  }
  return redirect(actionsTab, t("success.notification_resent"), true, {
    form,
  });
};

const handleResendNotification = attendeeActions[
  "resend-notification"
].verified(
  "/admin/attendees/:attendeeId/resend-notification",
  undefined,
  resendNotification,
);

/**
 * Attendee routes
 * Unified add/edit page (add/update/remove listing registrations):
 *   attendee-form-routes.ts
 * Paginated attendees browser: attendees-list.ts
 * Refresh payment: attendees-edit.ts
 * Merge: attendees-merge.ts
 * Payment review: attendee-payment-review.ts
 * Refunds: attendee-refunds.ts
 */
export const adminHandlers = defineAdminRoutes({
  ...entityTabRoutes(adminPattern("attendee"), attendeePage),
  ...paymentReviewHandlers,
  ...hiddenAnswerHandlers,
  ...guardedDestinationRoutes({
    attendee: { post: ({ formPolicy }) => editAttendeePost(formPolicy) },
    attendeeNew: {
      get: () => handleAttendeeNewGet,
      post: ({ formPolicy }) => createAttendeePost(formPolicy),
    },
  }),
  ...destinationRoutes({
    attendeeDelete: {
      delete: handleAttendeeDelete,
      get: handleAdminAttendeeDeleteGet,
      post: handleAttendeeDelete,
    },
    attendeeLogistics: { post: handleAttendeeLogisticsPost },
    attendeeMerge: { post: handleMergePost },
    attendeeRefreshPayment: { post: handleRefreshPayment },
    attendeeResend: {
      get: handleAdminResendNotificationGet,
      post: handleResendNotification,
    },
    attendees: { get: handleAttendeesListGet },
    attendeesCsv: { get: handleAttendeesCsvExport },
    listingAttendeeAdd: { post: handleAddAttendee },
    // The check-in page reads `listingId`, the name this route declares.
    listingAttendeeCheckin: {
      get: handleAttendeeCheckinGet,
      post: handleAttendeeCheckin,
    },
    listingAttendeeDeleteIncomplete: { post: handleDeleteIncomplete },
  }),
});
