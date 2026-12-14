/**
 * The preview's warehouse example records: locations in a nested tree, stock
 * items linked and unlinked to the example listing, and status moves that
 * populate item history and location states. A later run keeps each existing
 * location (by path) and item (by SKU) without repeating writes.
 */

import * as v from "valibot";
import { requiredMapValue } from "#fp";
import {
  PREVIEW_STOCK_ACCESSORIES,
  PREVIEW_STOCK_ATTRIBUTE,
  PREVIEW_STOCK_ITEMS,
  PREVIEW_STOCK_LISTINGS,
  PREVIEW_STOCK_LOCATIONS,
  PREVIEW_STOCK_POOL_LISTINGS,
  PREVIEW_STOCK_POOLS,
} from "#scripts/preview/fixtures.ts";
import type {
  Ensured,
  KeyedRow,
  RootItem,
  RootSeeder,
} from "#scripts/preview/records.ts";
import { foldInOrder, mapInOrder, namedStep } from "#scripts/preview/steps.ts";
import {
  type AdminApiTransport,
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

/** The report line for one seeded warehouse record. */
export const warehouseRecordLine = (
  noun: string,
  key: string,
  created: boolean,
  movedTo: string | null,
): string => {
  if (!created) return `${noun} ${key} kept.`;
  return movedTo === null
    ? `${noun} ${key} created.`
    : `${noun} ${key} created and set to ${movedTo}.`;
};

/** The warning for a kept record whose status differs from the example. */
export const keptStatusLine = (
  noun: string,
  key: string,
  actual: string,
  expected: string,
): string =>
  // Retired is final, so no status control can restore the example.
  actual === "retired"
    ? `Warning: ${noun} ${key} is retired. Delete the record in the warehouse. The next deploy creates it again.`
    : `Warning: ${noun} ${key} kept status ${actual}. The example needs ${expected}. To match the example, set the status in the warehouse.`;

const pendingLines = (noun: string, key: string) => ({
  created: warehouseRecordLine(noun, key, true, null),
  kept: warehouseRecordLine(noun, key, false, null),
});

const field =
  <Key extends string>(key: Key) =>
  <Value>(row: Readonly<Record<Key, Value>>): Value =>
    row[key];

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
            lines: pendingLines(noun, key),
          };
        }),
      );
      return specs.map((item, index) => ({
        ensured: requireValue(
          ensured[index],
          `Missing ensured ${noun} ${keyOf(item)}`,
        ),
        events: item.events,
        key: keyOf(item),
      }));
    },
    transition: (
      records: readonly {
        readonly ensured: Ensured<Row>;
        readonly events: readonly Event[];
        readonly key: string;
      }[],
    ): Promise<string[]> =>
      mapInOrder(records, ({ ensured, events, key }) => {
        if (!ensured.created) {
          const actual = ensured.row.status;
          const expected = planStatusTrail(machine, events).status;
          return Promise.resolve(
            actual === expected
              ? ensured.line
              : keptStatusLine(noun, key, actual, expected),
          );
        }
        if (events.length === 0) return Promise.resolve(ensured.line);
        return namedStep(key, async () => {
          const finalRow = await foldInOrder(
            events,
            ensured.row,
            async (current, event) =>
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
          );
          return warehouseRecordLine(noun, key, true, finalRow.status);
        });
      }),
  });

/** The report line for one seeded stock link (kit, item listing, or pool listing). */
export const stockLinkLine = (
  noun: "Kit link" | "Listing link" | "Pool link",
  source: string,
  target: string,
  attached: boolean,
): string =>
  `${noun} ${source} -> ${target} ${attached ? "attached" : "kept"}.`;

const linkKind = <const Noun extends "Kit link" | "Listing link", Parsed>(
  noun: Noun,
  schema: v.GenericSchema<unknown, Parsed>,
  idsOf: (parsed: Parsed) => number[],
) => ({
  noun,
  readIds: (raw: unknown): number[] => idsOf(v.parse(schema, raw)),
});

const ITEM_LINK_KINDS = {
  accessories: linkKind(
    "Kit link",
    stockItemApi.custom.accessories.responseSchema,
    (body) => body.accessories.map((link) => link.accessory_item_id),
  ),
  listings: linkKind(
    "Listing link",
    stockItemApi.custom.listings.responseSchema,
    (body) => body.listings.map((link) => link.listing_id),
  ),
} as const;

/** Group preview stock links by their source SKU in seed execution order. */
export const groupLinksBySku = <
  Key extends string,
  Link extends Readonly<Record<Key, string>>,
>(
  links: readonly Link[],
  skuKey: Key,
): Map<string, Link[]> => Map.groupBy(links, (link) => link[skuKey]);

/** Attach every grouped item child link that is not already present, skipping
 *  links whose stock item is retired. */
const ensureItemLinks = async <
  Link,
  Route extends keyof typeof ITEM_LINK_KINDS,
