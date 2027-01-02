/**
 * The exporter reads the decrypted stored row and its related facets: group
 * memberships with package overrides, parent listings, and per-day package
 * overrides. It renders every cross-reference by name. Prices come straight
 * off the listing columns (`unit_price` and `day_prices`). The derived
 * `listing_prices` mirror rows are re-synced from those on import, so they
 * are not exported separately.
 */

import * as v from "valibot";
import { readWhenPresent } from "#db/fill-together.ts";
import { groupListingIdsForGroupsQuery } from "#db/groups/table.ts";
import {
  groupNamesPart,
  groupPackagePricesPart,
  groupRowPart,
} from "#db/groups.ts";
import { listingParents } from "#db/listing-parents.ts";
import {
  groupDayPricesByGroupIdPart,
  groupDayPricesPart,
} from "#db/listing-prices.ts";
import { storedListingPart } from "#db/listings/records.ts";
import { namesByIdsPart } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { GROUP_FIELDS } from "#features/groups/fields.ts";
import { mapNotNullish, requiredMapValue } from "#fp";
import { currentAdminSurface } from "#shared/admin-surface/context.ts";
import { namedError } from "#shared/named-error.ts";
import { LISTING_FIELDS } from "#shared/records/listing-fields.ts";
import { closedFieldsFor } from "#shared/records/write-access.ts";
import { transferValues } from "#shared/rest/field-reads.ts";
import { listingGroupMembershipsPart } from "./membership.ts";
import {
  CATALOG_TRANSFER_VERSION,
  formatTransferIssues,
  GroupDataSchema,
  type GroupMember,
  type GroupTransfer,
  ListingDataSchema,
  type ListingMembership,
  type ListingTransfer,
} from "./schema.ts";

/** Returned (not thrown) when a stored row holds a value the transfer format
 * cannot represent. An example is a bookable-day name or contact field the
 * admin JSON API accepted but the transfer schema rejects. The export route
 * surfaces it as an operator-facing 4xx rather than letting a raw parse error
 * become a 500. */
export class CatalogExportError extends namedError("CatalogExportError") {}

/** Project a stored row onto its transfer shape, or a {@link CatalogExportError}
 * (with an intelligible per-field message) when the row cannot be represented. */
const parseExport = <TSchema extends v.GenericSchema>(
  schema: TSchema,
  value: unknown,
  what: string,
): v.InferOutput<TSchema> | CatalogExportError => {
  const result = v.safeParse(schema, value);
  if (result.success) return result.output;
  return new CatalogExportError(
    `This ${what} has a value that can't be exported — ${formatTransferIssues(result.issues)}`,
  );
};

/** Convert a per-day override map to the JSON record shape, or undefined when
 * there are no overrides. An empty map is then omitted from the blob. */
const dayPricesToRecord = (
  dayPrices: ReadonlyMap<number, number> | undefined,
): Record<string, number> | undefined => {
  if (!dayPrices || dayPrices.size === 0) return;
  return Object.fromEntries(dayPrices);
};

/** The package-override fields shared by both membership views. Each field is
 * omitted at its neutral default: no price override, quantity 1, no per-day
 * overrides. A plain membership then serialises to just its name reference. */
const overrideFields = (
  packagePrice: number | null,
  quantity: number,
  dayPrices: ReadonlyMap<number, number> | undefined,
): {
  packagePrice?: number;
  quantity?: number;
  dayPrices?: Record<string, number>;
} => {
  const record = dayPricesToRecord(dayPrices);
  return {
    ...(packagePrice === null ? {} : { packagePrice }),
    ...(quantity === 1 ? {} : { quantity }),
    ...(record ? { dayPrices: record } : {}),
  };
};

/**
 * Build the JSON export for the listing with `id`, or null when it does not
 * exist. Reads the *stored* row (no operator defaults overlaid) so a re-import
 * preserves the listing's own columns.
 */
export const exportListing = async (
  id: number,
): Promise<ListingTransfer | CatalogExportError | null> => {
  const groupIdsQuery = from(tables.group_listings)
    .where({ listingId: id })
    .values((row) => row.groupId);
  const parentIdsQuery = from(tables.listing_parents)
    .where({ childListingId: id })
    .values((row) => row.parentListingId);
  const loaded = await readWhenPresent(storedListingPart(id), {
    groupDayPrices: groupDayPricesByGroupIdPart(groupIdsQuery),
    groupNames: groupNamesPart(),
    memberships: listingGroupMembershipsPart(id),
    parentIds: listingParents.idsPart(id),
    parentNames: namesByIdsPart(tables.listings, parentIdsQuery),
  });
  if (!loaded) return null;
  const {
    groupDayPrices,
    groupNames,
    memberships,
    parentIds,
    parentNames,
    primary: listing,
  } = loaded;

  const listingData = parseExport(
    ListingDataSchema,
    transferValues(
      LISTING_FIELDS,
      listing,
      closedFieldsFor(LISTING_FIELDS, currentAdminSurface().adminLevel),
    ),
    "listing",
  );
  if (listingData instanceof CatalogExportError) return listingData;

  // Every membership row references an existing group (FK), and `groupNames`
  // covers all groups, so the name lookup always resolves.
  /* jscpd:ignore-start -- distinct transfer record projection */
  const groupMemberships: ListingMembership[] = memberships.map((m) => ({
    group: requiredMapValue(groupNames, m.groupId),
    ...overrideFields(
      m.packagePrice,
      m.quantity,
      groupDayPrices.get(m.groupId)?.get(id),
    ),
  }));
  /* jscpd:ignore-end */

  const parents = mapNotNullish((parentId: number) =>
    parentNames.get(parentId),
  )(parentIds);

  return {
    groups: groupMemberships,
    kind: "listing",
    listing: listingData,
    parents,
    version: CATALOG_TRANSFER_VERSION,
  };
};

/**
 * Build the JSON export for the group with `id`, or null when it does not
 * exist. Includes every member listing (by name) with its package override,
 * quantity, and per-day overrides.
 */
export const exportGroup = async (
  id: number,
): Promise<GroupTransfer | CatalogExportError | null> => {
  const loaded = await readWhenPresent(groupRowPart(id), {
    dayPrices: groupDayPricesPart(id),
    namesByListing: namesByIdsPart(
      tables.listings,
      groupListingIdsForGroupsQuery([id]),
    ),
    rowsByGroup: groupPackagePricesPart([id]),
  });
  if (!loaded) return null;
  const { dayPrices, namesByListing, primary: group, rowsByGroup } = loaded;

  const groupData = parseExport(
    GroupDataSchema,
    transferValues(GROUP_FIELDS, group),
    "group",
  );
  if (groupData instanceof CatalogExportError) return groupData;

  const rows = rowsByGroup.get(id) ?? [];

  // Every package row references an existing listing (FK), and `namesByListing`
  // covers exactly those ids, so the name lookup always resolves.
  const members: GroupMember[] = rows.map((row) => ({
    listing: requiredMapValue(namesByListing, row.listingId),
    ...overrideFields(
      row.packagePrice,
      row.quantity,
      dayPrices.get(row.listingId),
    ),
  }));

  return {
    group: groupData,
    kind: "group",
    members,
    version: CATALOG_TRANSFER_VERSION,
  };
};
