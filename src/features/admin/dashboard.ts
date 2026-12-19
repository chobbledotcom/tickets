import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import type { TypedRouteHandler } from "#routes/router.ts";

/**
 * Admin dashboard route
 */

import {
  type ActivityLogEntry,
  getAllActivityLog,
  logActivity,
} from "#db/activity-log.ts";
import { pendingNotificationsPart } from "#db/attendees/notification-flags.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { newestAttendeesPart } from "#db/attendees/queries.ts";
import { upcomingServicingPart } from "#db/attendees/servicing.ts";
import { getActiveListingStats } from "#db/attendees/stats.ts";
import {
  type ListingAttributesById,
  listingAttributes,
} from "#db/attributes.ts";
import { pageRows, readPage } from "#db/fill-together.ts";
import { groupNamesPart } from "#db/groups.ts";
import { activeHolidaysPart } from "#db/holidays.ts";
import { nonStandaloneChildIdsPart } from "#db/listing-parents.ts";
import { getAllListings } from "#db/listings/records.ts";
import { settings } from "#db/settings.ts";
import { compact, mapNotNullish, unique } from "#fp";
import { t } from "#i18n";
import {
  attendeeAndListingParts,
  csvResponse,
  listingsAndPrivateKey,
} from "#routes/admin/actions.ts";
import { generateListingsCsv } from "#routes/admin/listings-csv.ts";
import { returnPathFromQuery } from "#routes/admin/login-return.ts";
import { formPost, pageGuardFor, withSession } from "#routes/auth.ts";
import { flashForPage } from "#routes/flash-for-page.ts";
import { htmlResponse, redirect, redirectResponse } from "#routes/response.ts";
import { guardedDestinationRoutes } from "#routes/route-gates.ts";
import type { SiteFeatures } from "#shared/admin-features.ts";
import { adminLandingPathOrNull } from "#shared/admin-pages.ts";
import {
  attributeFilterGroupsFor,
  filterByAttributes,
  selectedAttributeFiltersFromRequest,
} from "#shared/attribute-filter.ts";
import { getFlash } from "#shared/flash-context.ts";
import { groupScopeOptions } from "#shared/ledger-scope.ts";
import {
  filterListingsByType,
  groupIdFromRequest,
  listingTypeFromRequest,
} from "#shared/listing-filter.ts";
import { adminSurfaceContext, siteFeatures } from "#shared/site-features.ts";
import { groupMemberIds, sortListings } from "#shared/sort-listings.ts";
import { todayInTz } from "#shared/timezone.ts";
import {
  type ActivityLogRefs,
  adminGlobalActivityLogPage,
} from "#templates/admin/activity-log.tsx";
import {
  adminDashboardPage,
  adminListingsPage,
} from "#templates/admin/dashboard.tsx";
import {
  emptyAttributeFilterView,
  type ListingAttributeFilterView,
} from "#templates/admin/listing-attribute-filters.ts";
import {
  adminLoginPage,
  agentAccessPausedPage,
} from "#templates/admin/login.tsx";
import type { AdminSession, ListingWithCount } from "#types";

export const loginResponse = async (
  request: Request,
  status = 200,
): Promise<Response> => {
  // success (for example, "Logged out") is rendered by the Layout backstop
  // from context.
  const flash = await flashForPage(request);
  return htmlResponse(
    adminLoginPage(flash.error, returnPathFromQuery(request)),
    status,
  );
};

const NEWEST_ATTENDEES_LIMIT = 10;

const listingAttributeFilterContext = (
  request: Request,
  ids: number[],
  attributesByListing: ListingAttributesById,
): ListingAttributeFilterView => {
  if (attributesByListing.size === 0) return emptyAttributeFilterView();
  const attributeFilters = attributeFilterGroupsFor(ids, attributesByListing);
  return {
    activeAttributeFilters: selectedAttributeFiltersFromRequest(
      request,
      attributeFilters,
    ),
    attributeFilters,
    attributesByListing,
  };
};

const keepListingsInGroup = (
  listings: readonly ListingWithCount[],
  memberIds: ReadonlySet<number>,
): ListingWithCount[] =>
  listings.filter((listing) => memberIds.has(listing.id));

const fullDashboard = async (
  session: AdminSession,
  request: Request,
  features: SiteFeatures,
): Promise<Response> => {
  const { error: imageError, success: successMessage } = getFlash();
  const [listings, privateKey] = await listingsAndPrivateKey();
  const activeIds = features.attributes
    ? mapNotNullish((listing: ListingWithCount) =>
        listing.active ? listing.id : null,
      )(listings)
    : [];
  const { attributes, holidays, newest, pending, upcoming } = await readPage({
    attributes: listingAttributes(activeIds),
    holidays: activeHolidaysPart(),
    newest: newestAttendeesPart(NEWEST_ATTENDEES_LIMIT),
    pending: pendingNotificationsPart(),
    upcoming: features.servicing
      ? upcomingServicingPart(privateKey, todayInTz(settings.timezone))
      : pageRows<never>(null),
  });
  const sortedListings = sortListings(listings, holidays);
  return htmlResponse(
    adminDashboardPage(
      sortedListings,
      session,
      imageError,
      await decryptAttendees(newest, privateKey),
      successMessage,
      getActiveListingStats(sortedListings),
      settings.listingColumnLayout,
      listingTypeFromRequest(request),
      holidays,
      upcoming,
      listingAttributeFilterContext(request, activeIds, attributes),
      // The welcome steps are the owner's alone. Managers share the page
      // without them.
      session.adminLevel === "owner" && settings.welcomeEnabled,
      pending,
    ),
  );
};

