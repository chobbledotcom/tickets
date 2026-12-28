/**
 * Listing parent/child relationship editing (the "required child listings"
 * section on the listing edit page + its save endpoint).
 */

import { logActivity } from "#db/activity-log.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import type { FillableRead } from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import { copyGroupChildSetsTx } from "#db/listing-edge-copy.ts";
import {
  linkIdsOf,
  listingChildren,
  listingEdges,
  setListingChildrenWithPackageCheckTx,
} from "#db/listing-parents.ts";
import {
  getAllListings,
  getListingsWithCountsByIds,
  requireListingsWithCountsByIds,
} from "#db/listings/records.ts";
import { resolveWouldBeAddOns } from "#features/modifiers/add-on-reachability.ts";
import {
  childOnlyAddOnNameWithScopes,
  type ListingGroupMembership,
  optionalAddOnsWithScopes,
  toListingGroupMembership,
} from "#features/modifiers/resolve-db.ts";
import { redirect } from "#features/response.ts";
import { formGuardAt } from "#features/route-gates.ts";
import type { TypedRouteHandler } from "#features/router.ts";
import {
  byId,
  compact,
  groupToMap,
  mapNotNullish,
  requiredMapValue,
  unique,
} from "#fp";
import { t } from "#i18n";
import {
  childEdgeIneligibility,
  childSelectionError,
  type EdgeBookingFacts,
  type EdgeListing,
  type ParentChildEdge,
} from "#shared/listing-parents-rules.ts";
import {
  type PackageChildEdgeBlock,
  packageChildEdgeError,
  packageChildEdgeErrorOrNull,
} from "#shared/package-membership.ts";
import { requireValue } from "#shared/required-value.ts";
import { transactionValidationMessageOrRethrow } from "#shared/rest/write-error.ts";
import { parseIdList, pickListError } from "#shared/validation/params.ts";
import type { ListingParentsSection } from "#templates/admin/listings/types.ts";
import type { ListingWithCount } from "#types";
import { listingWithCountHandler } from "./listing-entity.ts";
import { getListingAndGroups } from "./listing-page-data.ts";

/** Both directions of each link share the read for the stored form values. */
export const loadListingEditData = async (
  listingId: number,
  prime: readonly FillableRead[] = [],
) => {
  const others = (await getAllListings()).filter(({ id }) => id !== listingId);
  const ids = [listingId, ...others.map(({ id }) => id)];
  const form = requireValue(
    await getListingAndGroups(listingId, [
      ...prime,
      ...listingEdges.bothPart(ids).reads,
    ]),
    `Missing listing ${listingId}`,
  );
  const parents = await listingParentsSection(
    form.listing,
    others,
    await linkIdsOf(ids),
  );
  return { ...form, parents };
};

const listingParentsSection = async (
  listing: ListingWithCount,
  others: ListingWithCount[],
  { childIdsByParent, parentIdsByChild }: Awaited<ReturnType<typeof linkIdsOf>>,
): Promise<ListingParentsSection> => {
  const childIds = requiredMapValue(childIdsByParent, listing.id);
  const offeredUnder = await requireListingsWithCountsByIds(
    requiredMapValue(parentIdsByChild, listing.id),
  );
  // A child cannot also be a parent.
  const parentIsChild = offeredUnder.length > 0;
  const candidates = others.map((candidate) => ({
    ineligibleReason: childEdgeIneligibility(
      listing,
      candidate,
      parentIsChild,
      requiredMapValue(childIdsByParent, candidate.id).length > 0,
    ),
    listing: candidate,
  }));
  return { candidates, childIds: new Set(childIds), offeredUnder };
};

/** The outcome of validating a parent's submitted child ids: either a
 * user-facing error, or the cleaned set of child ids ready to persist. */
export type ChildEdgeValidation =
  | { ok: false; error: string }
  | { ok: true; childIds: number[] };

