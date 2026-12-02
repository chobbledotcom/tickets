/**
 * Listing lifecycle routes: deactivate / reactivate / delete, plus the
 * activity-log page.
 *
 * Deactivate, reactivate and delete all share the typed-identifier
 * confirmation flow, so they are built from a common base config.
 */

import { getListingWithCount } from "#db/listings/records.ts";
import { t } from "#i18n";
import { createConfirmedHandlers } from "#routes/admin/confirmation.ts";
import { errorRedirect, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { getSearchParam } from "#routes/url.ts";
import { deactivationOrphanedAddOnError } from "#shared/add-on-reachability.ts";
import {
  listingDeleteError,
  performListingDelete,
  toggleListingActive,
} from "#shared/listings-actions.ts";
import { listingRecord } from "#shared/records/listings.ts";
import { confirmLabelOf } from "#shared/rest/record-pages.ts";
import {
  adminDeactivateListingPage,
  adminListingDeletePage,
  adminReactivateListingPage,
} from "#templates/admin/listings/lifecycle.tsx";
import type { AdminSession, ListingWithCount } from "#types";
import { type ListingCommand, listingFormRoute } from "./listing-entity.ts";

const listingConfirmBase = {
  identifier: (listing: ListingWithCount) => listing.name,
  identifierLabel: confirmLabelOf(listingRecord.nameLabel),
  load: (_id: number) => getListingWithCount(_id),
};

/** Factory for listing toggle handlers (deactivate/reactivate) */
const listingToggleHandlers = (opts: {
  active: boolean;
  action: string;
  guardError?: (id: number) => Promise<string | null>;
  renderPage: (
    listing: ListingWithCount,
    session: AdminSession,
    error?: string,
  ) => string;
}) =>
  createConfirmedHandlers<ListingWithCount>({
    ...listingConfirmBase,
    actionLabel: `${opts.action}ion`,
    ...(opts.guardError && {
      guardError: async (_listing: ListingWithCount, id: number) =>
        await opts.guardError!(id),
    }),
    // The authoritative guards (the stored state and the orphaned-add-on
    // reachability) run inside the write's transaction (see onConfirm). The
    // framework skips its own POST-time check: the loaded row can be stale
    // by the time the write runs.
    guardInTx: true,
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

/** The error for a deactivation that orphans a child-scoped opt-in add-on.
 * The add-on then stays reachable only through its suppressed child. Null
 * when the deactivation is safe. Re-uses the shared reachability check.
 * Wired as the confirmation handler's `guardError`, not `preValidate`. The
 * deactivate GET renders the confirmation page with this error (200) instead
 * of looping by redirecting to itself. The POST still blocks the toggle. */
const deactivationOrphanError = (id: number): Promise<string | null> =>
  deactivationOrphanedAddOnError(new Set([id]));

export const listingDeactivate = listingToggleHandlers({
  action: "deactivate",
  active: false,
  guardError: deactivationOrphanError,
  renderPage: adminDeactivateListingPage,
});

export const listingReactivate = listingToggleHandlers({
  action: "reactivate",
  active: true,
  renderPage: adminReactivateListingPage,
});

/** Remove the listing inside the write transaction, so a concurrent change
 * cannot orphan an add-on. Answer through `removed` when the row is gone, or
 * through `refused` when the add-on guard says no. */
const deleteListingThen = async <T>(
  listing: ListingWithCount,
  _id: number,
  removed: () => T,
  refused: (refusal: string) => T,
): Promise<T> => {
  const refusal = await performListingDelete(listing);
  return refusal === null ? removed() : refused(refusal);
};

/** Confirmed-delete handlers for listings. The deactivate path's add-on
 * reachability guard also blocks a delete that orphans a child-scoped add-on.
 * The GET renders the delete confirmation page with the error (200). The POST
 * blocks before deleting. */
export const listingDelete = createConfirmedHandlers<ListingWithCount>({
  ...listingConfirmBase,
  guardError: (_listing, id) => listingDeleteError(id),
  // performListingDelete re-runs the guard inside the write transaction, so
  // the framework skips its own POST-time check.
  guardInTx: true,
  onConfirm: (listing, id) =>
    deleteListingThen(
      listing,
      id,
      () => undefined,
      (refusal) => errorRedirect(`/admin/listing/${id}/delete`, refusal),
    ),
  path: "/admin/listing/:id/delete",
  render: (listing, session, error) =>
    adminListingDeletePage(listing, session, error),
  successMessage: t("success.listing_deleted"),
  successRedirect: "/admin",
});

/** The delete route an operator reaches by skipping the confirmation form. */
const deleteListing: ListingCommand = (listing, id) =>
  deleteListingThen(
    listing,
    id,
    () => redirect("/admin", t("success.listing_deleted"), true),
    (refusal) => redirect(`/admin/listing/${id}`, refusal, false),
  );

const unverifiedListingDelete = listingFormRoute(
  formGuardAt("/admin/listing/:id/delete"),
  deleteListing,
);

export const handleAdminListingDelete: TypedRouteHandler<
  "POST /admin/listing/:id/delete"
> = (request, { id }) =>
  getSearchParam(request, "verify_identifier") !== "false"
    ? listingDelete.post(request, id)
    : unverifiedListingDelete(request, { id });
