import { logActivity } from "#db/activity-log.ts";
import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import type {
  ExistingLine,
  RemovedLineAnswers,
} from "#db/attendees/atomic-update.ts";
import { creationWorkInOrder } from "#db/attendees/create-batch.ts";
import { hasPaidLine } from "#db/attendees/queries.ts";
import { hasAssignedBuiltSite } from "#db/built-sites/claims.ts";
import {
  type LogisticsAssignment,
  setLogisticsAssignments,
} from "#db/logistics.ts";
import { answersCreationWork } from "#db/questions/attendee-answers/at-booking.ts";
import type { AttendeeAnswerSet } from "#db/questions/attendee-answers/save.ts";
import { stockGuardMessage } from "#db/stock/allocations/guards.ts";
import { t } from "#i18n";
import {
  type AttendeeEditFailure,
  saveAttendeeEdit,
} from "#routes/admin/attendee-edit-save.ts";
import {
  ATTENDEE_FORM_ID,
  type ParsedAttendeeForm,
  toCreateInput,
  toLedgerOrder,
} from "#routes/admin/attendee-form-model.ts";
import { attendeePage } from "#routes/admin/attendee-page.ts";
import { attendeeTaxSavedMessage } from "#routes/admin/attendee-tax.ts";
import {
  adminLineSend,
  anyNoQuantityLineMatches,
  emailPendingForAdminLines,
} from "#routes/admin/attendees-route-helpers.ts";
import { redirect } from "#routes/response.ts";
import { createdBookingEntries } from "#shared/booking-lines.ts";
import {
  apiCreateLedgerPoster,
  NO_RECEIPTS,
} from "#shared/checkout-complete.ts";
import { requireValue } from "#shared/required-value.ts";
import type { TaxSavePlan } from "#shared/tax/save.ts";
import { queueManualAddWebhooks } from "#shared/webhook/delivery.ts";
import type { Attendee, ListingWithCount } from "#types";

/** Outcome of an atomic create/edit attempt. */
export type SaveOutcome =
  | { ok: true; response: Response }
  | { ok: false; reason?: AttendeeEditFailure; saveError: string };

/** The Edit tab for an attendee, carrying the return_url through. */
const attendeeEditPath = (id: number, returnUrl: string): string => {
  const editPath = attendeePage.path(id, "edit");
  return returnUrl
    ? `${editPath}?return_url=${encodeURIComponent(returnUrl)}`
    : editPath;
};

/** Redirect back to the saved attendee's Edit tab, with the flash targeted
 * at (and scrolled to) the form. */
const savedRedirect = (
  id: number,
  returnUrl: string,
  message: string,
): Response =>
  redirect(attendeeEditPath(id, returnUrl), message, true, {
    formId: ATTENDEE_FORM_ID,
  });

/** The submitted logistics assignment plan, or null when logistics is off. */
export type LogisticsPlan = {
  split: boolean;
  perListing: Map<number, LogisticsAssignment>;
} | null;

/** Persist the logistics assignment plan against a saved attendee. */
const applyLogisticsPlan = (
  attendeeId: number,
  plan: LogisticsPlan,
): Promise<void> =>
  plan
    ? setLogisticsAssignments(attendeeId, plan.split, plan.perListing)
    : Promise.resolve();

