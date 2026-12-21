/**
 * The listing-side bundle checks: the shared listing validator for each
 * planned listing, and the parent-edge rules each named parent must pass.
 */

import { getListingsByGroupIds } from "#db/groups.ts";
import { mapNotNullish, unique } from "#fp";
import { t } from "#i18n";
import type { ListingBody } from "#shared/catalog-transfer/schema.ts";
import { matchKey } from "#shared/keys.ts";
import { dayPriceFieldsFromInput } from "#shared/listing-edge.ts";
import {
  childAddOnError,
  edgeFieldError,
} from "#shared/listing-parents-rules.ts";
import { validateListingInput } from "#shared/listings-actions.ts";
import {
  packageChildEdgeError,
  sitePlanMemberError,
} from "#shared/package-membership.ts";
import { LISTING_FIELDS } from "#shared/records/listing-fields.ts";
import { closedFieldsFor } from "#shared/records/write-access.ts";
import { requiredMapValueWithMessage } from "#shared/required-map-value.ts";
import { requireValue } from "#shared/required-value.ts";
import { closedFieldErrorOrNull } from "#shared/rest/field-specs.ts";
import type { AdminLevel, ListingWithCount } from "#types";
import type { FailureCollector } from "./bundle-names.ts";
import {
  type BundleRef,
  edgeListingOfPlan,
  edgeListingOfRow,
  type ListingPlan,
  type PlannedEdge,
  packageMemberRefusals,
  siteGroupIdsOfPairs,
} from "./bundle-plan.ts";
import { refsOf, resolvedReference, siteIdsOf } from "./bundle-refs.ts";
import {
  groupOptIns,
  groupViewOf,
  type MembershipPairs,
  siteListingOf,
  type ValidationContext,
} from "./bundle-site.ts";
import { listingDataToInput } from "./import-listing.ts";

/** The plan for every listing item, with the listing validator the form and
 * the single import share. The group-sibling read is hoisted out of the loop,
 * so a 60-listing document stays under the N+1 read guard. */
export const validateListings = async (
  context: ValidationContext,
  pairs: MembershipPairs,
  adminLevel: AdminLevel | undefined,
  fail: FailureCollector,
): Promise<ListingPlan[]> => {
  const siblingsByGroup = await getListingsByGroupIds(context.siteGroupIds);
  const closed = closedFieldsFor(LISTING_FIELDS, adminLevel);
  const entries = [...context.listingRefs].map(([body, refs]) => ({
    body,
    plan: {
      input: listingDataToInput(body.listing, "", "", siteIdsOf(refs.groups)),
      parentKeys: body.parents.map(matchKey),
    },
    refs,
  }));
  for (const { body, plan, refs } of entries) {
    const item = body.listing.name;
    if (fail.hasFailed(item)) continue;
    const fields = Object.keys(body.listing);
    const fieldError = closedFieldErrorOrNull(closed, fields);
    if (fieldError !== null) {
      const restricted = fields.some((key) => {
        const reason = closed.get(key);
        return (
          reason === "editor" || reason === "nonOwner" || reason === "demo"
        );
      });
      fail.failItem(item, fieldError, restricted ? 403 : undefined);
    }
    fail.failIf(
      item,
      await validateListingInput(plan.input, undefined, { siblingsByGroup }),
    );
    // A group that holds a stored built-site plan can only lose members.
    // The single import refuses this join inside its write transaction.
    fail.failIf(
      item,
      storedPlanJoinError(siteIdsOf(refs.groups), siblingsByGroup),
    );
    checkSitePackageJoins(context, pairs, plan.input, item, fail);
  }
  return entries.map(({ plan }) => plan);
};

/** The refusal for a join into a site group that holds a stored built-site
 * plan. The plan books its own site, so the group can only lose members. */
const storedPlanJoinError = (
  groupIds: readonly number[],
  siblingsByGroup: ReadonlyMap<number, ListingWithCount[]>,
): string | null => {
  for (const groupId of groupIds) {
    const plan = requiredMapValueWithMessage(
      siblingsByGroup,
      groupId,
      "Missing group listing membership",
    ).find((listing) => listing.assignBuiltSite);
    if (plan !== undefined) return sitePlanMemberError(plan.name);
  }
  return null;
};

/** The listing-side package checks for SITE package groups: the pick count
 * and the day-price overrides, judged against the planned listing's own
 * fields. A bundle package group judges its members on the group side. */
