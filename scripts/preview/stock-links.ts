import * as v from "valibot";
import { mapSequential, requiredMapValue } from "#fp";
import { namedStep } from "#scripts/preview/steps.ts";
import {
  PREVIEW_POOL_LISTING,
  PREVIEW_STOCK_ACCESSORIES,
  PREVIEW_STOCK_LISTINGS,
  PREVIEW_STOCK_POOL,
} from "#scripts/preview/stock-fixtures.ts";
import {
  AdminApiError,
  type AdminApiTransport,
  adminApiChildCall,
  adminApiCustomRoute,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { ImpactConflictSchema } from "#shared/stock/impact-wire.ts";

const items = ADMIN_API_RESOURCES["stock-items"];
const pools = ADMIN_API_RESOURCES["stock-pools"];

type LinkLabel = "Kit link" | "Listing link";

export const stockLinkLine = (
  noun: LinkLabel,
  source: string,
  target: string,
  attached: boolean,
): string =>
  `${noun} ${source} -> ${target} ${attached ? "attached" : "kept"}.`;

export const groupLinksBySku = <
  Key extends string,
  Link extends Readonly<Record<Key, string>>,
>(
  links: readonly Link[],
  skuKey: Key,
): Map<string, Link[]> => Map.groupBy(links, (link) => link[skuKey]);

type Ids = ReadonlyMap<string, number>;

const linkedIds =
  <Key extends string, Id extends string>(
    schema: v.GenericSchema<unknown, Record<Key, Record<Id, number>[]>>,
    key: Key,
    id: Id,
  ) =>
  (raw: unknown) =>
    v.parse(schema, raw)[key].map((link) => link[id]);

/** A deploy cannot confirm a change to a booking on behalf of staff. */
const attachExample = async (
  label: string,
  attach: () => Promise<unknown>,
  success: string,
) => {
  try {
    await attach();
  } catch (error) {
    if (
      error instanceof AdminApiError &&
      v.is(ImpactConflictSchema, error.data)
    ) {
      return `Warning: ${label} needs confirmation. Review the change in the warehouse.`;
    }
    throw error;
  }
  return success;
};

/** Keep each link that an operator already set, including its quantity. */
export const seedStockLinks = async (
  transport: AdminApiTransport,
  itemIds: Ids,
  poolId: number,
  listingIds: Ids,
  retired: ReadonlySet<number>,
) => {
  const ensure = async <Link>(spec: {
    noun: LinkLabel;
    entry: typeof items | typeof pools;
    route: "accessories" | "listings";
    groups: ReadonlyMap<string, readonly Link[]>;
    sources: Ids;
    targets: Ids;
    targetOf: (link: Link) => string;
    ids: (raw: unknown) => number[];
    body: (link: Link, target: number) => Record<string, unknown>;
  }) => {
    const { noun, entry, route } = spec;
    const groups = await mapSequential(
      async ([source, links]: readonly [string, readonly Link[]]) => {
        const id = requiredMapValue(spec.sources, source);
        const current = await adminApiCustomRoute(transport, entry, route, id);
        const existing = new Set(spec.ids(current));
        return mapSequential(async (link: Link) => {
          const key = spec.targetOf(link);
          const target = requiredMapValue(spec.targets, key);
          if (existing.has(target))
            return stockLinkLine(noun, source, key, false);
          if (
            (entry === items && retired.has(id)) ||
            (route === "accessories" && retired.has(target))
          ) {
            return `Warning: ${noun} ${source} -> ${key} skipped while a stock item is retired.`;
          }
          const label = `${source} -> ${key}`;
          const attach = () =>
            adminApiChildCall(
              transport,
              entry,
              "create",
              route,
              id,
              undefined,
              spec.body(link, target),
            );
          return namedStep(label, () =>
            attachExample(
              label,
              attach,
              stockLinkLine(noun, source, key, true),
            ),
          );
        })(links);
      },
    )([...spec.groups]);
    return groups.flat();
  };

  const listings = (
    entry: typeof items | typeof pools,
    sources: Ids,
    groups: ReadonlyMap<
      string,
      readonly { listingName: string; quantityRequired: number }[]
    >,
  ) =>
    ensure({
      body: (link, listing_id) => ({
        listing_id,
        quantity_required: link.quantityRequired,
      }),
      entry,
      groups,
      ids: linkedIds(
        entry.custom.listings.responseSchema,
        "listings",
        "listing_id",
      ),
      noun: "Listing link",
      route: "listings",
      sources,
      targetOf: (link) => link.listingName,
      targets: listingIds,
    });
  const poolName = PREVIEW_STOCK_POOL.name;
  return [
    ...(await listings(
      items,
      itemIds,
      groupLinksBySku(PREVIEW_STOCK_LISTINGS, "itemSku"),
    )),
    ...(await listings(
      pools,
      new Map([[poolName, poolId]]),
      new Map([[poolName, [PREVIEW_POOL_LISTING]]]),
    )),
    ...(await ensure({
      body: (link, accessory_item_id) => ({
        accessory_item_id,
        packed_inside_parent: link.packedInsideParent,
        quantity_required: link.quantityRequired,
        required_in_kit: link.requiredInKit,
      }),
      entry: items,
      groups: groupLinksBySku(PREVIEW_STOCK_ACCESSORIES, "parentSku"),
      ids: linkedIds(
        items.custom.accessories.responseSchema,
        "accessories",
        "accessory_item_id",
      ),
      noun: "Kit link",
      route: "accessories",
      sources: itemIds,
      targetOf: (link) => link.accessorySku,
      targets: itemIds,
    })),
  ];
};
