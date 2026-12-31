/**
 * The listing edit tab's save path: aggregate fields, duration warnings
 * and the error form.
 *
 * `handleAdminListingEditPost` in `listings-edit.ts` wires these to the route.
 * A rejected edit keeps the operator's group selection.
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
import { parseEditableAggregateForm } from "#features/admin/aggregate-recalculation.ts";
import {
  type EditErrorRenderer,
  editErrorRenderer,
} from "#features/admin/entity-write-tab.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { entityReturnPath } from "#shared/admin/pages.ts";
import { currentAdminSurface } from "#shared/admin-surface/context.ts";
import type { FormParams } from "#shared/forms/data.ts";
import { getListingAggregateFields } from "#templates/fields/aggregate.ts";
import type { Listing, ListingWithCount } from "#types";
import { listingPage } from "./page.ts";
import { listingEditPanel } from "./page-management-panels.ts";
import { processUploadsAndRedirect } from "./uploads.ts";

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

/** Re-render the Edit tab in place at 400 with the submitted error and the
 * operator's submitted group selection, not the saved set. A rejected edit
 * then never silently drops their group changes. Deterministic — no flash
 * stash. */
export const renderListingEditError: EditErrorRenderer = editErrorRenderer(
  () => listingPage,
  "edit",
  {
    part: (rejected) =>
      listingEditPanel({
        error: rejected?.error,
        selectedCategoryIds: rejected?.form.getNumberArray("categoryIds"),
        selectedGroupIds: rejected?.form.getNumberArray("groupIds"),
      }),
  },
);

export const handleListingEditSuccess = async (
  row: Listing,
  existing: ListingWithCount,
  aggregateValues: ListingAggregateValues | null,
  formData: FormData,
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
    formData,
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
  form: FormParams,
):
  | { ok: true; input: ListingAggregateValues | null }
  | { ok: false; error: string } =>
  currentAdminSurface().adminLevel === "editor"
    ? { input: null, ok: true }
    : parseEditableAggregateForm<ListingAggregateValues>(
        form,
        getListingAggregateFields(),
      );
