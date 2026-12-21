/**
 * Admin JSON API routes — accessible via API key or cookie+CSRF.
 *
 * These endpoints expose admin operations as JSON for programmatic access.
 * Authentication is handled by withAuth which accepts either:
 *   - Bearer token (API key) — no CSRF needed
 *   - Session cookie + x-csrf-token header
 */

import { decryptAttendees } from "#db/attendees/pii.ts";
import { listingAttributeOptions } from "#db/attributes.ts";
import { categoryListingLinks } from "#db/categories.ts";
import { readPart } from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import { getListingWithAttendeesRaw } from "#db/listings/attendees.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { settingsRead } from "#db/settings/read.ts";
import { mapById, requiredMapValue } from "#fp";
import { attendeeStatusApiRoutes } from "#routes/admin/api-attendee-statuses.ts";
import { attributeApiRoutes } from "#routes/admin/api-attributes.ts";
import { categoryApiRoutes } from "#routes/admin/api-categories.ts";
import { externalSourceApiRoutes } from "#routes/admin/api-external-sources.ts";
import { groupApiRoutes } from "#routes/admin/api-groups.ts";
import { holidayApiRoutes } from "#routes/admin/api-holidays.ts";
import { imageApiRoutes } from "#routes/admin/api-images.ts";
import { questionApiRoutes } from "#routes/admin/api-questions.ts";
import { redirectApiRoutes } from "#routes/admin/api-redirects.ts";
import { reviewApiRoutes } from "#routes/admin/api-reviews.ts";
import { servicingApiRoutes } from "#routes/admin/api-servicing.ts";
import { settingsApiRoutes } from "#routes/admin/api-settings.ts";
import { sitePageApiRoutes } from "#routes/admin/api-site-pages.ts";
import { warehouseApiRoutes } from "#routes/admin/api-stock.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn, RouteParams } from "#routes/router.ts";
import { snakeCaseKeys } from "#shared/column-names.ts";
import { withoutKey } from "#shared/fp-records.ts";
import { itemLinkOptionsPart } from "#shared/item-links/options.ts";
import { toggleListingActive } from "#shared/listings-actions.ts";
import type {
  CreateListingBody,
  UpdateListingBody,
} from "#shared/records/listing-body.ts";
import {
  LISTING_WRITE_KEYS,
  type ListingInput,
} from "#shared/records/listing-fields.ts";
import { listingRecord } from "#shared/records/listings.ts";
import {
  siteFeatures,
  withoutHiddenKeys,
} from "#shared/records/write-access.ts";
import type {
  HydratedRows,
  SideEffectCall,
} from "#shared/rest/crud-api-types.ts";
import { apiEntityGate, withApiEntity } from "#shared/rest/crud-parsers.ts";
import { recordApi, recordJsonPolicy } from "#shared/rest/record-api.ts";
import { okResult, type Result } from "#shared/result.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { AdminListing, ListingWithCount } from "#types";
import { handleCreateAttendee, toApiAttendee } from "./api-attendees.ts";
import { handleUpdateAttendee } from "./api-attendees-update.ts";
import { bodyToCreateInput, bodyToUpdateInput } from "./api-listing-body.ts";
import {
  type PreparedListingJoins,
  persistListingJoins,
  prepareChildEdges,
  prepareListingJoins,
} from "./api-listing-joins.ts";
import { ADMIN_API_MOUNT } from "./api-mount.ts";

// DELETE /api/admin/listings/:listingId takes the shared DeleteBody the
// crud-parsers module exports.

// =============================================================================
// Custom routes (activate/deactivate, attendees)
// =============================================================================

const listingStaffPolicy = recordJsonPolicy(listingRecord.deleteDestination);

// The listing deactivate and reactivate routes are staff-only, the same
// audience the dashboard's lifecycle controls declare
// (areas-a-l.ts "listings": listingDelete, deactivate, reactivate).
const listingGate = apiEntityGate(
  getListingWithCount,
  "Listing",
  listingStaffPolicy,
);

/** Toggle listing active/inactive state */
const handleToggleActive = (
  request: Request,
  listingId: number,
  active: boolean,
): Promise<Response> =>
  listingGate(request, listingId, async (listing) => {
    const result = await toggleListingActive(listingId, listing, active);
    if ("missing" in result) return apiErrorResponse("Listing not found", 404);
    if ("noChange" in result) {
      return apiErrorResponse(
        `Listing is already ${active ? "active" : "deactivated"}`,
        409,
      );
    }
    if ("error" in result) return apiErrorResponse(result.error, 409);
    return jsonResponse({
      listing: await runWithPrimaryReads(() => toApiListing(result.updated)),
    });
  });

/** Strip the slug index from a listing row, producing the admin listing shape */
export const toAdminListing: (row: ListingWithCount) => AdminListing =
  withoutKey("slugIndex");

/** Batched join-table hydration for a set of listing rows, keyed by listing
 * id. One query per link table covers the whole list rather than one per row.
 * The single-row `hydrate` reuses it with a one-element list. */
