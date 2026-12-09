/**
 * The preview's category tree: top-level categories, a nested child category,
 * and their links to the example listing. A later run keeps matching rows and
 * updates any category whose copy, parent, order, or listing links drifted.
 */

import { identity, mapBy, requiredMapValue, sameOrder } from "#fp";
import {
  PREVIEW_CHILD_CATEGORIES,
  PREVIEW_ROOT_CATEGORIES,
  type PreviewCategory,
} from "#scripts/preview/fixtures.ts";
import { mapInOrder, namedStep } from "#scripts/preview/steps.ts";
import {
  type AdminApiTransport,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { AdminApiCategory } from "#shared/records/category-body.ts";

type EnsuredCategory = {
  id: number;
  line: string;
  name: string;
};

const matchesCategory = (
  existing: AdminApiCategory,
  spec: PreviewCategory,
  parentId: number | null,
  listingIds: readonly number[],
): boolean =>
  existing.description === spec.description &&
  existing.parent_category_id === parentId &&
  existing.sort_order === spec.sortOrder &&
  sameOrder(existing.listing_ids, listingIds);

/** Ensure one category exists with its expected parent, order, description,
 * and listing links. */
const ensureOneCategory = (
  transport: AdminApiTransport,
  byName: ReadonlyMap<string, AdminApiCategory>,
  spec: PreviewCategory,
  parentId: number | null,
  listingId: number,
): Promise<EnsuredCategory> => {
  const listingIds = spec.linkedToListing ? [listingId] : [];
  const body = {
    description: spec.description,
    listing_ids: listingIds,
    parent_category_id: parentId,
    sort_order: spec.sortOrder,
  };
  return namedStep(spec.name, async () => {
    const existing = byName.get(spec.name);
    if (existing === undefined) {
      const { category } = await adminApiWrite(
        transport,
        ADMIN_API_RESOURCES.categories,
        "create",
        undefined,
        { ...body, name: spec.name },
      );
      return {
        id: category.id,
        line: `Category ${spec.name} created.`,
        name: spec.name,
      };
    }
    if (matchesCategory(existing, spec, parentId, listingIds)) {
      return {
        id: existing.id,
        line: `Category ${spec.name} kept.`,
        name: spec.name,
      };
    }
    await adminApiWrite(
      transport,
      ADMIN_API_RESOURCES.categories,
      "update",
      existing.id,
      body,
    );
    return {
      id: existing.id,
      line: `Category ${spec.name} updated.`,
      name: spec.name,
    };
  });
};

/** One seed step that depends on the example listing id. */
export type ListingSeedStep = (
  transport: AdminApiTransport,
  listingId: number,
) => Promise<string[]>;

/** Ensure every preview category exists, with parent-child and listing links. */
export const ensureCategories: ListingSeedStep = async (
  transport,
  listingId,
) => {
  const { categories } = await adminApiList(
    transport,
    ADMIN_API_RESOURCES.categories,
  );
  const byName = mapBy("name", identity<AdminApiCategory>)(categories);
  const roots = await mapInOrder(PREVIEW_ROOT_CATEGORIES, (spec) =>
    ensureOneCategory(transport, byName, spec, null, listingId),
  );
  const rootIds = new Map(roots.map((root) => [root.name, root.id]));
  const children = await mapInOrder(PREVIEW_CHILD_CATEGORIES, (spec) =>
    ensureOneCategory(
      transport,
      byName,
      spec,
      requiredMapValue(rootIds, spec.parent),
      listingId,
    ),
  );
  return [...roots, ...children].map((entry) => entry.line);
};
