import { identity, mapById, requiredMapValue } from "#fp";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import type { TypedRouteHandler } from "#routes/router.ts";

/**
 * The group-wide actions the group page's Actions tab links to.
 *
 * Each action has its own form page and handler. "Duplicate Group" creates a
 * new group and clones every listing into it. The clone applies a shared
 * find/replace on the listing name and a date shift derived from two reference
 * dates. "Deactivate Group" and "Reactivate Group" flip every member listing.
 */

import { logActivity } from "#db/activity-log.ts";
import { listingAttributeOptions } from "#db/attributes.ts";
import { categoryGroupLinks, categoryListingLinks } from "#db/categories.ts";
import {
  executeBatch,
  executeBatchWithResults,
  insertedRowId,
  withTransaction,
} from "#db/client.ts";
import { cloneGroupMembershipStatement } from "#db/groups/statements.ts";
import { groupListings } from "#db/groups/table.ts";
import {
  getGroupPackagePrices,
  getListingsByGroupId,
  setGroupListingsActive,
} from "#db/groups.ts";
import { syncListingPricesForIds } from "#db/listing-price-sync.ts";
import {
  dayCountPriceStatements,
  getGroupDayPrices,
  groupDayPriceStatements,
  groupFlatPriceStatements,
} from "#db/listing-prices.ts";
import {
  getStoredListingsWithCountsByIds,
  newListingValues,
} from "#db/listings/records.ts";
import { isNameTakenAnywhere } from "#db/name-registry.ts";
import { records } from "#db/record-table.ts";
import { freshSlugs } from "#db/slug-registry.ts";
import { t } from "#i18n";
import { createVerifiedFormRoute } from "#routes/admin/confirmation.ts";
import { loadGroupContext } from "#routes/admin/group-form-post.ts";
import { groupConfirmBase } from "#routes/admin/group-listing-forms.ts";
import { withGroup } from "#routes/admin/groups.ts";
import { formPolicyFor, pageGuardFor } from "#routes/auth.ts";
import { errorRedirect, htmlResponse, redirect } from "#routes/response.ts";
import { deactivationOrphanedAddOnError } from "#shared/add-on-reachability.ts";
import { adminDestination, adminPath } from "#shared/admin-surface.ts";
import { createAuthedFormRoute } from "#shared/app-forms.ts";
import {
  applyNameReplacement,
  computeDayOffset,
  shiftUtcIsoByDays,
} from "#shared/bulk-replace.ts";
import { xCount } from "#shared/count-text.ts";
import { getFlash } from "#shared/flash-context.ts";
import { matchKey } from "#shared/keys.ts";
import { buildDuplicateListingInput } from "#shared/listings-actions.ts";
import { sitePlanMemberError } from "#shared/package-membership.ts";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { itemAt } from "#shared/required-value.ts";
import {
  fieldsTooLongErrorOrNull,
  NAME_FIELD,
} from "#shared/rest/field-caps.ts";
import { writeRefusal } from "#shared/rest/record-command.ts";
import type { Refused } from "#shared/rest/record-contract.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { sortListings } from "#shared/sort-listings.ts";
import {
  adminDeactivateGroupPage,
  adminDuplicateGroupPage,
  adminReactivateGroupPage,
} from "#templates/admin/group-actions.tsx";
import { getDuplicateGroupForm } from "#templates/fields/group.ts";
import type { AdminSession, Group, ListingWithCount } from "#types";
import { remapDuplicatedGroupEdges } from "./listings-parents.ts";

/** A GET handler for a group action page. The group id is its only param. */
type GroupActionGet = TypedRouteHandler<`GET /admin/groups/:id/${string}`>;

/** The three group action routes this module serves. Each names what its own
 *  form page and POST handler do. A page, its guard, and its form action then
 *  read the address from the same declaration. */
type GroupActionDestination =
  | "groupDeactivate"
  | "groupDuplicate"
  | "groupReactivate";