const checkSitePackageJoins = (
  context: ValidationContext,
  pairs: MembershipPairs,
  input: ListingPlan["input"],
  item: string,
  fail: FailureCollector,
): void => {
  for (const pair of pairs.byListing.get(matchKey(item))?.values() ?? []) {
    if (!("siteId" in pair.group)) continue;
    // The group a resolved reference names was loaded with the context, so
    // the row is present.
    const group = requiredMapValueWithMessage(
      context.siteGroupById,
      pair.group.siteId,
      "Referenced group missing",
    );
    if (!group.isPackage) continue;
    const refusals = packageMemberRefusals(
      item,
      {
        max_quantity: input.maxQuantity ?? 1,
        min_quantity: input.minQuantity ?? 1,
      },
      pair.spec,
      dayPriceFieldsFromInput(input),
    );
    for (const refusal of refusals) fail.failItem(item, refusal);
  }
};

/** The planned listing a bundle reference resolved to. */
export const bundleListingOf = (
  ref: BundleRef & { bundleKey: string },
  context: ValidationContext,
  listingPlans: readonly ListingPlan[],
): ListingPlan =>
  requireValue(
    listingPlans[
      requiredMapValueWithMessage(
        context.listingIndexByName,
        ref.bundleKey,
        "Bundle listing missing",
      )
    ],
    "Bundle listing plan missing",
  );

/** Whether any group the listing joins satisfies `ok`. The pairs hold every
 * membership declaration the document merges, so both package scans read the
 * same source. */
const joinsGroupWhere = (
  pairs: MembershipPairs,
  listingKey: string,
  _context: ValidationContext,
  ok: (group: BundleRef) => boolean,
): boolean => {
  for (const pair of pairs.byListing.get(listingKey)?.values() ?? []) {
    if (ok(pair.group)) return true;
  }
  return false;
};

/** Whether the listing a reference resolved to sits in a package that hides
 * its member names. This is the parent-side edge block. A stored parent reads
 * the stored memberships. A planned parent reads the document's own merged
 * membership pairs. */
export const parentIsHiddenPackageMember = (
  ref: BundleRef,
  pairs: MembershipPairs,
  context: ValidationContext,
): boolean => {
  if ("siteId" in ref) {
    // Every stored parent the document names was loaded into the map, so an
    // absent key is a vanished row.
    const groupIds = requiredMapValueWithMessage(
      context.groupsByParentId,
      ref.siteId,
      "Parent groups missing",
    );
    for (const groupId of groupIds) {
      const group = requiredMapValueWithMessage(
        context.siteGroupById,
        groupId,
        "Referenced group missing",
      );
      if (group.isPackage && group.hidePackageListings) return true;
    }
    return false;
  }
  return joinsGroupWhere(pairs, ref.bundleKey, context, (group) => {
    const { hidePackageListings, isPackage } = groupViewOf(group, context);
    return isPackage && hidePackageListings;
  });
};

/** Whether any group the listing joins is a package. */
const joinsAnyPackage = (
  pairs: MembershipPairs,
  listingName: string,
  context: ValidationContext,
): boolean =>
  joinsGroupWhere(
    pairs,
    matchKey(listingName),
    context,
    (group) => groupViewOf(group, context).isPackage,
  );

/** The helpers one listing item's edge check reads. */
type EdgeCheckDeps = {
  context: ValidationContext;
  fail: FailureCollector;
  listingPlans: readonly ListingPlan[];
  pairs: MembershipPairs;
};

/** True when the named parent is a child, or the document makes it one.
 * A stored parent can sit under its own parent. A planned item can declare
 * parents of its own. The edge write refuses both nests. */
const parentIsAChild = (
  resolved: BundleRef,
  { context, listingPlans }: EdgeCheckDeps,
): boolean => {
  if ("siteId" in resolved) {
    return context.siteListingsWithParent.has(resolved.siteId);
  }
  return bundleListingOf(resolved, context, listingPlans).parentKeys.length > 0;
};

/** The site groups the merged membership pairs give one listing. Both
 * declaration sides land in the pairs, so this is the membership set the
 * write creates. */
const siteGroupIdsOfListing = (
  pairs: MembershipPairs,
  listingKey: string,
): number[] =>
  siteGroupIdsOfPairs(pairs.byListing.get(listingKey)?.values() ?? []);

/** Whether one opt-in add-on reaches the edge's parent, through the
 * parent's groups. A site row reads its stored groups. A planned item reads
 * the document's merged memberships. */
