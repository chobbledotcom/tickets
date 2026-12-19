/** Keep stock by SKU, locations by path and pools by name across deploys. */

import * as v from "valibot";
import { mapSequential, requiredMapValue } from "#fp";
import { hireUnitStatuses } from "#scripts/preview/hires.ts";
import {
  type Ensured,
  ensuredIdByKey,
  field,
  type KeyedRow,
  linesOf,
  pairEnsured,
  type RootItem,
  type RootSeeder,
  recordLines,
  warehouseRecordLine,
} from "#scripts/preview/records.ts";
import { foldInOrder, namedStep } from "#scripts/preview/steps.ts";
import {
  PREVIEW_STOCK_ACCESSORIES,
  PREVIEW_STOCK_ATTRIBUTE,
  PREVIEW_STOCK_ITEMS,
  PREVIEW_STOCK_LISTINGS,
  PREVIEW_STOCK_LOCATIONS,
  PREVIEW_STOCK_POOL,
  PREVIEW_STOCK_POOL_LISTINGS,
  PREVIEW_STOCK_POOLS,
} from "#scripts/preview/stock-fixtures.ts";
import {
  type AdminApiTransport,
  adminApiChildCall,
  adminApiChildCreate,
  adminApiCustomRoute,
  type adminApiList,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { stockItemApi } from "#shared/admin-api-stock.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireSuccess } from "#shared/result.ts";
import type {
  StatusPlanner,
  StoredStatus,
} from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const LOCATIONS = ADMIN_API_RESOURCES["stock-locations"];
const ITEMS = ADMIN_API_RESOURCES["stock-items"];
const POOLS = ADMIN_API_RESOURCES["stock-pools"];

type StockResource = typeof LOCATIONS | typeof ITEMS;
type RevisionRow = {
  readonly id: number;
  readonly revision: number;
  readonly status: string;
};

export type SeededStock = ReadonlyMap<string, Ensured<RevisionRow>>;

/** Run `events` from `machine.start`, returning the landing status and each
 *  `[from, to]` status change in order. Throws when any event is refused. */
export const planStatusTrail = <Status extends string, Event extends string>(
  machine: StatusPlanner<Status, Event>,
  events: readonly NoInfer<Event>[],
): {
  readonly status: Status;
  readonly trail: readonly [Status, Status][];
} => {
  const end = events.reduce<{
    readonly current: StoredStatus<Status>;
    readonly trail: readonly [Status, Status][];
  }>(
    ({ current, trail }, event) => {
      const next = requireSuccess(
        machine.plan(current, { event, revision: current.revision }),
        `Preview event ${event} refused from ${current.status}`,
      );
      return {
        current: next,
        trail: [...trail, [current.status, next.status]],
      };
    },
    { current: { revision: 1, status: machine.start }, trail: [] },
  );
  return { status: end.current.status, trail: end.trail };
};

/** The warning for a kept record whose status differs from the example. */
const keptStatusLine = (
  noun: string,
  key: string,
  actual: string,
  expected: string,
): string =>
  // Retired is final, so no status control can restore the example.
  actual === "retired"
    ? `Warning: ${noun} ${key} is retired. Delete the record in the warehouse. The next deploy creates it again.`
    : `Warning: ${noun} ${key} kept status ${actual}. The example needs ${expected}. To match the example, set the status in the warehouse.`;

/** Reserved is an available item with a live hold or hire reservation. */
const physicalStatus = (status: string) =>
  status === "reserved" ? "available" : status;

const matchesStatus = (
  entry: StockResource,
  key: string,
  status: string,
  expected: string,
) =>
  physicalStatus(status) === expected ||
  (entry === ITEMS && hireUnitStatuses.get(key) === status);

/** Build the ensure + transition operations for one stock resource kind. */
const stockKindFor =
  (transport: AdminApiTransport, seed: RootSeeder) =>
  <
    Entry extends StockResource,
    const Key extends string,
    Row extends KeyedRow<Key> & RevisionRow,
    Status extends string,
    Event extends string,
  >(
    entry: Entry,
    keyField: Key,
    noun: string,
    machine: StatusPlanner<Status, Event>,
    list: (
      answer: Awaited<ReturnType<typeof adminApiList<Entry>>>,
    ) => readonly Row[],
    unwrap: (answer: v.InferOutput<Entry["singleSchema"]>) => Row,
  ) => ({
    ensure: async <Item extends { readonly events: readonly Event[] }>(
      specs: readonly Item[],
      keyOf: (item: Item) => string,
      bodyOf: (item: Item) => RootItem<Entry>["body"],
    ) => {
      const ensured = await seed(entry, keyField, list, unwrap).many(
        specs.map((item) => {
          const key = keyOf(item);
          return {
            body: bodyOf(item),
            key,
            lines: recordLines(noun, key),
          };
        }),
      );
      return pairEnsured(specs, ensured).map(({ ensured: found, spec }) => ({
        ensured: found,
        events: spec.events,
        key: found.key,
      }));
    },
    transition: (
      records: readonly {
        readonly ensured: Ensured<Row>;
        readonly events: readonly Event[];
        readonly key: string;
      }[],
    ): Promise<string[]> =>
      mapSequential(({ ensured, events, key }: (typeof records)[number]) => {
        if (!ensured.created) {
          const actual = ensured.row.status;
          const expected = planStatusTrail(machine, events).status;
          return Promise.resolve(
            matchesStatus(entry, key, actual, expected)
              ? ensured.line
              : keptStatusLine(noun, key, actual, expected),
          );
        }
        if (events.length === 0) return Promise.resolve(ensured.line);
        return namedStep(key, async () => {
          const finalRow = await foldInOrder(
            ensured.row,
            async (current, event: string) =>
              unwrap(
                v.parse(
                  entry.singleSchema,
                  await adminApiCustomRoute(
                    transport,
                    entry,
                    "transition",
                    current.id,
                    {},
                    { event, revision: current.revision },
                  ),
                ),
              ),
          )(events);
          return warehouseRecordLine(noun, key, true, finalRow.status);
        });
      })(records),
  });

/** The report line for one seeded stock link (kit, item listing, or pool listing). */
export const stockLinkLine = (
  noun: "Kit link" | "Listing link" | "Pool link",
  source: string,
  target: string,
  attached: boolean,
): string =>
  `${noun} ${source} -> ${target} ${attached ? "attached" : "kept"}.`;

/** Group preview stock links by their source SKU in seed execution order. */
export const groupLinksBySku = <
  Key extends string,
  Link extends Readonly<Record<Key, string>>,
>(
  links: readonly Link[],
  skuKey: Key,
): Map<string, Link[]> => Map.groupBy(links, (link) => link[skuKey]);

const linkedIds =
  <S extends v.GenericSchema>(
    schema: S,
    select: (body: v.InferOutput<S>) => number[],
  ) =>
  (raw: unknown) =>
    select(v.parse(schema, raw));

const listingKind = (
  entry: typeof ITEMS | typeof POOLS,
  noun: "Pool link" | "Listing link",
) => ({
  entry,
  noun,
  readIds: linkedIds(entry.custom.listings.responseSchema, (body) =>
    body.listings.map((link) => link.listing_id),
  ),
  route: "listings",
});

const LINK_KINDS = {
  accessories: {
    entry: ITEMS,
    noun: "Kit link",
    readIds: linkedIds(stockItemApi.custom.accessories.responseSchema, (body) =>
      body.accessories.map((link) => link.accessory_item_id),
    ),
    route: "accessories",
  },
  listings: listingKind(ITEMS, "Listing link"),
  pools: listingKind(POOLS, "Pool link"),
} as const;

/** Read each existing source once. Keep existing links and skip retired items. */
const ensureStockLinks = async <Link>(
  transport: AdminApiTransport,
  sourceIds: ReadonlyMap<string, number>,
  createdIds: ReadonlySet<number>,
  kind: keyof typeof LINK_KINDS,
  grouped: ReadonlyMap<string, readonly Link[]>,
  targetIdByKey: ReadonlyMap<string, number>,
  targetKeyOf: (link: Link) => string,
  bodyOf: (link: Link, targetId: number) => Record<string, unknown>,
  isRetired: (itemId: number, targetId: number) => boolean,
): Promise<string[]> => {
  const { entry, noun, readIds, route } = LINK_KINDS[kind];
  const groups = await mapSequential(
    async ([source, links]: readonly [string, readonly Link[]]) => {
      const itemId = requiredMapValue(sourceIds, source);
      const existingIds = createdIds.has(itemId)
        ? new Set<number>()
        : new Set(
            readIds(await adminApiCustomRoute(transport, entry, route, itemId)),
          );
      return mapSequential(async (link: Link) => {
        const targetKey = targetKeyOf(link);
        const targetId = requiredMapValue(targetIdByKey, targetKey);
        if (existingIds.has(targetId)) {
          return stockLinkLine(noun, source, targetKey, false);
        }
        if (isRetired(itemId, targetId)) {
          return `Warning: ${noun} ${source} -> ${targetKey} skipped while a stock item is retired.`;
        }
        await namedStep(`${source} -> ${targetKey}`, () =>
          adminApiChildCall(
            transport,
            entry,
            "create",
            route,
            itemId,
            undefined,
            bodyOf(link, targetId),
          ),
        );
        return stockLinkLine(noun, source, targetKey, true);
      })(links);
    },
  )([...grouped.entries()]);
  return groups.flat();
};

/** Ensure the stock-scoped preview attribute and its options exist, returning
 *  each option id keyed by text. */
const ensureStockAttribute = async (
  transport: AdminApiTransport,
  seed: RootSeeder,
): Promise<{
  readonly line: string;
  readonly optionIdByText: Map<string, number>;
}> => {
  const attributes = ADMIN_API_RESOURCES.attributes;
  const ensured = await seed(
    attributes,
    "name",
    field("attributes"),
    field("attribute"),
  ).one({
    body: {
      name: PREVIEW_STOCK_ATTRIBUTE.name,
      scope: PREVIEW_STOCK_ATTRIBUTE.scope,
    },
    key: PREVIEW_STOCK_ATTRIBUTE.name,
    lines: recordLines("Attribute", PREVIEW_STOCK_ATTRIBUTE.name),
  });
  const finalAttribute = await foldInOrder(
    ensured.row,
    async (current, text: string) =>
      current.options.some((option) => option.text === text)
        ? current
        : (
            await adminApiChildCreate(
              transport,
              attributes,
              "options",
              current.id,
              { text },
            )
          ).attribute,
  )(PREVIEW_STOCK_ATTRIBUTE.options);
  return {
    line: ensured.line,
    optionIdByText: new Map(
      finalAttribute.options.map((option) => [option.text, option.id]),
    ),
  };
};

/** Ensure the preview's warehouse locations, stock items, listing links, kit
 *  links, and status moves. Items are placed while newly created locations
 *  are still In use, then locations move to their target statuses. */
export const ensureWarehouse = async ({
  listingIdByName,
  seed,
  transport,
}: {
  listingIdByName: ReadonlyMap<string, number>;
  seed: RootSeeder;
  transport: AdminApiTransport;
}): Promise<{
  readonly firstItemId: number;
  readonly itemsBySku: SeededStock;
  readonly lines: string[];
}> => {
  const stockKind = stockKindFor(transport, seed);
  const locationApi = stockKind(
    LOCATIONS,
    "path",
    "Location",
    STOCK_SYSTEM.machines.location,
    field("stock-locations"),
    field("location"),
  );
  const itemApi = stockKind(
    ITEMS,
    "sku",
    "Stock item",
    STOCK_SYSTEM.machines.item,
    field("stock-items"),
    field("item"),
  );
  const attribute = await ensureStockAttribute(transport, seed);
  const pools = await seed(
    POOLS,
    "name",
    field("stock-pools"),
    field("pool"),
  ).many(
    PREVIEW_STOCK_POOLS.map((pool) => ({
      body: pool,
      key: pool.name,
      lines: recordLines("Stock pool", pool.name),
    })),
  );
  const poolIdByName = ensuredIdByKey(pools);
  const locations = await locationApi.ensure(
    PREVIEW_STOCK_LOCATIONS,
    ({ path }) => path,
    ({ body }) => body,
  );
  const locationIdByPath = ensuredIdByKey(
    locations.map(({ ensured }) => ensured),
  );
  const items = await itemApi.ensure(
    PREVIEW_STOCK_ITEMS,
    ({ body }) => body.sku,
    (item) => ({
      ...item.body,
      ...("attributeOptions" in item
        ? {
            attribute_option_ids: item.attributeOptions.map((text) =>
              requiredMapValue(attribute.optionIdByText, text),
            ),
          }
        : {}),
      location_id: requiredMapValue(locationIdByPath, item.locationPath),
      ...("poolName" in item
        ? { pool_id: requiredMapValue(poolIdByName, item.poolName) }
        : "inPool" in item
          ? { pool_id: requiredMapValue(poolIdByName, PREVIEW_STOCK_POOL.name) }
          : {}),
    }),
  );
  // A retry keeps existing statuses, so finish the moves before any link can fail.
  const itemLines = await itemApi.transition(items);
  const locationLines = await locationApi.transition(locations);
  const itemIdBySku = ensuredIdByKey(items.map(({ ensured }) => ensured));
  const createdItemIds = new Set(
    items
      .filter(({ ensured }) => ensured.created)
      .map(({ ensured }) => ensured.id),
  );
  const createdPoolIds = new Set(
    pools.filter((pool) => pool.created).map((pool) => pool.id),
  );
  const retiredItemIds = new Set(
    items
      .filter(({ ensured }) => ensured.row.status === "retired")
      .map(({ ensured }) => ensured.id),
  );
  const listingLinks = (
    ids: ReadonlyMap<string, number>,
    createdIds: ReadonlySet<number>,
    kind: "listings" | "pools",
    grouped: ReadonlyMap<
      string,
      readonly { listingName: string; quantityRequired: number }[]
    >,
  ) =>
    ensureStockLinks(
      transport,
      ids,
      createdIds,
      kind,
      grouped,
      listingIdByName,
      (link) => link.listingName,
      (link, listingId) => ({
        listing_id: listingId,
        quantity_required: link.quantityRequired,
      }),
      (id) => kind === "listings" && retiredItemIds.has(id),
    );
  const listingLinkLines = await listingLinks(
    itemIdBySku,
    createdItemIds,
    "listings",
    groupLinksBySku(PREVIEW_STOCK_LISTINGS, "itemSku"),
  );
  const poolLinkLines = await listingLinks(
    poolIdByName,
    createdPoolIds,
    "pools",
    groupLinksBySku(PREVIEW_STOCK_POOL_LISTINGS, "poolName"),
  );
  const linkLines = await ensureStockLinks(
    transport,
    itemIdBySku,
    createdItemIds,
    "accessories",
    groupLinksBySku(PREVIEW_STOCK_ACCESSORIES, "parentSku"),
    itemIdBySku,
    (link) => link.accessorySku,
    (link, accessoryId) => ({
      accessory_item_id: accessoryId,
      packed_inside_parent: link.packedInsideParent,
      quantity_required: link.quantityRequired,
      required_in_kit: link.requiredInKit,
    }),
    (itemId, accessoryId) =>
      retiredItemIds.has(itemId) || retiredItemIds.has(accessoryId),
  );
  return {
    firstItemId: requireValue(items[0], "Missing first preview stock item")
      .ensured.id,
    itemsBySku: new Map(items.map(({ ensured }) => [ensured.key, ensured])),
    lines: [
      attribute.line,
      ...linesOf(pools),
      ...locationLines,
      ...itemLines,
      ...listingLinkLines,
      ...poolLinkLines,
      ...linkLines,
    ],
  };
};