const groupListingsPage =
  (
    destination: GroupActionDestination,
    render: (
      group: Group,
      listings: ListingWithCount[],
      session: AdminSession,
      error?: string,
    ) => string,
  ): GroupActionGet =>
  (request, { id }) =>
    pageGuardFor(adminDestination(destination))(request, (session) =>
      withGroup(id)(async (group) => {
        const listings = sortListings(await getListingsByGroupId(group.id), []);
        const flash = getFlash();
        return htmlResponse(render(group, listings, session, flash.error));
      }),
    );

const handleDuplicateGroupGet = groupListingsPage(
  "groupDuplicate",
  adminDuplicateGroupPage,
);

const handleDeactivateGroupGet = groupListingsPage(
  "groupDeactivate",
  adminDeactivateGroupPage,
);

const handleReactivateGroupGet = groupListingsPage(
  "groupReactivate",
  adminReactivateGroupPage,
);

const groupTogglePost = (opts: {
  action: "deactivate" | "reactivate";
  active: boolean;
  destination: "groupDeactivate" | "groupReactivate";
}) => {
  const pageUrl = (group: Group) =>
    adminPath(opts.destination, { id: group.id });
  return createVerifiedFormRoute<{ id: number }, Group>({
    actionLabel: `${opts.action}ion`,
    auth: formPolicyFor(adminDestination(opts.destination)),
    ...groupConfirmBase(pageUrl),
    onConfirm: async ({ context: group }) => {
      // A bulk DEACTIVATE marks every group member inactive at once, which can
      // orphan a child-scoped opt-in add-on rescued only by those members'
      // pages. The guard reads through the write transaction, so the second of
      // two page-removing writes sees the first and is refused. Reactivation
      // can only add pages.
      const outcome = await withTransaction(async (tx) => {
        const refusal = opts.active
          ? null
          : await deactivationOrphanedAddOnError(
              new Set(await groupListings.getIds(group.id, tx)),
              tx,
            );
        return refusal === null
          ? {
              affected: await setGroupListingsActive(group.id, opts.active, tx),
            }
          : { refusal };
      });
      if ("refusal" in outcome) {
        return errorRedirect(pageUrl(group), outcome.refusal, undefined, 409);
      }
      const { affected } = outcome;
      await logActivity(
        `Group '${group.name}' ${opts.action}d (${xCount(affected)} listings)`,
      );
      return redirect(
        adminPath("group", { id: group.id }),
        t(
          opts.active
            ? "group_actions.group_reactivated"
            : "group_actions.group_deactivated",
          { count: xCount(affected) },
        ),
        true,
      );
    },
  });
};

const handleDeactivateGroupPost = groupTogglePost({
  action: "deactivate",
  active: false,
  destination: "groupDeactivate",
});

const handleReactivateGroupPost = groupTogglePost({
  action: "reactivate",
  active: true,
  destination: "groupReactivate",
});

/** The first generated name that breaks the cross-entity name invariant. The
 * name belongs to the new group or one of the clones and is already used by
 * another listing/group or duplicated within this batch. Returns null when
 * every name is unique. The batch insert below bypasses the create-path
 * validators, so the rules the form/API enforce are re-checked here. A blank
 * find/replace otherwise clones names verbatim and later makes name-based
 * catalog imports ambiguous. */
const firstDuplicateNameError = async (
  newGroupName: string,
  cloneInputs: readonly { input: ListingInput }[],
): Promise<Refused | null> => {
  const entries = [
    newGroupName,
    ...cloneInputs.map(({ input }) => input.name),
  ].map((name, index) => ({ index, key: matchKey(name), name }));
  const firstIndexByKey = new Map(
    entries.map(({ index, key }) => [key, index] as const).toReversed(),
  );
  for (const { index, key, name } of entries) {
    // The length rule is re-checked for the same reason as the uniqueness
    // rule: the batch insert bypasses the validators the form and API run.
    // One over-long clone name breaks Square checkouts like any other.
    const lengthError = fieldsTooLongErrorOrNull([NAME_FIELD], { name });
    if (lengthError) return writeRefusal(lengthError);
    if (requiredMapValue(firstIndexByKey, key) < index) {
      return writeRefusal(
        t("fields.validation.duplicate_clone_names", { name }),
      );
    }
    if (await isNameTakenAnywhere(name)) {
      return writeRefusal(
        t("fields.validation.clone_name_taken", { name }),
        409,
      );
    }
  }
  return null;
};

