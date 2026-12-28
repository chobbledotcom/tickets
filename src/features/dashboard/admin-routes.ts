import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import type { TypedRouteHandler } from "#features/router.ts";

/**
 * Admin dashboard route
 */

import {
  activityStatement,
  globalActivityReads,
  logActivity,
} from "#db/activity-log.ts";
import { pendingNotificationsPart } from "#db/attendees/notification-flags.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { newestAttendeesPart } from "#db/attendees/queries.ts";
import { getActiveListingStats } from "#db/attendees/stats.ts";
import {
  readPage,
  readPageWithStatement,
  whenPart,
} from "#db/fill-together.ts";
import { groupNamesPart } from "#db/groups.ts";
import { activeListingIdsQuery } from "#db/listing-ids.ts";
import { nonStandaloneChildIdsPart } from "#db/listing-parents.ts";
import { allListingsPart } from "#db/listings/records.ts";
import { allIdsQuery } from "#db/record-table.ts";
import type { IdFilter } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { settings } from "#db/settings.ts";
import type { SqlStatement } from "#db/sql.ts";
import {
  attendeeAndListingParts,
  csvResponse,
} from "#features/admin/actions.ts";
import { generateListingsCsv } from "#features/admin/listings-csv.ts";
import { returnPathFromQuery } from "#features/admin-auth/login-return.ts";
import { adminLoginPage } from "#features/admin-auth/login-templates.tsx";
import {
  type ListingAttributesById,
  selectedAttributesPart,
} from "#features/attributes/db.ts";
import {
  attributeFilterGroupsFor,
  filterByAttributes,
  selectedAttributeFiltersFromRequest,
} from "#features/attributes/filter.ts";
import { contentPage, formPost, withSession } from "#features/auth.ts";
import { flashForPage } from "#features/flash-for-page.ts";
import { groupMembersPart } from "#features/groups/filter.ts";
import { activeHolidaysPart } from "#features/holidays/db.ts";
import {
  htmlResponse,
  redirect,
  redirectResponse,
} from "#features/response.ts";
import {
  authPageAt,
  formPolicyAt,
  pageGuardRun,
} from "#features/route-gates.ts";
import { upcomingServicingPart } from "#features/servicing/db.ts";
import { mapNotNullish } from "#fp";
import { t } from "#i18n";
import { adminLandingPath } from "#shared/admin-pages.ts";
import { getFlash } from "#shared/flash-context.ts";
import { groupScopeOptions } from "#shared/ledger-scope.ts";
import {
  filterListingsByType,
  groupIdFromRequest,
  listingTypeFromRequest,
} from "#shared/listing-filter.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { groupMemberIds, sortListings } from "#shared/sort-listings.ts";
import { todayInTz } from "#shared/timezone.ts";
import { adminGlobalActivityLogPage } from "#templates/admin/activity-log.tsx";
import type { ListingAttributeFilterView } from "#templates/admin/listing-attribute-filters.ts";
import type { AdminSession, ListingWithCount } from "#types";
import { adminDashboardPage, adminListingsPage } from "./templates.tsx";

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

const dashboardListingParts = (listingIds: IdFilter) => ({
  attributes: whenPart(
    settingsRead.features.attributes,
    () => selectedAttributesPart("listing", listingIds),
    new Map(),
  ),
  holidays: activeHolidaysPart(),
  listings: allListingsPart(),
});

const fullDashboard = async (
  session: AdminSession,
  request: Request,
): Promise<Response> => {
  const { error: imageError, success: successMessage } = getFlash();
  const privateKey = await requireRequestPrivateKey();
  const features = settingsRead.features;
  const { attributes, holidays, listings, newest, pending, upcoming } =
    await readPage({
      ...dashboardListingParts(activeListingIdsQuery()),
      newest: newestAttendeesPart(NEWEST_ATTENDEES_LIMIT),
      pending: pendingNotificationsPart(),
      upcoming: whenPart(
        features.servicing,
        () => upcomingServicingPart(privateKey, todayInTz(settings.timezone)),
        [],
      ),
    });
  const activeIds = features.attributes
    ? mapNotNullish((listing: ListingWithCount) =>
        listing.active ? listing.id : null,
      )(listings)
    : [];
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
    async (session) => {
      // Restricted roles have no dashboard. Their landing path is their only
      // page (agents), a page without the dashboard's financials (editors),
      // or the doors list (scanner users). The landing map decides who
      // redirects.
      if (adminLandingPath(session.adminLevel) !== "/admin") {
        return redirectResponse(adminLandingPath(session.adminLevel));
      }
      return fullDashboard(session, request);
    },
    () => loginResponse(request),
  );

