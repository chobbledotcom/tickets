/**
 * Listing aggregate recalculation routes.
 *
 * Lets an operator reset the trigger-maintained totals (booked quantity,
 * income, tickets count) for a listing back to a freshly computed value.
 */

import { logActivity } from "#db/activity-log.ts";
import {
  getListingAggregateRecalculation,
  LISTING_AGGREGATE_FIELDS,
  listingAggregates,
} from "#db/listings/aggregates.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import {
  createRecalculateHandlers,
  createRecalculatePageRenderer,
  recalculateRoute,
} from "#features/admin/aggregate-recalculation.ts";
import { withEntityFromParam } from "#features/admin/entity-handlers.ts";
import type { TypedRouteHandler } from "#features/http/router.ts";
import { t } from "#i18n";
import { aggregateRecalculatePage } from "#templates/admin/aggregate-owners.tsx";

/* jscpd:ignore-start -- declarative aggregate recalculate config */
const renderListingRecalculatePage = createRecalculatePageRenderer(
  getListingAggregateRecalculation,
  aggregateRecalculatePage("listing"),
);

const listingRecalculateHandlers = createRecalculateHandlers({
  chooseMessage: t("aggregates.recalculate_choose"),
  entityId: (listing) => listing.id,
  fields: LISTING_AGGREGATE_FIELDS,
  log: (listing) =>
    logActivity(`Listing '${listing.name}' totals recalculated`, listing),
  pattern: "/admin/listings/recalculate/:listingId",
  render: renderListingRecalculatePage,
  reset: listingAggregates.reset,
  successMessage: t("listings_table.recalculate_success"),
  successPath: (listing) => `/admin/listing/${listing.id}/edit`,
  withEntity: (id: string | number | undefined) => (handler) =>
    withEntityFromParam(id, getListingWithCount, handler),
});
/* jscpd:ignore-end */

export const handleListingRecalculateGet: TypedRouteHandler<"GET /admin/listings/recalculate/:listingId"> =
  recalculateRoute(listingRecalculateHandlers.get)("listingId");

export const handleListingRecalculatePost: TypedRouteHandler<"POST /admin/listings/recalculate/:listingId"> =
  recalculateRoute(listingRecalculateHandlers.post)("listingId");
