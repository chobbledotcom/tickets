/**
 * PUT /api/admin/attendees/:attendeeId — update a booking through the admin
 * JSON API.
 *
 * It saves through the Edit tab's code ({@link saveAttendeeEdit}), so a line
 * change moves no money and the tax rules are the form's. The body can change
 * the contact fields, the status, the lines and the answers. `payments` and
 * `adjustments` are complete lists in the create's shape. A receipt that is
 * already stored as the same money adds nothing. One stored as different money
 * is refused. The update never emails the buyer.
 */

import { insertIfNewStatements } from "#accounting/rows.ts";
import {
  existingByKeyMap,
  loadExistingLines,
} from "#db/attendees/atomic-update.ts";
import { stockGuardMessage } from "#db/stock/allocations/guards.ts";
import { withDecryptedAttendee } from "#routes/admin/attendees-route-helpers.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { ADMIN_API } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { nowIso } from "#shared/now.ts";
import { newReceiptLegs } from "#shared/receipt-replay.ts";
import { requireValue } from "#shared/required-value.ts";
import { answerParsed, apiEntityGate } from "#shared/rest/crud-parsers.ts";
import { confirmedTaxSavePlanOrNull } from "#shared/tax/save.ts";
import { toApiAttendee } from "./api-attendees.ts";
import {
  type AttendeeToUpdate,
  type ParsedApiUpdate,
  parseUpdateBody,
} from "./api-attendees-update-parse.ts";
import {
  type AttendeeEditFailure,
  saveAttendeeEdit,
} from "./attendee-edit-save.ts";

/* jscpd:ignore-start -- static data, not code */
/** What a caller reads when an update is not saved. */
const REFUSALS: Record<AttendeeEditFailure, string> = {
  answers_held:
    "A line that the update removes holds answers. Send deleteRemovedAnswers: true to remove it and delete its answers.",
  booking_changed:
    "The booking changed. Read the current dates and quantities before you try again.",
  capacity_exceeded: "Two lines book the same slot",
  no_lines: "Add at least one booking line",
  stock_allocated:
    "A line with active stock allocations cannot be removed, zeroed, or moved to different dates. Return or cancel its stock first.",
  subscription_live:
    "A line with a running subscription cannot be removed. Cancel the subscription first.",
  tax_changed:
    "The tax on this order has changed. Confirm the new tax on the customer page, then send the update again.",
};
/* jscpd:ignore-end */

/** The attendee with its decrypted contact fields and its stored lines, or
 *  null when no attendee has the id. */
const loadAttendeeToUpdate: (
  attendeeId: number,
) => Promise<AttendeeToUpdate | null> = withDecryptedAttendee(
  async (attendee) => ({
    attendee,
    existing: await loadExistingLines(attendee.id),
  }),
);

/** Save a validated update and answer with the stored attendee. */
const updateFromParsed = async (
  { attendee, existing }: AttendeeToUpdate,
  parsed: ParsedApiUpdate,
): Promise<Response> => {
  const receipts = await newReceiptLegs(attendee.id, parsed.receipts);
  if (!receipts.ok) return apiErrorResponse(receipts.error);
  // A tax change needs the operator to confirm it, as the Edit tab asks. The
  // API has no preview to confirm, so it refuses the update.
  const taxPlan = await confirmedTaxSavePlanOrNull(attendee.id, null);
  if (taxPlan === null) return apiErrorResponse(REFUSALS.tax_changed);
  const saved = await saveAttendeeEdit({
    activity: `Customer '${parsed.contact.name}' updated via API`,
    answers: parsed.answers,
    attendee,
    contact: parsed.contact,
    desired: parsed.desired,
    existingByKey: existingByKeyMap(existing),
    extraWork: insertIfNewStatements(receipts.value, nowIso()),
    removedLineAnswers: parsed.removedLineAnswers,
    statusId: parsed.statusId,
    taxPlan,
  });
  if (!saved.ok) {
    return apiErrorResponse(
      saved.reason === "stock_allocated"
        ? stockGuardMessage(REFUSALS.stock_allocated)
        : REFUSALS[saved.reason],
    );
  }
  const stored = requireValue(
    await loadAttendeeToUpdate(attendee.id),
    "Customer vanished after its update",
  );
  return jsonResponse({ attendee: toApiAttendee(stored.attendee) });
};

const attendeeGate = apiEntityGate(loadAttendeeToUpdate, "Customer", ADMIN_API);

/** Handle PUT /api/admin/attendees/:attendeeId. Staff-only, like the create. */
export const handleUpdateAttendee: RouteHandlerFn = (request, { attendeeId }) =>
  attendeeGate(request, attendeeId as number, (loaded, body) =>
    answerParsed(parseUpdateBody(body, loaded), (parsed) =>
      updateFromParsed(loaded, parsed),
    ),
  );