const handleDuplicateGroupPost = createAuthedFormRoute({
  auth: formPolicyFor(adminDestination("groupDuplicate")),
  errorRedirect: ({ context: group }) =>
    adminPath("groupDuplicate", { id: group.id }),
  form: getDuplicateGroupForm,
  loadContext: loadGroupContext,
  onValid: async ({
    context: group,
    values: { dateFind, dateReplace, nameFind, nameReplace, newName },
  }) => {
    const formUrl = adminPath("groupDuplicate", { id: group.id });
    const dayOffset = computeDayOffset(dateFind, dateReplace);

    const listings = await getListingsByGroupId(group.id);
    const storedById = mapById(identity<ListingWithCount>)(
      await getStoredListingsWithCountsByIds(
        listings.map((listing) => listing.id),
      ),
    );
    const slugs = await freshSlugs(listings.length + 1);
    const { slug, slugIndex } = itemAt(slugs, 0, "Group slug missing");
    // A copy inherits stored fields, not the defaults in the displayed row.
    const cloneInputs = listings.map((listing, index) => {
      const stored = requiredMapValue(storedById, listing.id);
      return {
        input: buildDuplicateListingInput(stored, {
          ...itemAt(slugs, index + 1, "Listing slug missing"),
          closesAt: shiftUtcIsoByDays(stored.closesAt ?? "", dayOffset),
          date: shiftUtcIsoByDays(stored.date, dayOffset),
          name: applyNameReplacement(stored.name, nameFind, nameReplace),
        }),
        sourceId: listing.id,
      };
    });
    const unnamed = cloneInputs.find(({ input }) => !input.name.trim());
    if (unnamed) {
      const source = requiredMapValue(storedById, unnamed.sourceId);
      return errorRedirect(
        formUrl,
        t("group_actions.blank_copy_name", { name: source.name }),
      );
    }
    const nameError = await firstDuplicateNameError(newName, cloneInputs);
    if (nameError) return pageFailureResponse(nameError, formUrl);
    // The clone batch bypasses the membership validators, so refuse the whole
    // duplication here. A clone of a built-site plan lands inside the new
    // group, a row no save path can create.
    const sitePlanClone = cloneInputs.find(
      ({ input }) => input.assignBuiltSite,
    );
    if (sitePlanClone) {
      return errorRedirect(
        formUrl,
        sitePlanMemberError(sitePlanClone.input.name),
        undefined,
        409,
      );
    }

    const memberBySource = new Map(
      (await getGroupPackagePrices(group.id)).map((row) => [
        row.listingId,
        row,
      ]),
    );

    // Memberships use the new slugs because their statement runs before the
    // batch returns the ids of the group and its copies.
    const groupInsert = await records.groups.insertStatement({
      description: group.description,
      hidden: group.hidden,
      hidePackageListings: group.hidePackageListings,
      isPackage: group.isPackage,
      maxAttendees: group.maxAttendees,
      name: newName,
      scanChecksInAllListings: group.scanChecksInAllListings,
      showHiddenListings: group.showHiddenListings,
      slug,
      slugIndex,
      termsAndConditions: group.termsAndConditions,
    });
    const cloneInserts = await Promise.all(
      cloneInputs.map(({ input }) =>
        records.listings.insertStatement(newListingValues(input)),
      ),
    );
    const membershipInserts = cloneInputs.map(({ sourceId, input }) => {
      // Every clone was just read as a member of the source group, so it always
      // has a group_listings row whose quantity the clone copies. The flat price
      // override lives in listing_prices and is rewritten to the new group below.
      const source = requiredMapValue(memberBySource, sourceId);
      return cloneGroupMembershipStatement({
        groupSlugIndex: slugIndex,
        listingSlugIndex: input.slugIndex,
        quantity: source.quantity,
      });
    });
    const results = await executeBatchWithResults([
      groupInsert,
      ...cloneInserts,
      ...membershipInserts,
    ]);
    const newGroupId = insertedRowId(results[0]);
    const idMap = new Map(
      cloneInputs.map(({ sourceId }, index) => [
        sourceId,
        insertedRowId(itemAt(results, index + 1, "Listing insert missing")),
      ]),
    );
    // The batch bypasses createListing, so write the base prices here.
    await syncListingPricesForIds([...idMap.values()]);
    // The clones' own per-day-count prices are no longer a column, so the raw
    // insert did not carry them. Write each clone's day_count rows from the day
    // prices its duplicate input carried over from the source.
    if (cloneInputs.length > 0) {
      await executeBatch(
        cloneInputs.flatMap(({ sourceId, input }) =>
          dayCountPriceStatements(
            requiredMapValue(idMap, sourceId),
            input.dayPrices,
          ),
        ),
      );
    }
    // The members' package price overrides cannot be batch-copied like the
    // quantity: their `group`/`group_day` price_ids embed the group id. The
    // new group's id only exists after the batch. Rewrite them here, keyed to
    // the NEW group and each source member's clone.
    const sourceDayPrices = await getGroupDayPrices(group.id);
    await executeBatch([
      ...groupFlatPriceStatements(
        newGroupId,
        [...memberBySource].map(([sourceId, row]) => ({
          listingId: requiredMapValue(idMap, sourceId),
          price: row.packagePrice,
        })),
      ),
      ...groupDayPriceStatements(
        newGroupId,
        [...sourceDayPrices].map(([sourceId, byDay]) => ({
          dayPrices: Object.fromEntries(byDay),
          listingId: requiredMapValue(idMap, sourceId),
        })),
      ),
    ]);
    await executeBatch([
      categoryGroupLinks.copyItemCategoriesStatement(group.id, newGroupId),
      ...cloneInputs.flatMap(({ sourceId }) => {
        const cloneId = requiredMapValue(idMap, sourceId);
        return [
          categoryListingLinks.copyItemCategoriesStatement(sourceId, cloneId),
          listingAttributeOptions.copyLinksStatement(sourceId, cloneId),
        ];
      }),
    ]);

    // The copy remains even when the new group cannot keep a child link.
    const edgeErrors = await remapDuplicatedGroupEdges(idMap);

    await logActivity(
      `Group '${group.name}' duplicated to '${newName}' with ${xCount(listings.length)} listings`,
    );

    const success = `Duplicated '${group.name}' to '${newName}' (${xCount(listings.length)} listings)`;
    if (edgeErrors.length > 0) {
      return redirect(
        `/admin/groups/${newGroupId}`,
        t("listings_table.group_duplicate_children_dropped", {
          reason: edgeErrors.join("; "),
          success,
        }),
        false,
        { status: 409 },
      );
    }
    return redirect(`/admin/groups/${newGroupId}`, success, true);
  },
});

export const adminHandlers = defineAdminRoutes({
  "GET /admin/groups/:id/deactivate": handleDeactivateGroupGet,
  "GET /admin/groups/:id/duplicate": handleDuplicateGroupGet,
  "GET /admin/groups/:id/reactivate": handleReactivateGroupGet,
  "POST /admin/groups/:id/deactivate": handleDeactivateGroupPost,
  "POST /admin/groups/:id/duplicate": handleDuplicateGroupPost,
  "POST /admin/groups/:id/reactivate": handleReactivateGroupPost,
});