/* jscpd:ignore-start -- unrelated batch lookup shape */
const hydrateListingJoins = async (
  rows: { id: number }[],
): Promise<HydratedRows> => {
  const ids = rows.map((row) => row.id);
  const [groupIdsByListing, optionIdsByListing, categoryIdsByListing] =
    await Promise.all([
      listingGroups.getIdsByKeys(ids),
      listingAttributeOptions.getIdsByKeys(ids),
      categoryListingLinks.categoryIdsByItems(ids),
    ]);
  /* jscpd:ignore-end */
  return mapById((row: (typeof rows)[number]) => ({
    attribute_option_ids: requiredMapValue(optionIdsByListing, row.id),
    category_ids: requiredMapValue(categoryIdsByListing, row.id),
    group_ids: listingGroups.idsFor(groupIdsByListing, row.id),
  }))(rows);
};

/** One listing as every admin endpoint answers with it: the stored fields,
 * plus the ids of its groups, plus its selected attribute options. */
const toApiListing = async (
  row: ListingWithCount,
): Promise<Record<string, unknown>> =>
  withoutHiddenKeys(LISTING_WRITE_KEYS, {
    ...snakeCaseKeys(toAdminListing(row)),
    ...(await hydrateListingJoins([row])).get(row.id),
  });

/** One of the listing's on/off routes: deactivate turns it off, reactivate
 * turns it back on. */
const toggleActiveRoute =
  (active: boolean) =>
  (request: Request, params: RouteParams): Promise<Response> =>
    handleToggleActive(request, params.listingId as number, active);

/** The listing's roster as JSON. One row per booking line, newest first.
 * Every line shows, including a quantity-0 placeholder, and a booking on
 * another listing never appears. Staff-only: the dashboard's roster tab is a
 * staff-only surface (listing-page.ts), and the answers carry decrypted
 * attendee PII. */
const handleListingAttendees: RouteHandlerFn = (request, { listingId }) =>
  withApiEntity(
    request,
    getListingWithAttendeesRaw,
    listingId as number,
    "Listing",
    async (result) =>
      jsonResponse({
        attendees: (
          await decryptAttendees(
            result.attendeesRaw,
            await requireRequestPrivateKey(),
          )
        ).map(toApiAttendee),
      }),
    listingStaffPolicy,
  );

/** The JSON write's join validation: the base joins come from the input. The
 *  child edges come from the body, validated against the parent before the row
 *  is written. */
const prepareApiListingJoins = async ({
  body,
  existing,
  input,
}: SideEffectCall<
  ListingInput,
  ListingWithCount,
  CreateListingBody,
  UpdateListingBody
>): Promise<Result<PreparedListingJoins>> => {
  const childEdges = await prepareChildEdges(
    body.child_listing_ids,
    input,
    existing,
  );
  if (!childEdges.ok) return childEdges;
  return okResult({
    ...prepareListingJoins(input),
    childEdges: childEdges.value,
  });
};

const listingApiRoutes = recordApi(listingRecord, {
  customHandlers: {
    attendees: handleListingAttendees,
    deactivate: toggleActiveRoute(false),
    reactivate: toggleActiveRoute(true),
  },
  hydrate: hydrateListingJoins,
  // The features tell a caller which listing keys this site takes.
  listExtras: (session) => ({
    admin_level: session.adminLevel,
    currency: settingsRead.currency,
    features: siteFeatures(),
  }),
  /** The dashboard's editor table is money-free (listing-table.tsx), so the
   *  editor's API answers hide the staff-only money totals too. The editor
   *  form also hides webhook_url and use_defaults. The write parser freezes
   *  both: the stored webhook receives attendee PII, and its URL can carry
   *  credentials or query tokens. Every answer leaves out the keys whose
   *  feature is off. */
  projectResponse: (full, session) => {
    const row = withoutHiddenKeys(LISTING_WRITE_KEYS, full);
    if (session.adminLevel !== "editor") return row;
    const {
      cost: _cost,
      income: _income,
      profit: _profit,
      use_defaults: _useDefaults,
      webhook_url: _webhookUrl,
      ...rest
    } = row;
    return rest;
  },
  sideEffect: {
    persist: persistListingJoins,
    validate: prepareApiListingJoins,
  },
  stripKeys: ["slug_index"],
  toCreateInput: bodyToCreateInput,
  toUpdateInput: bodyToUpdateInput,
});

const handleItemLinks: RouteHandlerFn = (request) =>
  withAuth(request, ADMIN_API_MOUNT, async (session) =>
    jsonResponse({
      "item-links": await readPart(itemLinkOptionsPart(session.adminLevel)),
    }),
  );

/* jscpd:ignore-start -- static route registry, not code */
export const adminApiRoutes = {
  ...attendeeStatusApiRoutes,
  "GET /api/admin/item-links": handleItemLinks,
  "POST /api/admin/attendees": handleCreateAttendee,
  "PUT /api/admin/attendees/:attendeeId": handleUpdateAttendee,
  ...attributeApiRoutes,
  ...categoryApiRoutes,
  ...externalSourceApiRoutes,
  ...holidayApiRoutes,
  ...groupApiRoutes,
  ...imageApiRoutes,
  ...questionApiRoutes,
  ...redirectApiRoutes,
  ...listingApiRoutes,
  ...reviewApiRoutes,
  ...servicingApiRoutes,
  ...settingsApiRoutes,
  ...warehouseApiRoutes,
  ...sitePageApiRoutes,
};
/* jscpd:ignore-end */
