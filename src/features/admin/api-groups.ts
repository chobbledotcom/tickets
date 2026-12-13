/**
 * Admin JSON API routes for groups — accessible via API key or cookie+CSRF.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { categoryGroupLinks } from "#db/categories.ts";
import {
  generateUniqueGroupSlug,
  loadPackageMemberPricingByGroupIds,
} from "#db/groups.ts";
import { mapById, requiredMapValue } from "#fp";
import { packageGroups } from "#shared/package-membership.ts";
import { paramFault, type Refusal } from "#shared/param-faults.ts";
import type {
  CreateGroupBody,
  PackageMemberBody,
  UpdateGroupBody,
} from "#shared/records/group-body.ts";
import {
  GROUP_FIELDS,
  GROUP_WRITE_KEYS,
  type GroupInput,
  type PackageMemberInput,
} from "#shared/records/group-fields.ts";
import { groupRecord } from "#shared/records/groups.ts";
import {
  closedFieldsFor,
  withoutHiddenKeys,
} from "#shared/records/write-access.ts";
import { sluggedBodyMappers } from "#shared/rest/field-reads.ts";
import {
  apiClosedFields,
  closedFieldErrorOrNull,
} from "#shared/rest/field-specs.ts";
import { recordApi } from "#shared/rest/record-api.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { Group, GroupListing } from "#types";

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

export const groupApiRoutes = recordApi(groupRecord, {
  hydrate: async (rows) => {
    const pkgGroups = packageGroups(rows);
    const [pricingByGroup, categoryIdsByGroup] = await Promise.all([
      loadPackageMemberPricingByGroupIds(pkgGroups.map((row) => row.id)),
      categoryGroupLinks.categoryIdsByItems(rows.map((row) => row.id)),
    ]);
    return mapById((row: Group) => {
      const pricing = pricingByGroup.get(row.id);
      return {
        category_ids: requiredMapValue(categoryIdsByGroup, row.id),
        ...(pricing === undefined
          ? {}
          : {
              package_members: pricing.rows.map((member) =>
                toMember(member, pricing.dayPrices.get(member.listingId)),
              ),
            }),
      };
    })(rows);
  },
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
