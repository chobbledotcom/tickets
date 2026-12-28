/**
 * The preview's category tree: top-level categories, a nested child category,
 * and their links to the example listing. A later run keeps matching rows and
 * updates the description, parent, and listing links. It preserves sibling order.
 */

import type { AdminApiCategory } from "#features/categories/api-schema.ts";
import {
  identity,
  mapBy,
  mapSequential,
  requiredMapValue,
  sameOrder,
} from "#fp";
import {
  PREVIEW_CHILD_CATEGORIES,
  PREVIEW_ROOT_CATEGORIES,
  type PreviewCategory,
} from "#scripts/preview/fixtures.ts";
import { namedStep } from "#scripts/preview/steps.ts";
import {
  type AdminApiTransport,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";

type EnsuredCategory = {
  id: number;
  line: string;
  name: string;
};

/** The example item ids a preview category can link to. */
export type CategorySeedLinks = {
  readonly groupId: number;
  readonly listingId: number;
};

const matchesCategory = (
  existing: AdminApiCategory,
  spec: PreviewCategory,
  parentId: number | null,
  listingIds: readonly number[],
  groupIds: readonly number[],
): boolean =>
  existing.description === spec.description &&
  existing.parent_category_id === parentId &&
  sameOrder(existing.listing_ids, listingIds) &&
  sameOrder(existing.group_ids, groupIds);

/** Ensure one category exists with its expected parent, description, and
 * listing and group links. */
const ensureOneCategory = (
  transport: AdminApiTransport,
  byName: ReadonlyMap<string, AdminApiCategory>,
  spec: PreviewCategory,
  parentId: number | null,
  links: CategorySeedLinks,
): Promise<EnsuredCategory> => {
  const listingIds = spec.linkedToListing ? [links.listingId] : [];
  const groupIds = spec.linkedToGroup ? [links.groupId] : [];
  const body = {
    description: spec.description,
    group_ids: groupIds,
    listing_ids: listingIds,
    parent_category_id: parentId,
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
    if (matchesCategory(existing, spec, parentId, listingIds, groupIds)) {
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

/** Ensure every preview category exists, with parent-child, listing, and group links. */
export const ensureCategories = async (
  transport: AdminApiTransport,
  links: CategorySeedLinks,
): Promise<string[]> => {
  const { categories } = await adminApiList(
    transport,
    ADMIN_API_RESOURCES.categories,
  );
  const byName = mapBy("name", identity<AdminApiCategory>)(categories);
  const roots = await mapSequential((spec: PreviewCategory) =>
    ensureOneCategory(transport, byName, spec, null, links),
  )(PREVIEW_ROOT_CATEGORIES);
  const rootIds = new Map(roots.map((root) => [root.name, root.id]));
  const children = await mapSequential(
    (spec: (typeof PREVIEW_CHILD_CATEGORIES)[number]) =>
      ensureOneCategory(
        transport,
        byName,
        spec,
        requiredMapValue(rootIds, spec.parent),
        links,
      ),
  )(PREVIEW_CHILD_CATEGORIES);
  return [...roots, ...children].map((entry) => entry.line);
};