/**
 * Optional group context for the admin JSON API: the parent's submitted
 * `group_id`, applied to an in-memory listing set. The save is about to make
 * that move, and the live `modifier_groups`→`listings` join cannot yet see
 * it. A group-scoped add-on's reachability therefore resolves against the
 * submitted group. Omitted by the HTML children form, whose parent row already
 * carries its live `group_id`.
 */
export type ChildEdgeOptions = { wouldBeGroupIds: number[] };

/** Resolve an add-on's scope against the parent's submitted groups. Include
 * a new parent's placeholder id so that its group can reach its page. */
const edgeAddOns = async (
  parent: EdgeListing,
  options: ChildEdgeOptions | undefined,
) => {
  if (!options) return optionalAddOnsWithScopes();
  const live = await getAllListings();
  const membership = await listingGroups.getIdsByKeys(live.map((l) => l.id));
  const hasParent = live.some((listing) => listing.id === parent.id);
  const base: ListingGroupMembership[] = live.map((listing) => {
    const withGroups = toListingGroupMembership(listing, membership);
    return listing.id === parent.id
      ? { ...withGroups, groupIds: options.wouldBeGroupIds }
      : withGroups;
  });
  const allListings: ListingGroupMembership[] = hasParent
    ? base
    : [...base, { groupIds: options.wouldBeGroupIds, id: parent.id }];
  return resolveWouldBeAddOns(allListings);
};

/**
 * Shared child-edge validation for the HTML form and the admin JSON API, so
 * both enforce one rule set.
 *
 * `parent` is an {@link EdgeListing}, not the full row, so the API can validate
 * edge fields for the submitted state BEFORE the row is written. A create has
 * no persisted row yet, and an update's rename must not persist when an edge is
 * rejected. A create passes a placeholder id no real listing can reference.
 */
export const validateChildEdges = async (
  parent: EdgeListing,
  submittedChildIds: readonly number[],
  options?: ChildEdgeOptions,
): Promise<ChildEdgeValidation> => {
  const childIds = unique([...submittedChildIds]);
  if (!childIds.length) return { childIds, ok: true };
  const children = compact(await getListingsWithCountsByIds(childIds));
  const links = await linkIdsOf([parent.id, ...childIds]);
  const addOns = children.some((child) => !child.bookableAlone)
    ? await edgeAddOns(parent, options)
    : null;
  const facts: EdgeBookingFacts = {
    childOnlyAddOn: (childId, parentId) =>
      addOns && childOnlyAddOnNameWithScopes(addOns, childId, [parentId]),
    listings: byId(children),
  };
  const error = childSelectionError(
    parent,
    childIds,
    facts,
    requiredMapValue(links.parentIdsByChild, parent.id).length > 0,
    (id) => requiredMapValue(links.childIdsByParent, id).length > 0,
  );
  return error ? { error, ok: false } : { childIds, ok: true };
};

/**
 * On validation failure the edge set is **not** written, and the error is
 * **returned** rather than thrown, so the caller can warn the operator. A
 * duplicate that silently drops its gate turns a gated listing into a
 * standalone bookable copy.
 *
 * Validation legitimately fails when an edge is reachable only through the
 * *source*. For example, a child whose opt-in add-on is scoped to
 * `{originalParent, child}` dead-ends from the new parent.
 */
export const copyDuplicatedChildEdges = async (
  newParent: ListingWithCount,
  childIds: readonly number[],
): Promise<string | null> => {
  const result = await validateChildEdges(newParent, childIds);
  if (!result.ok) return result.error;
  try {
    const packageConflict = await withTransaction((tx: TxScope) =>
      setListingChildrenWithPackageCheckTx(tx, newParent.id, result.childIds),
    );
    return packageChildEdgeErrorOrNull(packageConflict);
  } catch (error) {
    // A child can vanish or become a parent after validation but before this
    // transaction. The copy is already committed, so surface the localized
    // validation message through the caller's existing warning flow rather
    // than letting a 500 escape.
    return transactionValidationMessageOrRethrow(error);
  }
};

