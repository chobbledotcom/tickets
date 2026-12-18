// effects: pure
/** Pure DAG kit rollups and readiness evaluation for assembled stock kits.
 *  Runs in O(V + E) topological order over reachable kit accessories. */

import { pick } from "@std/collections/pick";
import * as v from "valibot";
import { mapNotNullish, requiredMapValue } from "#fp";
import { finishOrder } from "#shared/graph.ts";
import {
  type PhysicalTotals,
  type StockKitLink,
  type StockMeasureItem,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import {
  isStockItemReadyForKit,
  isStockItemReserved,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import { UNIT_QUANTITY } from "#shared/stock/primitives.ts";

export const KitBlockerReasonSchema = v.picklist(["short_quantity", "status"]);

/** Why a required accessory blocks a kit from being ready. */
type KitBlockerReason = v.InferOutput<typeof KitBlockerReasonSchema>;

/** One required accessory blocking a kit from being ready. */
export type KitBlocker = {
  readonly availableQuantity: number;
  readonly itemId: number;
  readonly name: string;
  readonly reason: KitBlockerReason;
  readonly requiredQuantity: number;
  readonly sku: string;
  readonly status: StockItemStatus;
};

export const KitReadinessKindSchema = v.picklist([
  "complete",
  "incomplete",
  "no_accessories",
  "quantity_overflow",
]);
export type KitReadinessKind = v.InferOutput<typeof KitReadinessKindSchema>;

/** The counts that every kit with accessories states. `reservedCount` counts
 *  the required accessories with the reserved status, whether or not the
 *  warehouse setting counts them as ready. */
type KitCounts = {
  readonly optionalCount: number;
  readonly ready: number;
  readonly reservedCount: number;
  readonly total: number;
};

/** Readiness state of one item's kit. */
type KitReadiness =
  | {
      readonly blocking: readonly [];
      readonly kind: "no_accessories" | "quantity_overflow";
      readonly optionalCount: 0;
      readonly ready: 0;
      readonly reservedCount: 0;
      readonly total: 0;
    }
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

export type KitStatusItem = Pick<
  StockMeasureItem,
  "id" | "quantity" | "status"
>;

type Demand = {
  readonly all: bigint;
  readonly required: bigint;
};

const ONE_KIT: Demand = { all: 1n, required: 1n };

/** Optional paths add to the assembled load but never to the required count. */
const addPath = (
  current: Demand | undefined,
  parent: Demand,
  link: StockKitLink,
): Demand => {
  const units = BigInt(link.quantityRequired);
  return {
    all: (current?.all ?? 0n) + parent.all * units,
    required:
      (current?.required ?? 0n) +
      (link.requiredInKit ? parent.required * units : 0n),
  };
};

/** A shared accessory passes its full count to its children exactly once. */
const countKit = (
  rootId: number,
  linksFrom: (id: number) => readonly StockKitLink[],
) => {
  const demand = new Map<number, Demand>();
  const visited = new Set<number>();
  const children = (id: number) =>
    linksFrom(id).map((link) => link.accessoryItemId);
  const visit = (id: number) => {
    // single-assignment-ignore: A link to a visited item proves a loop.
    visited.add(id);
    const parent = id === rootId ? ONE_KIT : requiredMapValue(demand, id);
    for (const link of linksFrom(id)) {
      const child = link.accessoryItemId;
      if (visited.has(child)) {
        throw new Error(`The kit links of stock item ${rootId} form a loop`);
      }
      const total = addPath(demand.get(child), parent, link);
      // All counts are positive. Required paths form a subset of all paths.
      if (total.all > Number.MAX_SAFE_INTEGER) return false;
      // single-assignment-ignore: Keep one exact total per reachable item.
      demand.set(child, total);
    }
    return true;
  };
  return finishOrder([rootId], children).every(visit)
    ? demand
    : "quantity_overflow";
};

const kitDemandOf = (links: readonly StockKitLink[]) => {
  const outgoing = Map.groupBy(links, (link) => link.parentItemId);
  const linksFrom = (id: number) => outgoing.get(id) ?? [];
  return (rootId: number) =>
    outgoing.has(rootId) ? countKit(rootId, linksFrom) : "no_accessories";
};

const blockerReasonOrNull = (
  item: KitStatusItem,
  required: bigint,
  reservedCountsAsReady: boolean,
): KitBlockerReason | null => {
  if (required === 0n) return null;
  if (!isStockItemReadyForKit(item, reservedCountsAsReady)) return "status";
  return item.quantity < required ? "short_quantity" : null;
};

/** A list needs no labels, blocker descriptions or measurements. */
export const kitReadinessKindOf = (
  accessories: ReadonlyMap<number, KitStatusItem>,
  links: readonly StockKitLink[],
  reservedCountsAsReady: boolean,
) => {
  const demandOf = kitDemandOf(links);
  return (rootId: number): KitReadinessKind => {
    const demand = demandOf(rootId);
    if (typeof demand === "string") return demand;
    for (const [id, { required }] of demand) {
      const item = requiredMapValue(accessories, id);
      if (blockerReasonOrNull(item, required, reservedCountsAsReady) !== null) {
        return "incomplete";
      }
    }
    return "complete";
  };
};

type KitMember = {
  readonly item: StockMeasureItem;
  readonly required: bigint;
};

const blockerOrNull = (
  { item, required }: KitMember,
  reservedCountsAsReady: boolean,
): KitBlocker | null => {
  const reason = blockerReasonOrNull(item, required, reservedCountsAsReady);
  return reason === null
    ? null
    : {
        ...pick(item, ["name", "sku", "status"]),
        availableQuantity: item.quantity,
        itemId: item.id,
        reason,
        requiredQuantity: Number(required),
      };
};

const NO_ACCESSORIES_READINESS: KitReadiness = {
  blocking: [],
  kind: "no_accessories",
  optionalCount: 0,
  ready: 0,
  reservedCount: 0,
  total: 0,
};

const readinessOf = (
  members: readonly KitMember[],
  reservedCountsAsReady: boolean,
): KitReadiness => {
  const required = members.filter((member) => member.required > 0n);
  const blocking = mapNotNullish((member: KitMember) =>
    blockerOrNull(member, reservedCountsAsReady),
  )(required).toSorted((a, b) => a.itemId - b.itemId);
  const counts: KitCounts = {
    optionalCount: members.length - required.length,
    ready: required.length - blocking.length,
    reservedCount: required.filter(({ item }) => isStockItemReserved(item))
      .length,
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
  itemsById: ReadonlyMap<number, StockMeasureItem>,
  links: readonly StockKitLink[],
  reservedCountsAsReady: boolean,
): KitRollup => {
  const root = itemsById.get(rootId);
  if (root === undefined) return EMPTY_KIT_ROLLUP;
  const demand = kitDemandOf(links)(rootId);
  if (demand === "quantity_overflow") {
    return {
      ...EMPTY_KIT_ROLLUP,
      readiness: { ...NO_ACCESSORIES_READINESS, kind: demand },
    };
  }
  const members =
    demand === "no_accessories"
      ? []
      : Array.from(demand, ([id, { all, required }]) => ({
          item: requiredMapValue(itemsById, id),
          quantity: Number(all),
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
