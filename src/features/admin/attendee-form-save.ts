import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import type {
  ExistingLine,
  RemovedLineAnswers,
} from "#db/attendees/atomic-update.ts";
import { hasPaidLine } from "#db/attendees/queries.ts";
import { hasAssignedBuiltSite } from "#db/built-sites/claims.ts";
import {
  type LogisticsAssignment,
  setLogisticsAssignments,
} from "#db/logistics.ts";
import type { AttendeeAnswerSet } from "#db/questions/attendee-answers/save.ts";
import { stockGuardMessage } from "#db/stock/allocations/guards.ts";
import { t } from "#i18n";
import { saveAttendeeCreate } from "#routes/admin/attendee-create-save.ts";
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
import { anyNoQuantityLineMatches } from "#routes/admin/attendees-route-helpers.ts";
import { redirect } from "#routes/response.ts";
import { NO_RECEIPTS } from "#shared/checkout-complete.ts";
import type { TaxSavePlan } from "#shared/tax/save.ts";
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

const SAVE_ERRORS = {
  answers_held: "attendee_form.error_answers_held",
  booking_changed: "error.booking_changed",
  capacity_exceeded: "attendee_form.error_capacity",
  no_lines: "attendee_form.error_no_lines",
  stock_allocated: "error.stock_allocated",
  subscription_live: "error.subscription_live",
  tax_changed: "attendee_form.tax_changed",
} as const;

type SaveErrorKey = keyof typeof SAVE_ERRORS;

/** Translate a create or edit outcome into its form response, persisting the
 *  logistics plan on success. */
const finishFormSave = async <Saved extends Record<string, unknown>>(
  outcome: ({ ok: true } & Saved) | { ok: false; reason: SaveErrorKey },
  logisticsPlan: LogisticsPlan,
  returnUrl: string,
  describe: (saved: Saved) => { attendeeId: number; message: string },
): Promise<SaveOutcome> => {
  if (!outcome.ok) {
    const { reason } = outcome;
    const message = t(SAVE_ERRORS[reason]);
    return {
      ok: false,
      reason,
      saveError:
        reason === "stock_allocated" ? stockGuardMessage(message) : message,
    };
  }
  const { attendeeId, message } = describe(outcome);
  await applyLogisticsPlan(attendeeId, logisticsPlan);
  return {
    ok: true,
    response: savedRedirect(attendeeId, returnUrl, message),
  };
};

export const applyCreate = async (
  parsed: ParsedAttendeeForm,
  logisticsPlan: LogisticsPlan,
  listingsById: Map<number, ListingWithCount>,
): Promise<SaveOutcome> => {
  const input = toCreateInput(parsed);
  // The form takes no answers, and the Ledger tab records later payments.
  // Create records only the sale legs and the questions asked.
  return finishFormSave(
    await saveAttendeeCreate({
      activity: `Customer '${parsed.name}' added manually`,
      answers: null,
      bookings: input.bookings,
      contact: input,
      extraWork: [],
      listingsById,
      notifications: true,
      order: toLedgerOrder(parsed),
      receipts: NO_RECEIPTS,
      statusId: input.statusId,
    }),
    logisticsPlan,
    parsed.returnUrl,
    ({ attendee }) => ({
      attendeeId: attendee.id,
      message: t("attendee_form.saved_added", { value: parsed.name }),
    }),
  );
};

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

  return finishFormSave(
    await saveAttendeeEdit({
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
    }),
    logisticsPlan,
    parsed.returnUrl,
    ({ hasRealLine }) => ({
      attendeeId,
      message: attendeeTaxSavedMessage(parsed.name, {
        ...taxPlan.preview,
        afterBalance: hasRealLine ? taxPlan.preview.afterBalance : 0,
      }),
    }),
  );
};