const handleAdminGet = (request: Request): Promise<Response> =>
  withSession(
    request,
    (session) => {
      const surface = adminSurfaceContext(session.adminLevel);
      const landing = adminLandingPathOrNull(surface);
      if (landing === null) return htmlResponse(agentAccessPausedPage(session));
      if (landing !== "/admin") return redirectResponse(landing);
      return fullDashboard(session, request, surface.features);
    },
    () => loginResponse(request),
  );

/** The attribute filters span the full catalogue, even for one group.
 * Only the page needs the sale rules for the multi-booking builder. */
const listingIndex = async (request: Request, forPage: boolean) => {
  const all = await getAllListings();
  const attributesOn = siteFeatures().attributes;
  const ids = forPage || attributesOn ? all.map((listing) => listing.id) : [];
  const { attributes, holidays, names, unbookableIds } = await readPage({
    attributes: listingAttributes(attributesOn ? ids : []),
    holidays: activeHolidaysPart(),
    names: groupNamesPart(),
    unbookableIds: nonStandaloneChildIdsPart(forPage ? ids : []),
  });
  const groups = groupScopeOptions(names);
  const groupId = groupIdFromRequest(request, groups);
  const listings = sortListings(all, holidays);
  const memberIds = groupId === null ? null : await groupMemberIds(groupId);
  return {
    attributeContext: listingAttributeFilterContext(request, ids, attributes),
    groupId,
    groups,
    names,
    shownListings:
      memberIds === null ? listings : keepListingsInGroup(listings, memberIds),
    unbookableIds,
  };
};

/** Editors land on this page, so it is gated to content roles (staff +
 * editor). The template renders role-aware columns and links, so editors see
 * no financials or forbidden detail links. */
const renderAdminListings = async (
  session: Parameters<typeof adminListingsPage>[1],
  request: Request,
) => {
  const { attributeContext, groupId, groups, shownListings, unbookableIds } =
    await listingIndex(request, true);
  return adminListingsPage(
    shownListings,
    session,
    session.adminLevel === "editor" ? undefined : settings.listingColumnLayout,
    attributeContext,
    unbookableIds,
    { activeGroupId: groupId, groups },
  );
};

/** Exports every listing, filtered by the same ?type= category and attribute
 * filters the listings views use. The attribute filter context loads from the
 * full listing set, before the type filter narrows it. An attribute that only
 * exists on a different listing type is then still recognised by
 * selectedAttributeFiltersFromRequest rather than silently dropped. */
const handleListingsCsvExport: TypedRouteHandler<"GET /admin/listings/csv"> = (
  request,
) =>
  pageGuardRun("/admin/listings/csv", request, async () => {
    const {
      attributeContext: { activeAttributeFilters, attributesByListing },
      groupId,
      names: groupNames,
      shownListings: inGroupListings,
    } = await listingIndex(request, false);
    const type = listingTypeFromRequest(request);
    const filteredListings = filterByAttributes(
      activeAttributeFilters,
      attributesByListing,
    )(filterListingsByType(type)(inGroupListings));
    const csv = generateListingsCsv(filteredListings, settings.timezone);
    const suffix = type === "all" ? "" : `_${type}`;
    await logActivity(
      `Listings CSV exported${type === "all" ? "" : ` (type: ${type})`}${
        groupId === null ? "" : ` (group: ${groupNames.get(groupId)})`
      }`,
    );
    return csvResponse(csv, `listings${suffix}.csv`);
  });

const LOG_DISPLAY_LIMIT = 200;

/**
 * Resolve the attendee and listing display names referenced by a batch of log
 * entries. The global log then shows each entry's attendee and listing as a
 * link. Both are bounded id → name lookups over only the ids the entries
 * reference. Attendee names are decrypted with the current request's private
 * key. Listing names come from the listings table. The page never scans whole
 * tables to label a few rows. An attendee deleted since then has no entry
 * here. Its log rows keep the id but render without a link.
 */
/** The distinct ids one field of the entries carries, missing ones left out. */
const idsOf = (
  entries: readonly ActivityLogEntry[],
  field: (entry: ActivityLogEntry) => number | null,
): number[] => unique(compact(entries.map(field)));

const loadActivityLogRefs = (
  entries: ActivityLogEntry[],
): Promise<ActivityLogRefs> =>
  readPage(
    attendeeAndListingParts(
      idsOf(entries, (entry) => entry.attendeeId),
      idsOf(entries, (entry) => entry.listingId),
    ),
  );

const renderAdminLog = async (
  session: Parameters<typeof adminGlobalActivityLogPage>[2],
) => {
  const entries = await getAllActivityLog(LOG_DISPLAY_LIMIT + 1);
  const truncated = entries.length > LOG_DISPLAY_LIMIT;
  const displayEntries = entries.slice(0, LOG_DISPLAY_LIMIT);
  const refs = await loadActivityLogRefs(displayEntries);
  return adminGlobalActivityLogPage(displayEntries, truncated, session, refs);
};

export const adminHandlers = defineAdminRoutes({
  "GET /admin": handleAdminGet,
  "GET /admin/listings/csv": handleListingsCsvExport,
  ...guardedDestinationRoutes({
    listings: { get: ({ page }) => page(renderAdminListings) },
    log: { get: ({ page }) => page(renderAdminLog) },
    /** The owner chose "Got it": store the welcome flag as off for the site, so no
     *  later login shows the message again. Owner-only, with the form CSRF check
     *  in `formPost`. */
    welcomeDismiss: {
      post: ({ formPolicy }) =>
        formPost(formPolicy)(async () => {
          await settings.update.welcomeEnabled(false);
          return redirect(
            "/admin",
            t("admin.dashboard.welcome.dismissed"),
            true,
          );
        }),
    },
  }),
});