/** The attribute filters span the full catalogue, even for one group.
 * Only the page needs the sale rules for the multi-booking builder. */
const listingIndex = async (
  request: Request,
  forPage: boolean,
  writeStatement?: SqlStatement,
) => {
  const attributesOn = settingsRead.features.attributes;
  const parts = {
    ...dashboardListingParts(allIdsQuery(tables.listings)),
    members: groupMembersPart(new URL(request.url).searchParams),
    names: groupNamesPart(),
    unbookableIds: whenPart(
      forPage,
      () => nonStandaloneChildIdsPart("all"),
      new Set<number>(),
    ),
  };
  const {
    attributes,
    holidays,
    listings: all,
    names,
    unbookableIds,
  } = writeStatement
    ? await readPageWithStatement(parts, writeStatement)
    : await readPage(parts);
  const ids = forPage || attributesOn ? all.map((listing) => listing.id) : [];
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
const handleAdminListingsGet: TypedRouteHandler<"GET /admin/listings"> =
  contentPage(async (session, request) => {
    const { attributeContext, groupId, groups, shownListings, unbookableIds } =
      await listingIndex(request, true);
    return adminListingsPage(
      shownListings,
      session,
      session.adminLevel === "editor"
        ? undefined
        : settings.listingColumnLayout,
      attributeContext,
      unbookableIds,
      { activeGroupId: groupId, groups },
    );
  });

/** Exports every listing, filtered by the same ?type= category and attribute
 * filters the listings views use. The attribute filter context loads from the
 * full listing set, before the type filter narrows it. An attribute that only
 * exists on a different listing type is then still recognised by
 * selectedAttributeFiltersFromRequest rather than silently dropped. */
const handleListingsCsvExport: TypedRouteHandler<"GET /admin/listings/csv"> = (
  request,
) =>
  pageGuardRun("/admin/listings/csv", request, async () => {
    const type = listingTypeFromRequest(request);
    const suffix = type === "all" ? "" : `_${type}`;
    const label = `Listings CSV exported${type === "all" ? "" : ` (type: ${type})`}`;
    const hasGroup = new URL(request.url).searchParams.has("group");
    const {
      attributeContext: { activeAttributeFilters, attributesByListing },
      groupId,
      names: groupNames,
      shownListings: inGroupListings,
    } = await listingIndex(
      request,
      false,
      hasGroup ? undefined : await activityStatement({ message: label }),
    );
    const filteredListings = filterByAttributes(
      activeAttributeFilters,
      attributesByListing,
    )(filterListingsByType(type)(inGroupListings));
    const csv = generateListingsCsv(filteredListings, settings.timezone);
    if (groupId !== null) {
      await logActivity(`${label} (group: ${groupNames.get(groupId)})`);
    } else if (hasGroup) {
      await logActivity(label);
    }
    return csvResponse(csv, `listings${suffix}.csv`);
  });

const LOG_DISPLAY_LIMIT = 200;

const handleAdminLog: TypedRouteHandler<"GET /admin/log"> = authPageAt(
  "/admin/log",
)(async (session) => {
  const { activity, attendeeIds, listingIds } =
    globalActivityReads(LOG_DISPLAY_LIMIT);
  const { activity: log, ...refs } = await readPage({
    activity,
    ...attendeeAndListingParts(attendeeIds, listingIds),
  });
  return adminGlobalActivityLogPage(log.entries, log.hasNext, session, refs);
});

/** The owner chose "Got it": store the welcome flag as off for the site, so no
 *  later login shows the message again. Owner-only, with the form CSRF check
 *  in `formPost`. */
const handleWelcomeDismiss = formPost(formPolicyAt("/admin/welcome/dismiss"))(
  async () => {
    await settings.update.welcomeEnabled(false);
    return redirect("/admin", t("admin.dashboard.welcome.dismissed"), true);
  },
);

export const adminHandlers = defineAdminRoutes({
  "GET /admin": handleAdminGet,
  "GET /admin/listings": handleAdminListingsGet,
  "GET /admin/listings/csv": handleListingsCsvExport,
  "GET /admin/log": handleAdminLog,
  "POST /admin/welcome/dismiss": handleWelcomeDismiss,
});