export const applyCreate = async (
  parsed: ParsedAttendeeForm,
  logisticsPlan: LogisticsPlan,
  listingsById: Map<number, ListingWithCount>,
): Promise<SaveOutcome> => {
  const input = toCreateInput(parsed);
  const [firstBooking] = input.bookings;
  if (firstBooking === undefined) {
    return { ok: false, saveError: t("attendee_form.error_no_lines") };
  }
  // Admin manual add can deliberately overbook (a warning shows, the system
  // does not block). The poster records the sale legs at the lines' prices in
  // the same create transaction, so the attendee owes the tax-inclusive total.
  // Money received later goes through the Ledger tab.
  const order = toLedgerOrder(parsed);
  // The form takes no answers, but the record keeps the questions asked.
  const answerWork = await answersCreationWork(
    null,
    input.bookings.map(({ listingId }) => listingId),
  );
  const createResult = await attendeesApi.createAttendeeAtomic(
    {
      ...input,
      allowOverbook: true,
      emailPending: emailPendingForAdminLines(parsed.lines.map(adminLineSend)),
      remainingBalance: order.tax.total,
      source: "admin",
    },
    creationWorkInOrder(apiCreateLedgerPoster(order, NO_RECEIPTS), answerWork),
  );
  if (!createResult.success) {
    return { ok: false, saveError: t("attendee_form.error_capacity") };
  }
  const { attendees } = createResult;
  const firstListingId = firstBooking.listingId;
  const newId = requireValue(
    attendees[0],
    "Attendee create returned no rows",
  ).id;
  await applyLogisticsPlan(newId, logisticsPlan);
  // An online booking tells the listings' webhooks, and so does a manual add.
  // Webhooks only: the buyer email waits for the "Re-send notification"
  // action, which sends the webhooks again too. The activity line below
  // stays the only create line.
  queueManualAddWebhooks(createdBookingEntries(attendees, listingsById));
  await logActivity(
    `Customer '${parsed.name}' added manually`,
    firstListingId,
    newId,
  );
  return {
    ok: true,
    response: savedRedirect(
      newId,
      parsed.returnUrl,
      t("attendee_form.saved_added", { value: parsed.name }),
    ),
  };
};

const EDIT_SAVE_ERRORS = {
  answers_held: "attendee_form.error_answers_held",
  booking_changed: "error.booking_changed",
  capacity_exceeded: "attendee_form.error_capacity",
  no_lines: "attendee_form.error_no_lines",
  stock_allocated: "error.stock_allocated",
  subscription_live: "error.subscription_live",
  tax_changed: "attendee_form.tax_changed",
} as const;

export const applyEdit = async (
  attendeeId: number,
  parsed: ParsedAttendeeForm,
  attendee: Attendee,
  desired: DesiredListingLine[],
  answers: AttendeeAnswerSet | null,
  logisticsPlan: LogisticsPlan,
  existingByKey: Map<string, ListingAttendeeRow>,
  taxPlan: TaxSavePlan,
  removedLineAnswers: RemovedLineAnswers,
  existingLines?: readonly ExistingLine[],
): Promise<SaveOutcome> => {
  // Block marking an assigned built-site line no-quantity (no release path here).
  if (
    await anyNoQuantityLineMatches(
      attendeeId,
      parsed.lines,
      hasAssignedBuiltSite,
    )
  ) {
    return {
      ok: false,
      saveError: t("attendee_form.error_built_site_no_qty"),
    };
  }
  // Block marking a paid line no-quantity, even when a stale form key hid the
  // existing booking from the per-line model guard.
  if (await anyNoQuantityLineMatches(attendeeId, parsed.lines, hasPaidLine)) {
    return { ok: false, saveError: t("attendee_form.error_paid_no_qty") };
  }

  const outcome = await saveAttendeeEdit({
    activity: `Customer '${parsed.name}' updated`,
    answers,
    attendee,
    contact: parsed,
    desired,
    existingByKey,
    existingLines,
    extraWork: [],
    removedLineAnswers,
    statusId: parsed.statusId,
    taxPlan,
  });
  if (!outcome.ok) {
    const rawError = t(EDIT_SAVE_ERRORS[outcome.reason]);
    return {
      ok: false,
      reason: outcome.reason,
      saveError:
        outcome.reason === "stock_allocated"
          ? stockGuardMessage(rawError)
          : rawError,
    };
  }
  await applyLogisticsPlan(attendeeId, logisticsPlan);
  return {
    ok: true,
    response: savedRedirect(
      attendeeId,
      parsed.returnUrl,
      attendeeTaxSavedMessage(parsed.name, {
        ...taxPlan.preview,
        afterBalance: outcome.hasRealLine ? taxPlan.preview.afterBalance : 0,
      }),
    ),
  };
};