>(
  transport: AdminApiTransport,
  itemIdBySku: ReadonlyMap<string, number>,
  route: Route,
  grouped: ReadonlyMap<string, readonly Link[]>,
  targetIdByKey: ReadonlyMap<string, number>,
  targetKeyOf: (link: Link) => string,
  bodyOf: (link: Link, targetId: number) => Record<string, unknown>,
  isRetired: (itemId: number, targetId: number) => boolean,
): Promise<string[]> => {
  const { noun, readIds } = ITEM_LINK_KINDS[route];
  const groups = await mapInOrder(
    [...grouped.entries()],
    async ([sku, links]) => {
      const itemId = requiredMapValue(itemIdBySku, sku);
      const existingIds = new Set(
        readIds(await adminApiCustomRoute(transport, ITEMS, route, itemId)),
      );
      return mapInOrder(links, async (link) => {
        const targetKey = targetKeyOf(link);
        const targetId = requiredMapValue(targetIdByKey, targetKey);
        if (existingIds.has(targetId)) {
          return stockLinkLine(noun, sku, targetKey, false);
        }
        if (isRetired(itemId, targetId)) {
          return `Warning: ${noun} ${sku} -> ${targetKey} skipped while a stock item is retired.`;
        }
        await namedStep(`${sku} -> ${targetKey}`, () =>
          adminApiChildCreate(
            transport,
            ITEMS,
            route,
            itemId,
            bodyOf(link, targetId),
          ),
        );
        return stockLinkLine(noun, sku, targetKey, true);
      });
    },
  );
  return groups.flat();
};

const idByKey = (
  records: readonly {
    readonly ensured: { readonly id: number };
    readonly key: string;
  }[],
): Map<string, number> =>
  new Map(records.map(({ ensured, key }) => [key, ensured.id]));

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
    ({ attributes: rows }) => rows,
    ({ attribute }) => attribute,
  ).one({
    body: {
      name: PREVIEW_STOCK_ATTRIBUTE.name,
      scope: PREVIEW_STOCK_ATTRIBUTE.scope,
    },
    key: PREVIEW_STOCK_ATTRIBUTE.name,
    lines: {
      created: `Attribute ${PREVIEW_STOCK_ATTRIBUTE.name} created.`,
      kept: `Attribute ${PREVIEW_STOCK_ATTRIBUTE.name} kept.`,
    },
  });
  const finalAttribute = await foldInOrder(
    PREVIEW_STOCK_ATTRIBUTE.options,
    ensured.row,
    async (current, text) =>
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
  );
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
      lines: pendingLines("Stock pool", pool.name),
    })),
  );
  const poolIdByName = new Map(pools.map((pool) => [pool.row.name, pool.id]));
  const locations = await locationApi.ensure(
    PREVIEW_STOCK_LOCATIONS,
    ({ path }) => path,
    ({ body }) => body,
  );
  const locationIdByPath = idByKey(locations);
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
        : {}),
    }),
  );
  // A retry keeps existing statuses, so finish the moves before any link can fail.
  const itemLines = await itemApi.transition(items);
  const locationLines = await locationApi.transition(locations);
  const itemIdBySku = idByKey(items);
  const retiredItemIds = new Set(
    items
      .filter(({ ensured }) => ensured.row.status === "retired")
      .map(({ ensured }) => ensured.id),
  );
  const listingLinkLines = await ensureItemLinks(
    transport,
    itemIdBySku,
    "listings",
    groupLinksBySku(PREVIEW_STOCK_LISTINGS, "itemSku"),
    listingIdByName,
    (link) => link.listingName,
    (link, listingId) => ({
      listing_id: listingId,
      quantity_required: link.quantityRequired,
    }),
    (itemId) => retiredItemIds.has(itemId),
  );
  const poolLinkLines = await mapInOrder(
    PREVIEW_STOCK_POOL_LISTINGS,
    async ({ listingName, poolName, quantityRequired }) => {
      const poolId = requiredMapValue(poolIdByName, poolName);
      const listingId = requiredMapValue(listingIdByName, listingName);
      const current = v.parse(
        POOLS.custom.listings.responseSchema,
        await adminApiCustomRoute(transport, POOLS, "listings", poolId),
      );
      if (current.listings.some((link) => link.listing_id === listingId)) {
        return stockLinkLine("Pool link", poolName, listingName, false);
      }
      await namedStep(`${poolName} -> ${listingName}`, () =>
        adminApiChildCreate(transport, POOLS, "listings", poolId, {
          listing_id: listingId,
          quantity_required: quantityRequired,
        }),
      );
      return stockLinkLine("Pool link", poolName, listingName, true);
    },
  );
  const linkLines = await ensureItemLinks(
    transport,
    itemIdBySku,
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
    lines: [
      attribute.line,
      ...pools.map((pool) => pool.line),
      ...locationLines,
      ...itemLines,
      ...listingLinkLines,
      ...poolLinkLines,
      ...linkLines,
    ],
  };
};
