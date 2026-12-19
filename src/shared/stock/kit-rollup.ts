// effects: pure
/** Count the parts of one assembled kit, including shared accessories. */

import { pick } from "@std/collections/pick";
import { sortBy } from "@std/collections/sort-by";
import * as v from "valibot";
import { mapBy, mapById, mapNotNullish, requiredMapValue, sumOf } from "#fp";
import { bindFirst } from "#shared/fp-bind.ts";
import { finishOrder } from "#shared/graph.ts";
import {
  type PhysicalTotals,
  type StockKitLink,
  type StockMeasureItem,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import {
  effectiveStockStatus,
  freeStockQuantity,
  type HeldStock,
  holdQuantity,
} from "#shared/stock/holds.ts";
import {
  isStockItemReadyForKit,
  isStockItemReserved,
} from "#shared/stock/machines.ts";
import { UNIT_QUANTITY } from "#shared/stock/primitives.ts";

export const KitBlockerReasonSchema = v.picklist(["short_quantity", "status"]);

/** Why a required accessory blocks a kit from being ready. */
type KitBlockerReason = v.InferOutput<typeof KitBlockerReasonSchema>;

/** One required accessory blocking a kit from being ready. */
export type KitBlocker = Pick<StockMeasureItem, "name" | "sku" | "status"> & {
  readonly availableQuantity: number;
  readonly itemId: number;
  readonly reason: KitBlockerReason;
  readonly requiredQuantity: number;
};

export const KitReadinessKindSchema = v.picklist([
  "complete",
  "incomplete",
  "no_accessories",
]);
export type KitReadinessKind = v.InferOutput<typeof KitReadinessKindSchema>;

/** A hold counts once per required accessory, even during a repair. */
type KitCounts = {
  readonly optionalCount: number;
  readonly ready: number;
  readonly reservedCount: number;
  readonly total: number;
};

const NO_ACCESSORIES_READINESS = {
  blocking: [],
  kind: "no_accessories",
  optionalCount: 0,
  ready: 0,
  reservedCount: 0,
  total: 0,
} as const;

/** Readiness state of one item's kit. */
type KitReadiness =
  | typeof NO_ACCESSORIES_READINESS
  | (KitCounts & {
      readonly blocking: readonly [];
      readonly kind: "complete";
    })
  | (KitCounts & {
      readonly blocking: readonly KitBlocker[];
      readonly kind: "incomplete";
    });

/** Full rollup for one assembled kit rooted at a stock item. */
export type KitRollup = PhysicalTotals & {
  readonly readiness: KitReadiness;
};

type KitItem = StockMeasureItem & { readonly heldQuantity?: number };
type KitStatusItem = Pick<
  KitItem,
  "heldQuantity" | "id" | "quantity" | "status"
>;

export const heldQuantityByItem = mapBy("stockItemId", holdQuantity);

export const showStockAvailability =
  (heldIds: Pick<ReadonlySet<number>, "has">) =>
  <Item extends KitStatusItem>(item: Item): Item => {
    const status = effectiveStockStatus(item.status, heldIds.has(item.id));
    return status === item.status ? item : { ...item, status };
  };

/** A hold must still count when the physical status hides Reserved. */
export const withKitHolds =
  (totals: ReadonlyMap<number, number>) =>
  <Item extends KitStatusItem>(item: Item) => {
    const heldQuantity = totals.get(item.id);
    if (heldQuantity === undefined) return item;
    const status = effectiveStockStatus(item.status, true);
    return { ...item, heldQuantity, status };
  };

export const kitAvailability = (
  items: readonly StockMeasureItem[],
  holds: readonly HeldStock[],
): readonly KitItem[] => {
  if (holds.length === 0) return items;
  const totals = heldQuantityByItem(holds);
  return items.map(withKitHolds(totals));
};

type Demand = {
  readonly all: number;
  readonly required: number;
};

const ONE_KIT: Demand = { all: 1, required: 1 };
const NO_PARTS: ReadonlyMap<number, Demand> = new Map();

/** Optional paths add to the assembled load but never to the required count. */
const addPath = (
  current: Demand | undefined,
  parent: Demand,
  link: StockKitLink,
): Demand => {
  const units = link.quantityRequired;
  const all = (current?.all ?? 0) + parent.all * units;
  // Required paths form a subset of all paths, and all quantities are positive.
  if (!Number.isSafeInteger(all)) {
    throw new RangeError(
      `The kit quantity for stock item ${link.accessoryItemId} exceeds the safe integer limit`,
    );
  }
  return {
    all,
    required:
      (current?.required ?? 0) +
      (link.requiredInKit ? parent.required * units : 0),
  };
};

const linksByParent = (links: readonly StockKitLink[]) =>
  Map.groupBy(links, (link) => link.parentItemId);

/** A shared accessory passes its full count to its children exactly once. */
const countKit = (
  outgoing: ReturnType<typeof linksByParent>,
  rootId: number,
) => {
  if (!outgoing.has(rootId)) return NO_PARTS;
  const linksFrom = (id: number) => outgoing.get(id) ?? [];
  const demand = new Map<number, Demand>();
  const visited = new Set<number>();
  const children = (id: number) =>
    linksFrom(id).map((link) => link.accessoryItemId);
  for (const id of finishOrder([rootId], children)) {
    // single-assignment-ignore: A link to a visited item proves a loop.
    visited.add(id);
    const parent = id === rootId ? ONE_KIT : requiredMapValue(demand, id);
    for (const link of linksFrom(id)) {
      const child = link.accessoryItemId;
      if (visited.has(child)) {
        throw new Error(`The kit links of stock item ${rootId} form a loop`);
      }
      // single-assignment-ignore: Keep one exact total per reachable item.
      demand.set(child, addPath(demand.get(child), parent, link));
    }
  }
  return demand;
};

/** Null means that the status blocks the part. An empty batch can still
 *  have the status Available. */
const kitQuantityOrNull = (
  item: KitStatusItem,
  reservedCountsAsReady: boolean,
): number | null => {
  if (isStockItemReadyForKit(item, reservedCountsAsReady)) return item.quantity;
  if (item.heldQuantity === undefined) return null;
  const free = freeStockQuantity(item, item.heldQuantity);
  return free === 0 ? null : free;
};

/** A list needs no labels, blocker descriptions or measurements. */
export const kitReadinessFor = (
  accessories: ReadonlyMap<number, KitStatusItem>,
  links: readonly StockKitLink[],
  reservedCountsAsReady: boolean,
) => {
  const outgoing = linksByParent(links);
  return mapById(({ id: rootId }: { id: number }): KitReadinessKind => {
    const demand = countKit(outgoing, rootId);
    if (demand.size === 0) return "no_accessories";
    for (const [id, { required }] of demand) {
      const item = requiredMapValue(accessories, id);
      if (required === 0) continue;
      if (required > (kitQuantityOrNull(item, reservedCountsAsReady) ?? 0)) {
        return "incomplete";
      }
    }
    return "complete";
  });
};

type KitMember = {
  readonly item: KitItem;
  readonly required: number;
};

const blockerOrNull = (
  reservedCountsAsReady: boolean,
  { item, required }: KitMember,
): KitBlocker | null => {
  const quantity = kitQuantityOrNull(item, reservedCountsAsReady);
  if (quantity !== null && quantity >= required) return null;
  return {
    ...pick(item, ["name", "sku", "status"]),
    availableQuantity: quantity ?? 0,
    itemId: item.id,
    reason: quantity === null ? "status" : "short_quantity",
    requiredQuantity: required,
  };
};

const blockerFor = bindFirst(blockerOrNull);
const reservedCount = sumOf(({ item }: KitMember) =>
  Number(item.heldQuantity !== undefined || isStockItemReserved(item)),
);

const readinessOf = (
  members: readonly KitMember[],
  reservedCountsAsReady: boolean,
): KitReadiness => {
  const required = members.filter((member) => member.required > 0);
  const blockers = mapNotNullish(blockerFor(reservedCountsAsReady))(required);
  const blocking = sortBy(blockers, (blocker) => blocker.itemId);
  const counts: KitCounts = {
    optionalCount: members.length - required.length,
    ready: required.length - blocking.length,
    reservedCount: reservedCount(required),
    total: required.length,
  };
  return blocking.length === 0
    ? { ...counts, blocking: [], kind: "complete" }
    : { ...counts, blocking, kind: "incomplete" };
};

const kitRollupFrom = (
  summary: PhysicalTotals,
  readiness: KitReadiness,
): KitRollup => ({
  ...pick(summary, ["footprintCm2", "volumeCm3", "weightG"]),
  readiness,
});

const EMPTY_KIT_ROLLUP: KitRollup = kitRollupFrom(
  summarizeStockCollection([]),
  NO_ACCESSORIES_READINESS,
);

/** A delete can remove the root before this read. A missing accessory is
 *  broken data and must fail the read. */
export const kitRollupFor = (
  rootId: number,
  itemsById: ReadonlyMap<number, KitItem>,
  links: readonly StockKitLink[],
  reservedCountsAsReady: boolean,
): KitRollup => {
  const root = itemsById.get(rootId);
  if (root === undefined) return EMPTY_KIT_ROLLUP;
  const demand = countKit(linksByParent(links), rootId);
  const members = Array.from(demand, ([id, { all, required }]) => ({
    item: requiredMapValue(itemsById, id),
    quantity: all,
    required,
  }));
  const summary = summarizeStockCollection(
    [
      { ...root, quantity: UNIT_QUANTITY },
      ...members.map(({ item, quantity }) => ({ ...item, quantity })),
    ],
    links,
    "assembled",
  );
  return kitRollupFrom(
    summary,
    members.length === 0
      ? NO_ACCESSORIES_READINESS
      : readinessOf(members, reservedCountsAsReady),
  );
};