const addOnReachesParent = (
  { context, pairs }: EdgeCheckDeps,
  addOnId: number,
  parent: BundleRef,
): boolean => {
  const parentGroupIds =
    "siteId" in parent
      ? requiredMapValueWithMessage(
          context.groupsByParentId,
          parent.siteId,
          "Parent groups missing",
        )
      : unique(siteGroupIdsOfListing(pairs, parent.bundleKey));
  return parentGroupIds.some((groupId) =>
    groupOptIns(context.optInAddOnsByGroup, groupId).addOnIds.has(addOnId),
  );
};

/** The add-on dead-end refusal for one child-parent edge, or null. A
 * group-scoped opt-in add-on the child reaches must also reach the parent.
 * The child's own booking page exempts it. The edge write checks the same
 * reachability inside its transaction. */
const childAddOnDeadEndError = (
  deps: EdgeCheckDeps,
  plan: ListingPlan,
  childKey: string,
  parent: BundleRef,
): string | null => {
  if (plan.input.bookableAlone ?? false) return null;
  const groupIds = unique(siteGroupIdsOfListing(deps.pairs, childKey));
  const judged = new Map(
    groupIds.flatMap((groupId) =>
      groupOptIns(deps.context.optInAddOnsByGroup, groupId).addOns.map(
        (addOn): [number, string] => [addOn.id, addOn.name],
      ),
    ),
  );
  for (const [addOnId, addOnName] of judged) {
    const reaches = addOnReachesParent(deps, addOnId, parent);
    if (!reaches) return childAddOnError(addOnName, plan.input.name);
  }
  return null;
};

/** The refusal for one declared edge, or null when the edge can be written.
 * The checks follow the edge write's guard order: the nesting rule, then the
 * package conflicts, then the field rules, then the child add-on's reach. */
const edgeRefusal = (
  deps: EdgeCheckDeps,
  body: ListingBody,
  plan: ListingPlan,
  resolved: BundleRef,
): string | null => {
  const { context, listingPlans, pairs } = deps;
  if (parentIsAChild(resolved, deps)) {
    return t("error.parent_is_already_a_child");
  }
  if (parentIsHiddenPackageMember(resolved, pairs, context)) {
    return packageChildEdgeError("gate_in_hidden");
  }
  if (joinsAnyPackage(pairs, body.listing.name, context)) {
    return packageChildEdgeError("child_is_member");
  }
  const parentEdge =
    "siteId" in resolved
      ? edgeListingOfRow(siteListingOf(resolved, context))
      : edgeListingOfPlan(bundleListingOf(resolved, context, listingPlans));
  const fieldError = edgeFieldError(parentEdge, edgeListingOfPlan(plan));
  if (fieldError !== null) return fieldError;
  return childAddOnDeadEndError(
    deps,
    plan,
    matchKey(body.listing.name),
    resolved,
  );
};

/** One listing item's parent edges: each edge runs the checks the edge write
 * guards, in its order. The first refusal fails the item and stops it. */
const validateItemEdges = (
  deps: EdgeCheckDeps,
  body: ListingBody,
  plan: ListingPlan,
): PlannedEdge[] => {
  const { context, fail } = deps;
  const item = body.listing.name;
  const parentRefs = refsOf(
    context.listingRefs,
    body,
    `Listing ${item}`,
  ).parents;
  const resolvedParents = mapNotNullish((parentName: string) =>
    resolvedReference(parentRefs, parentName),
  )(body.parents);
  for (const resolved of resolvedParents) {
    const refusal = edgeRefusal(deps, body, plan, resolved);
    if (refusal !== null) {
      fail.failItem(item, refusal);
      return [];
    }
  }
  return resolvedParents.map((parent) => ({
    child: { bundleKey: matchKey(item) },
    parent,
  }));
};

/** The parent edges of every listing item, each one validated. */
export const validateEdges = (
  context: ValidationContext,
  listingPlans: readonly ListingPlan[],
  pairs: MembershipPairs,
  fail: FailureCollector,
): PlannedEdge[] => {
  const deps = { context, fail, listingPlans, pairs };
  return context.bundle.listings.flatMap((body, index) =>
    body.parents.length > 0
      ? validateItemEdges(
          deps,
          body,
          requireValue(listingPlans[index], "Bundle listing plan missing"),
        )
      : [],
  );
};