const groupChildEdges = (edges: ParentChildEdge[]): Map<number, number[]> =>
  groupToMap(
    (edge: ParentChildEdge) => edge.parentId,
    (edge: ParentChildEdge) => edge.childId,
  )(edges);

const groupRemappedEdges = (
  idMap: ReadonlyMap<number, number>,
  relatedIdsBySource: ReadonlyMap<number, number[]>,
  toEdge: (cloneId: number, relatedId: number) => ParentChildEdge | null,
): Map<number, number[]> =>
  groupChildEdges(
    [...idMap].flatMap(([sourceId, cloneId]) =>
      mapNotNullish((relatedId: number) => toEdge(cloneId, relatedId))(
        requiredMapValue(relatedIdsBySource, sourceId),
      ),
    ),
  );

/**
 * Both edge directions are walked, so a cloned child is never left
 * standalone-bookable:
 *
 * 1. Outgoing — a child inside the group points at its clone, a child outside
 *    it keeps referencing the original. Either way the clone has a gate.
 * 2. Incoming — a cloned child whose parent sits outside the group needs
 *    `outsideParent → clonedChild`, or it becomes standalone.
 */
export const remapDuplicatedGroupEdges = async (
  idMap: ReadonlyMap<number, number>,
): Promise<string[]> => {
  if (!idMap.size) return [];
  return withTransaction(async (tx) => {
    const source = await linkIdsOf([...idMap.keys()], tx);
    const outgoing = groupRemappedEdges(
      idMap,
      source.childIdsByParent,
      (parentId, id) => ({ childId: idMap.get(id) ?? id, parentId }),
    );
    const incoming = groupRemappedEdges(
      idMap,
      source.parentIdsByChild,
      (childId, parentId) =>
        idMap.has(parentId) ? null : { childId, parentId },
    );
    const existing = await listingChildren.getIdsByKeys(
      [...incoming.keys()],
      tx,
    );
    const outside = [...incoming].map(([id, children]) => {
      const all = [
        ...(outgoing.get(id) ?? []),
        ...requiredMapValue(existing, id),
        ...children,
      ];
      return [id, unique(all)] as const;
    });
    return copyGroupChildSetsTx(tx, new Map([...outgoing, ...outside]));
  });
};

const listingChildrenHandler = listingWithCountHandler(
  formGuardAt("/admin/listing/:id/children"),
);

const commitListingChildren = async (
  id: number,
  childIds: number[],
): Promise<
  | { conflict: PackageChildEdgeBlock | null; ok: true }
  | { message: string; ok: false }
> => {
  try {
    const conflict = await withTransaction((tx: TxScope) =>
      setListingChildrenWithPackageCheckTx(tx, id, childIds),
    );
    return { conflict, ok: true };
  } catch (error) {
    return {
      message: transactionValidationMessageOrRethrow(error),
      ok: false,
    };
  }
};

export const handleAdminListingChildren: TypedRouteHandler<"POST /admin/listing/:id/children"> =
  listingChildrenHandler(async (listing, _session, form, _request, { id }) => {
    const submitted = parseIdList(
      form,
      "childListingIds",
      pickListError("listings_table.children_legend"),
    );
    if (!submitted.ok) {
      return redirect(`/admin/listing/${id}/edit`, submitted.error, false);
    }
    const result = await validateChildEdges(listing, submitted.value);
    if (!result.ok) {
      return redirect(`/admin/listing/${id}/edit`, result.error, false);
    }
    const { childIds } = result;
    const saved = await commitListingChildren(id, childIds);
    if (!saved.ok) {
      return redirect("/admin/listings", saved.message, false);
    }
    if (saved.conflict) {
      return redirect(
        `/admin/listing/${id}/edit`,
        packageChildEdgeError(saved.conflict),
        false,
      );
    }
    await logActivity(
      `Listing '${listing.name}' required children set to ${childIds.length} listing${
        childIds.length === 1 ? "" : "s"
      }`,
      listing,
    );
    return redirect(
      `/admin/listing/${id}/edit`,
      t("success.required_children_updated"),
      true,
    );
  });
