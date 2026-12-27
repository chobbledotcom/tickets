/**
 * Parent/child relationships between listings (the `listing_parents` table).
 *
 * An edge row means `child_listing_id` is a chooseable child of
 * `parent_listing_id`. Reads return the **relationship only** — never an
 * availability-filtered set: bookability is date/duration-specific, so callers
 * evaluate it at render/submit against the submitted date.
 */

import { datelessGroupRemainingForListingsPart } from "#db/attendees/capacity/groups.ts";
import { queryIdColumn, resultRows, type TxScope } from "#db/client.ts";
import {
  combinePageParts,
  type PagePart,
  projectPageRows,
  readPart,
} from "#db/fill-together.ts";
import {
  groupListingIdsForGroupsQuery,
  listingGroups,
} from "#db/groups/table.ts";
import { type LinkTableSide, selfLinkTableSides } from "#db/link-table.ts";
import { guardEdgeWriteTx } from "#db/listing-edge-write.ts";
import { requireCurrentRelationshipRules } from "#db/listing-relationship-validation.ts";
import {
  listingReadsNeedPrimary,
  requireListingsWithCountsByIds,
} from "#db/listings/records.ts";
import {
  hasIdsToRead,
  type IdFilter,
  idAmong,
  idFilterSql,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { TransactionValidationError } from "#db/transaction.ts";
import {
  firstProblem,
  identity,
  mapById,
  mapNotNullish,
  requiredMapValue,
  unique,
} from "#fp";
import { t } from "#i18n";
import { countsPerDate } from "#shared/capacity-rules.ts";
import { idSet } from "#shared/fp-records.ts";
import {
  type EdgeListing,
  edgeFieldError,
  type ParentChildEdge,
} from "#shared/listing-parents-rules.ts";
import {
  type PackageChildEdgeBlock,
  packageChildEdgeError,
} from "#shared/package-membership.ts";
import type { ListingWithCount } from "#types";

/** Both directions of the edge table. Parents and children are both listings,
 * so one read answers "who are my children" and "whose child am I". The
 * discovery, feed, and listing-save paths ask for both. */
const listingEdges = selfLinkTableSides(
  tables.listing_parents,
  "parentListingId",
  "childListingId",
);

/** A parent's chooseable children, keyed by parent id (relationship only).
 * `getIds` reads them ascending, and `setIds`/`setIdsTx` replace the set. The
 * Tx form runs on the caller's transaction so admin edit-on-parent saves commit
 * edges atomically with the listing row. */
export const listingChildren = listingEdges.pointsAt;

/** The parents a child is offered under, keyed by child id — the reverse
 * side of {@link listingChildren}. `getIds` reads them ascending, and
 * `setIds`/`setIdsTx` replace the set. The catalog import writes a new
 * child's edges through its own batched statement after the shared edge
 * guards. */
export const listingParents = listingEdges.pointedAtBy;

/** Replaces child edges only when the transaction's package memberships allow
 *  them and every endpoint still exists. `listing_parents` has no foreign key,
 *  so without this check a deleted parent or child leaves an orphan edge that
 *  later relationship hydration cannot resolve. */
export const setListingChildrenWithPackageCheckTx = async (
  tx: TxScope,
  parentId: number,
  childIds: readonly number[],
): Promise<PackageChildEdgeBlock | null> => {
  const conflict = await guardEdgeWriteTx({
    childIds,
    contract: "children",
    missingParentError: t("error.listing_deleted"),
    parentIds: [parentId],
    tx,
  });
  if (conflict) return conflict;
  await requireCurrentRelationshipRules(
    tx,
    childIds.map((childId) => ({ childId, parentId })),
  );
  await listingChildren.setIdsTx(tx, parentId, childIds);
  return null;
};

/** Stops the containing write when its package edge check reports a conflict. */
export const requireListingChildrenPackageCheck = (
  conflict: PackageChildEdgeBlock | null,
): void => {
  if (conflict) {
    throw new TransactionValidationError(packageChildEdgeError(conflict));
  }
};

/** The requested listing ids that have at least one link on a relationship
 * side. The side's batched map includes empty keys. Structural child checks
 * need only keys whose parent-id list is non-empty. */
export const listingIdsWithLinks = (
  links: ReadonlyMap<number, readonly number[]>,
): Set<number> =>
  new Set(
    [...links].flatMap(([id, linkedIds]) => (linkedIds.length > 0 ? [id] : [])),
  );

const listingLinksForPart = (memberIds: IdFilter) =>
  projectPageRows(
    from(tables.listing_parents)
      .where((link) =>
        or(
          idAmong(link.parentListingId, memberIds),
          idAmong(link.childListingId, memberIds),
        ),
      )
      .orderBy((link) => [link.parentListingId, link.childListingId])
      .select((link) => ({
        childId: link.childListingId,
        parentId: link.parentListingId,
      })),
    identity<ParentChildEdge[]>,
  );

/** Parent/child edges touching the members of the selected groups. */
export const listingLinksForGroupPart = (groupIds: IdFilter) =>
  listingLinksForPart(groupListingIdsForGroupsQuery(groupIds));

/** Parent/child edges touching the selected listings. */
export const listingLinksForListingsPart = (listingIds: IdFilter) =>
  listingLinksForPart(listingIds);

/** Prime both link directions for the given listings from rows already read. */
export const primeListingLinks = (
  ids: readonly number[],
  rows: readonly ParentChildEdge[],
): void => {
  const children = Map.groupBy(rows, (row) => row.parentId);
  const parents = Map.groupBy(rows, (row) => row.childId);
  listingEdges.primeBoth(
    new Map(
      ids.map((id) => [
        id,
        {
          pointedAtBy: (parents.get(id) ?? []).map((row) => row.parentId),
          pointsAt: (children.get(id) ?? []).map((row) => row.childId),
        },
      ]),
    ),
  );
};

const nonStandaloneChildren = (ids: IdFilter | "all") =>
  typedSql<RowsStatement<{ id: number }>>(
    sql`SELECT DISTINCT listingParent.child_listing_id AS id
          FROM listing_parents AS listingParent
          JOIN listings AS listing ON listing.id = listingParent.child_listing_id
         WHERE listing.bookable_alone = 0
           ${ids === "all" ? sql`` : sql`AND listingParent.child_listing_id IN (${idFilterSql(ids)})`}`,
  );

export const nonStandaloneChildIdsPart = (ids: IdFilter | "all") =>
  projectPageRows(
    ids === "all" || hasIdsToRead(ids) ? nonStandaloneChildren(ids) : null,
    idSet<number>,
    listingReadsNeedPrimary,
  );

/** Both directions of the child links and the selected group memberships
 * enter the request cache before any capacity check. Group keys default to
 * the same listings when both sides read the same set. */
export const readWithListingLinks = <T>({
  ids,
  groupKeys = ids,
  part,
}: {
  groupKeys?: readonly number[];
  ids: readonly number[];
  part: PagePart<T>;
}) =>
  listingChildren.withLinks(ids, (children) =>
    listingGroups.withLinks(groupKeys, (groups) =>
      readPart(part, [...children, ...groups]),
    ),
  );

/** The child blockers and date-less capped-group remaining for direct booking,
 * with their links. The primed membership answers the rendered page without a
 * later read. */
export const readDirectBookingLinks = async (
  listings: readonly ListingWithCount[],
) => {
  const ids = listings.map((listing) => listing.id);
  const dateLessIds = mapNotNullish((listing: ListingWithCount) =>
    countsPerDate(listing.listingType) ? null : listing.id,
  )(listings);
  return readWithListingLinks({
    ids,
    part: combinePageParts(
      {
        blocked: nonStandaloneChildIdsPart(ids),
        groupRemaining: datelessGroupRemainingForListingsPart(dateLessIds),
      },
      (values) => values,
    ),
  });
};

/** Of the given listing ids, the set that are children not sold on their own
 * (`listings.bookable_alone = 0`). A child flagged `bookable_alone` keeps its
 * standalone booking page, catalog entry, and API eligibility. It is excluded
 * here even though it still has parent edges. `listingParents` stays the
 * structural predicate (renders under a parent, folds, carries allocations).
 * This helper answers the gate question: has no standalone existence. Returns
 * an empty set for empty input without a query. An optional transaction reads
 * through `tx` so a reachability guard inside a write transaction sees that
 * transaction's own earlier writes. */
export const getNonStandaloneChildIds = async (
  ids: readonly number[],
  tx?: TxScope,
): Promise<Set<number>> => {
  if (ids.length === 0) return new Set();
  const statement = nonStandaloneChildren(ids);
  const idRows =
    tx === undefined
      ? await queryIdColumn(statement)
      : resultRows<{ id: number }>(await tx.execute(statement)).map(
          (row) => row.id,
        );
  return new Set(idRows);
};

/** The QR and API checks need the sale rule but not the child links. */
export const anyNonStandaloneChild = async (
  ids: readonly number[],
): Promise<boolean> => (await getNonStandaloneChildIds(ids)).size > 0;

export type HydratedListingLinks = {
  listingsByKey: Map<number, ListingWithCount[]>;
};

export type ParentAndChildLinkMaps = {
  childrenByParent: Map<number, ListingWithCount[]>;
  parentIdsByChild: Map<number, number[]>;
  parentsByChild: Map<number, ListingWithCount[]>;
};

const listingsForLinks = (
  idsByKey: ReadonlyMap<number, readonly number[]>,
  byId: ReadonlyMap<number, ListingWithCount>,
): Map<number, ListingWithCount[]> =>
  new Map(
    [...idsByKey]
      .toSorted(([left], [right]) => left - right)
      .flatMap(([key, ids]) => {
        const linked = mapNotNullish((id: number) => byId.get(id))(ids);
        return linked.length > 0 ? [[key, linked] as const] : [];
      }),
  );

/** Load only the listings named by one or more relationship maps. */
const listingsByIdFor = async (
  sides: readonly ReadonlyMap<number, readonly number[]>[],
): Promise<Map<number, ListingWithCount>> => {
  const linkedIds = unique(
    sides.flatMap((links) => [...links.values()].flat()),
  );
  const listings = await requireListingsWithCountsByIds(linkedIds);
  return mapById(identity<ListingWithCount>)(listings);
};

/** Batch and hydrate one listing relationship side. Only linked listings are
 * loaded, and hydrated values preserve ascending relationship order. Empty keys
 * are omitted from `listingsByKey`. A link to a missing listing fails loudly. */
export const hydrateListingLinks = async (
  side: LinkTableSide,
  keyIds: readonly number[],
): Promise<HydratedListingLinks> => {
  const idsByKey = await side.getIdsByKeys(keyIds);
  return {
    listingsByKey: listingsForLinks(
      idsByKey,
      await listingsByIdFor([idsByKey]),
    ),
  };
};

/** The child ids by parent and the parent ids by child of these listings, as
 *  named maps, so a caller cannot swap them. The two sides share one read. */
export const linkIdsOf = async (keyIds: readonly number[], tx?: TxScope) => {
  const links = [...(await listingEdges.readBoth(keyIds, tx))];
  return {
    childIdsByParent: new Map(links.map(([id, sides]) => [id, sides.pointsAt])),
    parentIdsByChild: new Map(
      links.map(([id, sides]) => [id, sides.pointedAtBy]),
    ),
  };
};

/** Load both directions and return named maps, so a caller cannot swap parent
 * and child results. The two sides share one read (see `selfLinkTableSides`),
 * so this costs one round trip for the edges plus one for the linked rows. */
export const loadParentAndChildLinks = async (
  keyIds: readonly number[],
): Promise<ParentAndChildLinkMaps> => {
  const { childIdsByParent, parentIdsByChild } = await linkIdsOf(keyIds);
  const byId = await listingsByIdFor([childIdsByParent, parentIdsByChild]);
  return {
    childrenByParent: listingsForLinks(childIdsByParent, byId),
    parentIdsByChild,
    parentsByChild: listingsForLinks(parentIdsByChild, byId),
  };
};

/** One directed edge touching the saved listing, with its id fixed on one
 * side by the caller. `self: "parent"` means it is the parent of child
 * `otherId`. `self: "child"` means it is a child under parent `otherId`. */
export type TouchingEdge = {
  self: "parent" | "child";
  otherId: number;
};

type TouchingEdgeCheck = (
  edge: TouchingEdge,
) => string | null | Promise<string | null>;

const checkTouchingEdges = async (
  childIds: readonly number[],
  parentIds: readonly number[],
  check: TouchingEdgeCheck,
): Promise<string | null> => {
  const edges: TouchingEdge[] = [
    ...childIds.map((otherId): TouchingEdge => ({ otherId, self: "parent" })),
    ...parentIds.map((otherId): TouchingEdge => ({ otherId, self: "child" })),
  ];
  return firstProblem(check)(edges);
};

/**
 * Re-validate every parent/child edge touching a listing on save. Returns the
 * first edge's user-facing error, or null when every edge holds (including
 * no edges). This is the shared traversal for save-time field compatibility
 * and add-on reachability re-checks. It runs `check` with the listing as
 * parent of each child and child under each parent, and stops at the first
 * error. `check` receives each {@link TouchingEdge} and resolves its own rows
 * or scopes. Callers cannot drift on edge selection or walk order.
 */
export const firstTouchingEdgeError = async (
  listingId: number,
  check: TouchingEdgeCheck,
  tx?: TxScope,
): Promise<string | null> => {
  // Sequential even without a transaction: the transaction connection runs one
  // statement at a time, so its two reads cannot overlap.
  const childIds = await listingChildren.getIds(listingId, tx);
  const parentIds = await listingParents.getIds(listingId, tx);
  return checkTouchingEdges(childIds, parentIds, check);
};

/**
 * Re-validate every edge touching a listing against its proposed post-save
 * field values. A type, duration, day-price, or renewal-tier edit can break an
 * existing edge that the booking gate cannot date or price. `updated` carries
 * the post-save fields with the listing's own id. Opposite endpoints are
 * loaded by their linked ids. Returns the first incompatibility's user-facing
 * error, or null when every edge still holds (including no edges).
 */
export const edgeIncompatibilityAfterChange = async (
  updated: EdgeListing,
): Promise<string | null> => {
  const { childrenByParent, parentsByChild } = await loadParentAndChildLinks([
    updated.id,
  ]);
  const children = childrenByParent.get(updated.id) ?? [];
  const parents = parentsByChild.get(updated.id) ?? [];
  const byId = new Map(
    [...children, ...parents].map((listing) => [listing.id, listing]),
  );
  return checkTouchingEdges(
    children.map((listing) => listing.id),
    parents.map((listing) => listing.id),
    ({ self, otherId }) => {
      const other = requiredMapValue(byId, otherId);
      // `updated` stays on its fixed side: parent of each child, child under each parent.
      return self === "parent"
        ? edgeFieldError(updated, other)
        : edgeFieldError(other, updated);
    },
  );
};
