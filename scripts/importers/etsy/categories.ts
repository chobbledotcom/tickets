/** The category tree the Etsy import creates and reuses.
 *
 *  Etsy names one category path per listing, from the top level to the leaf.
 *  The importer mirrors every step of that path as a site category, then links
 *  the listing to each category on the path.
 */

import { requiredMapValue, uniqueBy } from "#fp";
import type { SiteCategory } from "#scripts/importers/etsy/site.ts";
import {
  type AdminApiTransport,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";

/** One category the import needs. `parentKey` is the full path of its parent,
 *  or null at the top level. */
export type CategoryNode = {
  readonly key: string;
  readonly name: string;
  readonly parentKey: string | null;
};

/** The key one category path holds, at any depth. */
export const categoryKey = (path: readonly string[]): string =>
  JSON.stringify(path);

/** The parent and child categories the paths need, parent first. Two rows
 *  that name the same path share one category. */
export const categoryNodes = (
  paths: readonly (readonly string[])[],
): readonly CategoryNode[] =>
  uniqueBy((node: CategoryNode) => node.key)(
    paths.flatMap((path) =>
      path.map((name, index) => ({
        key: categoryKey(path.slice(0, index + 1)),
        name,
        parentKey: index === 0 ? null : categoryKey(path.slice(0, index)),
      })),
    ),
  );

/** The slot one category fills: its name under its parent. */
const categorySlot = (parentId: number | null, name: string): string =>
  JSON.stringify([parentId, name]);

/** What the tree walk made. */
export type CategoryTree = {
  readonly created: number;
  readonly idsByPath: ReadonlyMap<string, number>;
};

/** Create the categories that the site does not hold, then answer each full
 *  path's category id. A category matches on its parent and its name, so a
 *  later run keeps the categories that an earlier run made. */
export const ensureCategoryTree = async (
  transport: AdminApiTransport,
  paths: readonly (readonly string[])[],
  existing: readonly SiteCategory[],
): Promise<CategoryTree> => {
  const idsByPath = new Map<string, number>();
  const slots = new Map(
    existing.map(
      (category) =>
        [categorySlot(category.parentId, category.name), category.id] as const,
    ),
  );
  // single-assignment-ignore: The walk counts each created category.
  let created = 0;
  for (const node of categoryNodes(paths)) {
    const parentId =
      node.parentKey === null
        ? null
        : requiredMapValue(idsByPath, node.parentKey);
    const slot = categorySlot(parentId, node.name);
    const known = slots.get(slot);
    if (known !== undefined) {
      // single-assignment-ignore: The walk records each reused id.
      idsByPath.set(node.key, known);
      continue;
    }
    const { category } = await adminApiWrite(
      transport,
      ADMIN_API_RESOURCES.categories,
      "create",
      undefined,
      {
        description: "",
        name: node.name,
        parent_category_id: parentId,
      },
    );
    // single-assignment-ignore: The walk records each new id.
    idsByPath.set(node.key, category.id);
    // single-assignment-ignore: The walk records each new slot.
    slots.set(slot, category.id);
    // single-assignment-ignore: The walk counts each created category.
    created += 1;
  }
  return { created, idsByPath };
};

/** The category paths one listing links to: its Etsy breadcrumb and each shop
 *  section. A blank path is left out. */
export const categoryPathsFor = (
  categoryPath: readonly string[],
  shopSections: readonly string[],
): readonly (readonly string[])[] => [
  ...(categoryPath.length === 0 ? [] : [categoryPath]),
  ...shopSections.map((section) => [section]),
];

/** The category ids one listing links to, over every path it names. */
export const categoryIdsForRow = (
  categoryPath: readonly string[],
  shopSections: readonly string[],
  idsByPath: ReadonlyMap<string, number>,
): number[] =>
  categoryPathsFor(categoryPath, shopSections).flatMap((path) =>
    path.map((_, index) =>
      requiredMapValue(idsByPath, categoryKey(path.slice(0, index + 1))),
    ),
  );
