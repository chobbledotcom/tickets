/**
 * The listing edit tab's save path: aggregate fields, duration warnings
 * and the error form.
 *
 * `handleAdminListingEditPost` in `listings-edit.ts` wires these to the route.
 */

import {
  type ListingRangeState,
  nextFixedDailyDuration,
} from "#booking/span-rules.ts";
import { logActivity } from "#db/activity-log.ts";
import { checkGroupCapAfterDurationChange } from "#db/attendees/update.ts";
import { listingGroups } from "#db/groups/table.ts";
import {
  type ListingAggregateValues,
  listingAggregates,
} from "#db/listings/aggregates.ts";
import type { AssignPlan } from "#db/listings/daily-switch.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { parseEditableAggregateForm } from "#routes/admin/aggregate-recalculation.ts";
import {
  type EditErrorRenderer,
  editErrorRenderer,
} from "#routes/admin/entity-write-tab.ts";
import { entityReturnPath } from "#shared/admin-pages.ts";
import type { FormParams } from "#shared/form-data.ts";
import { getListingAggregateFields } from "#templates/fields/aggregate.ts";
import type { AdminSession, Listing, ListingWithCount } from "#types";
import { listingPage } from "./listing-page.ts";
import { loadListingEditPanel } from "./listing-page-management-panels.ts";
import { processUploadsAndRedirect } from "./listings-uploads.ts";

/** The earliest over-capacity day across every group the listing belongs to,
 * or null when all groups fit. The listing save already updated the ranges. */
export const earliestGroupCapOverflow = async (
  listingId: number,
): Promise<string | null> => {
  const groupIds = await listingGroups.getIds(listingId);
  const overDays = compact(
    await Promise.all(
      groupIds.map((groupId) =>
        checkGroupCapAfterDurationChange(listingId, groupId),
      ),
    ),
  );
  return overDays.toSorted()[0] ?? null;
};

const durationChangeWarning = async (
  row: Listing,
  existing: ListingRangeState,
): Promise<string> => {
  if (nextFixedDailyDuration(existing, row) === null) return "";
  await logActivity(
    `Listing '${row.name}' duration changed to ${row.durationDays} day(s)`,
    row,
  );
  const overDay = await earliestGroupCapOverflow(row.id);
  if (!overDay) return "";
  await logActivity(
    `Duration change caused group capacity overflow on ${overDay}`,
    row,
  );
  return t("listings_table.duration_capacity_warning", { overDay });
};

export const renderListingEditError: EditErrorRenderer = editErrorRenderer(
  () => listingPage,
  "edit",
  loadListingEditPanel,
);

export const handleListingEditSuccess = async (
  row: Listing,
  existing: ListingWithCount,
  aggregateValues: ListingAggregateValues | null,
  attachment: File | null,
  id: number,
  assign?: AssignPlan,
): Promise<Response> => {
  if (aggregateValues) {
    await listingAggregates.update(id, aggregateValues);
  }
  const durationWarning = await durationChangeWarning(row, existing);
  const movedNotice =
    assign === undefined
      ? ""
      : t("listings_table.switch_daily_undated_given_suffix", {
          count: assign.count,
          date: assign.date,
        });
  return processUploadsAndRedirect(
    attachment,
    id,
    entityReturnPath("/admin/listings", row.id),
    t("listings_table.listing_updated", {
      warning: durationWarning + movedNotice,
    }),
    existing.attachmentUrl,
  );
};

/**
 * Parse the editable trigger-maintained aggregates (bookedQuantity,
 * ticketsCount, …) from an edit submission — but only for staff. Editors
 * cannot touch these owner-level figures. Any such hidden fields they craft
 * are ignored rather than trusted: they always edit with a null aggregate
 * input.
 */
export const parseAggregatesForRole = (
  session: AdminSession,
  form: FormParams,
):
  | { ok: true; input: ListingAggregateValues | null }
  | { ok: false; error: string } =>
  session.adminLevel === "editor"
    ? { input: null, ok: true }
    : parseEditableAggregateForm<ListingAggregateValues>(
        form,
        getListingAggregateFields(),
      );
