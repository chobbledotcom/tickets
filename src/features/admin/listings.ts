import {
  defineAdminRoutes,
  entityTabRoutes,
} from "#routes/admin/route-tables.ts";
import { guardedDestinationRoutes } from "#routes/route-gates.ts";
import { adminPattern } from "#shared/admin-surface.ts";
/**
 * Admin listing management routes — assembled from per-feature modules:
 *   - listings-form.ts        form parsing + create/update resources
 *   - listings-uploads.ts     attachment upload + delete handlers
 *   - listings-view.ts        detail page (attendee list + filters)
 *   - listings-export.ts      attendee CSV export
 *   - listings-edit.ts        create / duplicate / edit
 *   - listings-recalculate.ts aggregate recalculation
 *   - listings-lifecycle.ts   deactivate / reactivate / delete / log
 */

import { listingOrder } from "#db/listings/order.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { orderedListRoutes } from "#shared/ordered-list-routes.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { loadSortedListings } from "#shared/sort-listings.ts";
import { listingNoteFeature } from "./catalog-notes.ts";
import { imagePanelRoutes } from "./item-images.ts";
import { listingPage } from "./listing-page.ts";
import {
  createListingPost,
  editListingPost,
  handleAdminListingDuplicateGet,
  handleAdminListingIncomePost,
  newListingGet,
} from "./listings-edit.ts";
import { handleAdminListingExport } from "./listings-export.ts";
import { listingLifecycleRoutes } from "./listings-lifecycle.ts";
import { handleAdminListingChildren } from "./listings-parents.ts";
import {
  handleListingRecalculateGet,
  handleListingRecalculatePost,
} from "./listings-recalculate.ts";
import { handleAttachmentDelete } from "./listings-uploads.ts";
import { bindNoteRoutes } from "./record-notes.ts";
import { itemListingForms, poolListingForms } from "./stock-link-actions.ts";

/** Move a listing on the listings page. The move works on the whole order,
 *  so a listing that a filter hides keeps its place beside its neighbours. */
const listingOrderRoutes = orderedListRoutes(ORDERED_LISTS.listing, {
  order: listingOrder,
  rows: async () => (await loadSortedListings()).listings,
});

/** Listing routes.
 *
 * The single-listing GET surface is the tabbed entity page (listing-page.ts):
 * `/admin/listing/:id` is its Overview, `/admin/listing/:id/:tab` its other
 * tabs (attendees, edit, questions, qr, activity, actions). The router prefers
 * literal segments over the `:tab` param. The remaining literal sub-routes
 * below (duplicate, export, new, …) and those in the scanner / qr.json /
 * refund bundles therefore keep resolving to their own handlers. */
export const adminHandlers = defineAdminRoutes({
  ...entityTabRoutes(adminPattern("listing"), listingPage),
  ...bindNoteRoutes("/admin/listing", "id", listingNoteFeature.routes),
  ...listingLifecycleRoutes,
  "GET /admin/listing/:id/attendees.csv": handleAdminListingExport,
  "GET /admin/listing/:id/duplicate": handleAdminListingDuplicateGet,
  "GET /admin/listing/:id/export": handleAdminListingExport,
  "GET /admin/listings/recalculate/:listingId": handleListingRecalculateGet,
  "POST /admin/listing/:id/attachment/delete": handleAttachmentDelete,
  "POST /admin/listing/:id/children": handleAdminListingChildren,
  ...guardedDestinationRoutes({
    listingCreate: {
      post: ({ multipartGuard }) => createListingPost(multipartGuard),
    },
    listingEdit: {
      post: ({ multipartGuard }) => editListingPost(multipartGuard),
    },
    listingNew: { get: ({ pageGuard }) => newListingGet(pageGuard) },
    listingStock: { post: itemListingForms.fromListing },
    listingStockPoolAttach: { post: poolListingForms.fromListing },
  }),
  ...imagePanelRoutes({
    itemType: "listing",
    load: getListingWithCount,
    nameOf: (listing) => listing.name,
  }),
  "POST /admin/listing/:id/income": handleAdminListingIncomePost,
  ...listingOrderRoutes,
  "POST /admin/listings/recalculate/:listingId": handleListingRecalculatePost,
});
