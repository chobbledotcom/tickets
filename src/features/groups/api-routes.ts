/**
 * Admin JSON API routes for groups — accessible via API key or cookie+CSRF.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { combinePageParts } from "#db/fill-together.ts";
import { generateUniqueGroupSlug, groupPackagePricesPart } from "#db/groups.ts";
import { groupDayPricesByGroupIdPart } from "#db/listing-prices.ts";
import { categoryGroupLinks } from "#features/categories/db.ts";
import { identity, mapById } from "#fp";
import { paramFault, type Refusal } from "#shared/param-faults.ts";
import {
  closedFieldsFor,
  withoutHiddenKeys,
} from "#shared/records/write-access.ts";
import type { RecordHydration } from "#shared/rest/crud-api-types.ts";
import { sluggedBodyMappers } from "#shared/rest/field-reads.ts";
import {
  apiClosedFields,
  closedFieldErrorOrNull,
} from "#shared/rest/field-specs.ts";
import { recordApi } from "#shared/rest/record-api.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { Group, GroupListing } from "#types";
import type {
  CreateGroupBody,
  PackageMemberBody,
  UpdateGroupBody,
} from "./api-schema.ts";
import {
  GROUP_FIELDS,
  GROUP_WRITE_KEYS,
  type GroupInput,
  type PackageMemberInput,
} from "./fields.ts";
import { groupRecord } from "./record.ts";

// DELETE /api/admin/groups/:groupId takes the shared DeleteBody the
// crud-parsers module exports.

/** Map one validated member body to the group input shape. The schema checked
 *  every value, so this only renames the keys and the day-price map keys.
 *  Absent values take the same defaults as the stored columns. */
const toPackageMemberInput = (
  member: PackageMemberBody,
): PackageMemberInput => ({
  // A day-price key arrives as JSON text. The table holds a day count.
  dayPrices: Object.fromEntries(
    Object.entries(member.day_prices ?? {}).map(([days, price]) => [
      Number(days),
      price,
    ]),
  ),
  listingId: member.listing_id,
  price: member.price ?? null,
  quantity: member.quantity ?? 1,
});

/** Map a stored membership row (plus any per-day overrides) to the JSON
 * `package_members` entry shape clients PUT. List and single-row hydration
 * then serialize members identically, and the configuration round-trips
 * losslessly. `day_prices` is only present when overrides exist. */
const toMember = (
  m: GroupListing,
  dayPrices: ReadonlyMap<number, number> | undefined,
): PackageMemberBody => ({
  listing_id: m.listingId,
  price: m.packagePrice,
  quantity: m.quantity,
  ...(dayPrices && dayPrices.size > 0
    ? {
        day_prices: Object.fromEntries(
          [...dayPrices].map(([days, price]) => [String(days), price]),
        ),
      }
    : {}),
});

const groupHydration: RecordHydration<
  Group,
  {
    categoriesOf: (id: number) => number[];
    dayPricesByGroup: Map<number, Map<number, Map<number, number>>>;
    rowsByGroup: Map<number, GroupListing[]>;
  }
> = {
  extras: (rows, { categoriesOf, dayPricesByGroup, rowsByGroup }) =>
    mapById((row: Group) => {
      const members = rowsByGroup.get(row.id) ?? [];
      const dayPrices = dayPricesByGroup.get(row.id);
      return {
        category_ids: categoriesOf(row.id),
        ...(row.isPackage
          ? {
              package_members: members.map((member) =>
                toMember(member, dayPrices?.get(member.listingId)),
              ),
            }
          : {}),
      };
    })(rows),
  part: (ids) =>
    combinePageParts(
      {
        categoriesOf: categoryGroupLinks.categoriesByItemWhenEnabledPart(ids),
        dayPricesByGroup: groupDayPricesByGroupIdPart(ids),
        rowsByGroup: groupPackagePricesPart(ids),
      },
      identity,
    ),
};

export const apiHandlers = recordApi(groupRecord, {
  hydrate: groupHydration,
  projectResponse: (full) => withoutHiddenKeys(GROUP_WRITE_KEYS, full),
  ...sluggedBodyMappers(
    GROUP_FIELDS,
    generateUniqueGroupSlug,
    async (
      values,
      body: CreateGroupBody | UpdateGroupBody,
      existing: Group | null,
    ): Promise<Result<GroupInput, Refusal>> => {
      if (body.category_ids !== undefined) {
        const closed = closedFieldErrorOrNull(
          apiClosedFields(closedFieldsFor(GROUP_WRITE_KEYS, undefined)),
          ["category_ids"],
        );
        if (closed !== null) return errorResult(closed);
      }
      // The body schema checked every member, and an absent list leaves the
      // stored overrides alone. An empty list clears them.
      const members = body.package_members?.map(toPackageMemberInput);
      if (!existing && members !== undefined) {
        return errorResult(
          paramFault(
            "group",
            "",
            "package_members cannot be set on create; create the group, assign listings, then update it",
          ),
        );
      }
      return okResult({
        ...values,
        categoryIds: body.category_ids,
        packageMembers: members,
        slugIndex: await hmacHash(values.slug),
      });
    },
  ),
});
