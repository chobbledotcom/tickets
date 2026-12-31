/**
 * Listing lifecycle routes: deactivate, reactivate, and delete.
 *
 * Confirmed delete runs through {@link recordPages} over {@link listingRecord},
 * and unverified delete (`?verify_identifier=false`) calls
 * `listingRecord.remove` directly, so every delete door shares one transaction
 * and one activity line.
 */

import type { PagePart } from "#db/fill-together.ts";
import { listingWithCountPart } from "#db/listings/records.ts";
import { createConfirmedHandlers } from "#features/admin/confirmation.ts";
import {
  destinationRoutes,
  type RouteTable,
} from "#features/admin/route-tables.ts";
import { idRouteFor } from "#features/http/entity.ts";
import { errorRedirect, redirect } from "#features/http/response.ts";
import { formGuardAt } from "#features/http/route-gates.ts";
import type {
  RouteHandlerFn,
  TypedRouteHandler,
} from "#features/http/router.ts";
import { getSearchParam } from "#features/http/url.ts";
import { deactivationOrphanedAddOnErrorPart } from "#features/modifiers/add-on-reachability.ts";
import { t } from "#i18n";
import {
  listingDeleteErrorPart,
  toggleListingActive,
} from "#shared/listings/actions.ts";
import { listingRecord } from "#shared/records/listings.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import type { AdminSession, ListingWithCount } from "#types";
import {
  adminDeactivateListingPage,
  adminListingDeletePage,
  adminReactivateListingPage,
} from "./lifecycle.tsx";

/** Factory for listing toggle routes (deactivate and reactivate). */
const listingToggleRoutes = (opts: {
  active: boolean;
  action: string;
  guardPart?: (id: number) => PagePart<string | null>;
  renderPage: (
    listing: ListingWithCount,
    session: AdminSession,
    error?: string,
  ) => string;
}) => {
  const { guardPart } = opts;
  const handlers = createConfirmedHandlers<ListingWithCount>({
    actionLabel: `${opts.action}ion`,
    entityPart: listingWithCountPart,
    ...(guardPart && { guardPart }),
    // The authoritative guards (the stored state and the orphaned-add-on
    // reachability) run inside the write's transaction (see onConfirm). The
    // framework skips its own POST-time check: the loaded row can be stale
    // by the time the write runs.
    guardInTx: true,
    identifier: listingRecord.nameOf,
    identifierLabel: () => t("listings_table.name_label"),
    onConfirm: async (listing, id) => {
      // The authoritative guard re-runs inside the write transaction, so a
      // concurrent change between the confirmation page and this POST cannot
      // orphan a child-scoped add-on. A repeat toggle answers with the same
      // plain-words refusal the JSON API gives.
      const result = await toggleListingActive(id, listing, opts.active);
      if ("noChange" in result) {
        return errorRedirect(
          `/admin/listing/${id}/${opts.action}`,
          t(
            opts.active
              ? "error.listing_already_active"
              : "error.listing_already_deactivated",
          ),
        );
      }
      return "error" in result
        ? errorRedirect(`/admin/listing/${id}/${opts.action}`, result.error)
        : undefined;
    },
    path: `/admin/listing/:id/${opts.action}`,
    render: opts.renderPage,
    successMessage: `Listing ${opts.action}d`,
    successRedirect: (_, id) => `/admin/listing/${id}`,
  });
  return {
    get: idRouteFor(handlers.get),
    post: idRouteFor(handlers.post),
  };
};

/** Confirmed-delete routes for listings. The GET renders any delete block on
 * the page (200). The POST re-checks inside the delete transaction. */
const listingDeletePages = recordPages(listingRecord, {
  deleteGuardInTx: true,
  deleteGuardPart: listingDeleteErrorPart,
  deleteSuccessPath: "/admin",
  renderDelete: adminListingDeletePage,
});

const confirmedListingDelete = listingDeletePages[
  "POST /admin/listing/:id/delete"
] as RouteHandlerFn;

/** The delete route an operator reaches by skipping the confirmation form. */
const unverifiedListingDelete: TypedRouteHandler<
  "/admin/listing/:id/delete"
> = (request, { id }) =>
  formGuardAt("/admin/listing/:id/delete")(request, async () => {
    const verdict = await listingRecord.remove(id);
    return verdict.kind === "deleted"
      ? redirect("/admin", t("success.listing_deleted"), true)
      : pageFailureResponse(verdict, `/admin/listing/${id}`);
  });

const handleAdminListingDelete: TypedRouteHandler<
  "/admin/listing/:id/delete"
> = (request, params) =>
  getSearchParam(request, "verify_identifier") !== "false"
    ? confirmedListingDelete(request, params)
    : unverifiedListingDelete(request, params);

export const listingLifecycleRoutes: RouteTable = {
  ...listingDeletePages,
  ...destinationRoutes({
    listingDeactivate: listingToggleRoutes({
      action: "deactivate",
      active: false,
      // Wired as `guardPart`, not `preValidate`, so the deactivate GET renders
      // the error on the confirmation page (200) instead of looping.
      guardPart: (id) => deactivationOrphanedAddOnErrorPart(new Set([id])),
      renderPage: adminDeactivateListingPage,
    }),
    listingDelete: {
      delete: handleAdminListingDelete,
      post: handleAdminListingDelete,
    },
    listingReactivate: listingToggleRoutes({
      action: "reactivate",
      active: true,
      renderPage: adminReactivateListingPage,
    }),
  }),
};
