/**
 * The bundle validation context: the document with every reference resolved,
 * the stored rows the site holds, and the membership pairs both sides
 * declared. Every read here is served from the request caches or batched into
 * one query, all before the first database write.
 */

import { listingGroups } from "#db/groups/table.ts";
import { getGroupsById } from "#db/groups.ts";
import { listingParents } from "#db/listing-parents.ts";
import { requireListingsWithCountsByIds } from "#db/listings/records.ts";
import { readRows } from "#db/read.ts";
import { among, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { unique } from "#fp";
import type {
  CatalogBundle,
  GroupBody,
  GroupMember,
  ListingBody,
  ListingMembership,
} from "#shared/catalog-transfer/schema.ts";
import { matchKey } from "#shared/keys.ts";
import { groupToNestedMap } from "#shared/nested-map.ts";
import { requiredMapValueWithMessage } from "#shared/required-map-value.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Group, ListingWithCount, NamedRecord } from "#types";
import type { FailureCollector, ItemNameIndexes } from "./bundle-names.ts";
import {
  type BundleRef,
  type PlannedMembership,
  type PlannedPair,
  sameMembership,
} from "./bundle-plan.ts";
import {
  firstReferenceError,
  type ListingRefs,
  type Resolved,
  refsOf,
  resolvedReference,
  resolveReferences,
  siteIdsOf,
  siteParentIdsOf,
} from "./bundle-refs.ts";
import { type MembershipOverrides, membershipSpec } from "./import-listing.ts";

/** Everything the later phases read: the document and its per-item resolution
 * maps (keyed by the item objects themselves), plus the stored rows the site
 * holds. */
export type ValidationContext = {
  bundle: CatalogBundle;
  groupIndexByName: Map<string, number>;
  groupsByParentId: Map<number, number[]>;
  listingIndexByName: Map<string, number>;
  listingRefs: ReadonlyMap<ListingBody, ListingRefs>;
  memberRefs: ReadonlyMap<GroupBody, ReadonlyMap<string, Resolved>>;
  optInAddOnsByGroup: ReadonlyMap<number, GroupOptIns>;
  siteGroupById: Map<number, Group>;
  /** The site groups the document's listings join. */
  siteGroupIds: readonly number[];
  siteListingById: Map<number, ListingWithCount>;
  /** The site listings that sit under a parent of their own. */
  siteListingsWithParent: ReadonlySet<number>;
};

/** What one site group carries in opt-in add-ons. `addOnIds` mirrors
 * `addOns` for the membership probe. */
export type GroupOptIns = { addOnIds: Set<number>; addOns: NamedRecord[] };

/** The opt-in add-ons one group carries. The loader gives every requested
 * group an entry, so a missing entry means a broken read. */
export const groupOptIns = (
  addOnsByGroup: ReadonlyMap<number, GroupOptIns>,
  groupId: number,
): GroupOptIns =>
  requiredMapValueWithMessage(addOnsByGroup, groupId, "Group add-ons missing");

const readGroupOptInRows = (groupIds: readonly number[]) =>
  readRows(
    from(tables.modifier_groups, { modifier: {} })
      .where((link) => [
        equal(link.modifier.active, 1),
        equal(link.modifier.trigger, "optional"),
        equal(link.modifier.scope, "groups"),
        among(link.groupId, groupIds),
      ])
      .select((link) => ({
        groupId: link.groupId,
        modifierId: link.modifier.id,
        name: link.modifier.name,
      })),
  );

/** The group-scoped opt-in add-ons covering `groupIds`, one query, names
 * decrypted for the refusal message. These are the only opt-ins that can
 * reach a planned listing. A planned listing carries no add-on links of its
 * own, so only a group it joins reaches one. */
const optInAddOnsByGroupId = async (
  groupIds: readonly number[],
): Promise<ValidationContext["optInAddOnsByGroup"]> => {
  if (groupIds.length === 0) return new Map();
  const rowsByGroup = Map.groupBy(
    await readGroupOptInRows(groupIds),
    (row) => row.groupId,
  );
  // Every requested group gets an entry, so the checks read one without a
  // fallback.
  return new Map(
    groupIds.map((groupId): [number, GroupOptIns] => {
      const groupRows = rowsByGroup.get(groupId) ?? [];
      return [
        groupId,
        {
          addOnIds: new Set(groupRows.map((row) => row.modifierId)),
          addOns: groupRows.map((row) => ({
            id: row.modifierId,
            name: row.name,
          })),
        },
      ];
    }),
  );
};

/** The membership pairs both sides declared, indexed by each side's name so
 * the listing-side checks and the group-side checks each find their own. */
export type MembershipPairs = {
  byGroup: Map<string, Map<string, PlannedPair>>;
  byListing: Map<string, Map<string, PlannedPair>>;
};

/** Resolve every reference inside the document first, then against the site,
 * and load the stored rows the checks read. One failed reference per item is
 * attributed to the item that references it. */
export const buildContext = async (
  bundle: CatalogBundle,
  indexes: ItemNameIndexes,
  fail: FailureCollector,
): Promise<ValidationContext> => {
  const { groupIndexByName, listingIndexByName, siteIndex } = indexes;
  const listingRefs = new Map(
    bundle.listings.map((body) => [
      body,
      {
        groups: resolveReferences(
          body.groups.map((entry) => entry.group),
          groupIndexByName,
          siteIndex.group,
          "group",
        ),
        parents: resolveReferences(
          body.parents,
          listingIndexByName,
          siteIndex.listing,
          "listing",
        ),
      },
    ]),
  );
  const memberRefs = new Map(
    bundle.groups.map((body) => [
      body,
      resolveReferences(
        body.members.map((member) => member.listing),
        listingIndexByName,
        siteIndex.listing,
        "listing",
      ),
    ]),
  );
  for (const [body, refs] of listingRefs) {
    fail.failIf(
      body.listing.name,
      // The single import resolves a listing's parents before its groups, so
      // the shared phase reports in that order too.
      firstReferenceError(refs.parents) ?? firstReferenceError(refs.groups),
    );
  }
  for (const [body, refs] of memberRefs) {
    fail.failIf(body.group.name, firstReferenceError(refs));
  }
  const siteGroupIds = unique(
    [...listingRefs.values()].flatMap((refs) => siteIdsOf(refs.groups)),
  );
  const parentIds = unique(siteParentIdsOf(listingRefs));
  const siteListingIds = unique([
    ...parentIds,
    ...[...memberRefs.values()].flatMap(siteIdsOf),
  ]);
  const siteListingById = new Map(
    (await requireListingsWithCountsByIds(siteListingIds)).map((row) => [
      row.id,
      row,
    ]),
  );
  const siteGroupById = await getGroupsById();
  // Every stored parent's own groups, one batched read, for the
  // hidden-package edge rule.
  const groupsByParentId =
    parentIds.length === 0
      ? new Map<number, number[]>()
      : await listingGroups.getIdsByKeys(parentIds);
  // The site listings that sit under a parent of their own: the nesting rule
  // the edge write applies to every named parent.
  const parentLinks = await listingParents.getIdsByKeys(parentIds);
  const siteListingsWithParent = new Set(
    [...parentLinks].flatMap(([id, links]) => (links.length > 0 ? [id] : [])),
  );
  const optInAddOnsByGroup = await optInAddOnsByGroupId(siteGroupIds);
  return {
    bundle,
    groupIndexByName,
    groupsByParentId,
    listingIndexByName,
    listingRefs,
    memberRefs,
    optInAddOnsByGroup,
    siteGroupById,
    siteGroupIds,
    siteListingById,
    siteListingsWithParent,
  };
};

/** The stored listing row behind a site reference. */
export const siteListingOf = (
  ref: BundleRef & { siteId: number },
  context: ValidationContext,
): ListingWithCount =>
  requiredMapValueWithMessage(
    context.siteListingById,
    ref.siteId,
    "Referenced listing missing",
  );

/** The bundle group a reference resolved to. */
export const bundleGroupOf = (
  ref: BundleRef & { bundleKey: string },
  context: ValidationContext,
): GroupBody => {
  const index = requiredMapValueWithMessage(
    context.groupIndexByName,
    ref.bundleKey,
    "Bundle group missing",
  );
  return requireValue(context.bundle.groups[index], "Bundle group missing");
};

/** The package view of the group a reference resolved to: the stored row's
 * columns or the planned body's fields, projected onto one shape. */
export const groupViewOf = (
  ref: BundleRef,
  context: ValidationContext,
): { isPackage: boolean; hidePackageListings: boolean } => {
  if ("siteId" in ref) {
    const row = requiredMapValueWithMessage(
      context.siteGroupById,
      ref.siteId,
      "Referenced group missing",
    );
    return {
      hidePackageListings: row.hidePackageListings,
      isPackage: row.isPackage,
    };
  }
  const body = bundleGroupOf(ref, context).group;
  return {
    hidePackageListings: body.hidePackageListings ?? false,
    isPackage: body.isPackage ?? false,
  };
};

/** The entries of one list whose named reference resolved, each paired with
 * its resolution. Unresolved names are the item's own reported failure, so
 * the walk skips them. */
const resolvable = <Entry>(
  entries: readonly Entry[],
  refs: ReadonlyMap<string, Resolved>,
  nameOf: (entry: Entry) => string,
): { entry: Entry; resolved: BundleRef }[] =>
  entries.flatMap((entry) => {
    const resolved = resolvedReference(refs, nameOf(entry));
    return resolved === undefined ? [] : [{ entry, resolved }];
  });

/** One membership that either side of the document declared. */
type DeclaredPair = {
  entry: MembershipOverrides;
  group: string;
  groupRef: BundleRef;
  isPackage: boolean;
  /** The item that declared the link. A refusal names it. */
  item: string;
  listing: string;
  listingRef: BundleRef;
};

type IndexedPair = {
  groupKey: string;
  listingKey: string;
  pair: PlannedPair;
};

/** Membership declarations collected from the listing side of the bundle. */
const listingDeclaredPairs = (context: ValidationContext): DeclaredPair[] =>
  context.bundle.listings.flatMap((body) => {
    const refs = refsOf(
      context.listingRefs,
      body,
      `Listing ${body.listing.name}`,
    ).groups;
    return resolvable(
      body.groups,
      refs,
      (membership: ListingMembership) => membership.group,
    ).map(({ entry, resolved }) => ({
      entry: {
        dayPrices: entry.dayPrices,
        packagePrice: entry.packagePrice,
        quantity: entry.quantity,
      },
      group: entry.group,
      groupRef: resolved,
      isPackage: groupViewOf(resolved, context).isPackage,
      item: body.listing.name,
      listing: body.listing.name,
      listingRef: { bundleKey: matchKey(body.listing.name) },
    }));
  });

/** Membership declarations collected from the group side of the bundle. */
const groupDeclaredPairs = (context: ValidationContext): DeclaredPair[] =>
  context.bundle.groups.flatMap((body) => {
    const refs = refsOf(context.memberRefs, body, `Group ${body.group.name}`);
    return resolvable(
      body.members,
      refs,
      (membership: GroupMember) => membership.listing,
    ).map(({ entry: member, resolved }) => ({
      entry: {
        dayPrices: member.dayPrices,
        packagePrice: member.packagePrice,
        quantity: member.quantity,
      },
      group: body.group.name,
      groupRef: { bundleKey: matchKey(body.group.name) },
      isPackage: body.group.isPackage ?? false,
      item: body.group.name,
      listing: member.listing,
      listingRef: resolved,
    }));
  });

/** Collect the membership pairs from both sides, so a listing and a group
 * that declare the same link must agree or the import refuses. The key is the
 * two names — unique across the document and the site together. */
export const collectPairs = (
  context: ValidationContext,
  fail: FailureCollector,
): MembershipPairs => {
  const declared = [
    ...listingDeclaredPairs(context),
    ...groupDeclaredPairs(context),
  ];
  const checked = declared.map((item) => {
    const spec = membershipSpec(item.entry, item.isPackage);
    if (!spec.ok) {
      return { declared: item, error: spec.error, ok: false as const };
    }
    return {
      declared: item,
      groupKey: matchKey(item.group),
      listingKey: matchKey(item.listing),
      ok: true as const,
      pair: {
        group: item.groupRef,
        listing: item.listingRef,
        spec: spec.value,
      },
    };
  });
  const valid = checked.filter((entry) => entry.ok);
  const firstByGroup = groupToNestedMap(
    (entry: (typeof valid)[number]) => entry.groupKey,
    (entry) => [entry.listingKey, entry] as const,
  )(valid.toReversed());
  const firstFor = (entry: (typeof valid)[number]) =>
    requireValue(
      firstByGroup.get(entry.groupKey)?.get(entry.listingKey),
      "Expected indexed membership pair",
    );
  for (const entry of checked) {
    if (!entry.ok) {
      fail.failItem(entry.declared.item, entry.error);
      continue;
    }
    const first = firstFor(entry);
    if (first !== entry && !sameMembership(first.pair.spec, entry.pair.spec)) {
      fail.failItem(
        entry.declared.item,
        `Listing "${entry.declared.listing}" and group "${entry.declared.group}" are linked twice, with different settings — keep one link.`,
      );
    }
  }
  const accepted = valid.filter((entry) => firstFor(entry) === entry);
  return {
    byGroup: groupToNestedMap(
      (entry: IndexedPair) => entry.groupKey,
      (entry) => [entry.listingKey, entry.pair] as const,
    )(accepted),
    byListing: groupToNestedMap(
      (entry: IndexedPair) => entry.listingKey,
      (entry) => [entry.groupKey, entry.pair] as const,
    )(accepted),
  };
};

/** The merged spec of one named pair, which both collection walks wrote. */
export const specOfPair = (
  pairs: MembershipPairs,
  listingName: string,
  groupName: string,
): PlannedMembership =>
  requireValue(
    pairs.byGroup.get(matchKey(groupName))?.get(matchKey(listingName)),
    `Membership pair missing for "${listingName}" in "${groupName}"`,
  ).spec;
