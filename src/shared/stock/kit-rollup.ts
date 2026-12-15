// effects: pure
/** Pure DAG kit rollups and readiness evaluation for assembled stock kits.
 *  Runs in O(V + E) topological order over reachable kit accessories. */

import { pick } from "@std/collections/pick";
import * as v from "valibot";
import {
  addToBigIntTotal,
  addToTotal,
  iterateUntil,
  mapNotNullish,
  requiredMapValue,
  sortedNumbers,
} from "#fp";
import { reachableFrom } from "#shared/graph.ts";
import { ancestorsOf } from "#shared/stock/accessories.ts";
import {
  onHandQuantityOf,
  type PhysicalTotals,
  type StockKitLink,
  type StockMeasureItem,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import type { StockItemLabel } from "#shared/stock/format.ts";
import {
  isStockItemReadyForKit,
  isStockItemReserved,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import {
  MAX_KIT_TOTAL_QUANTITY,
  MAX_SAFE_BIGINT,
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";

export const KitBlockerReasonSchema = v.picklist(["short_quantity", "status"]);

/** Why a required accessory blocks a kit from being ready. */
type KitBlockerReason = v.InferOutput<typeof KitBlockerReasonSchema>;

/** One required accessory blocking a kit from being ready. */
export type KitBlocker = StockItemLabel & {
  readonly availableQuantity: number;
  readonly itemId: number;
  readonly reason: KitBlockerReason;
  readonly requiredQuantity: number;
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
export type KitReadiness =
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

type KitQuantityEdge = Pick<
  StockKitLink,
  "accessoryItemId" | "parentItemId" | "quantityRequired"
> &
  Partial<Pick<StockKitLink, "requiredInKit">>;

type WalkState = {
  readonly inDegree: Map<number, number>;
  readonly qtyByNode: Map<number, bigint>;
  readonly requiredByNode: Map<number, bigint>;
};

type WalkOutcome =
  | { readonly overflow: true }
  | {
      readonly ids: readonly number[];
      readonly overflow: false;
      readonly qtyByNode: ReadonlyMap<number, bigint>;
      readonly requiredByNode: ReadonlyMap<number, bigint>;
    };

const groupByAccessory = <Edge extends { readonly accessoryItemId: number }>(
  edges: readonly Edge[],
) => Map.groupBy(edges, (edge) => edge.accessoryItemId);

const reachableAccessories = (
  rootId: number,
  outgoing: ReadonlyMap<
    number,
    readonly { readonly accessoryItemId: number }[]
  >,
) =>
  reachableFrom(rootId, (id) =>
    (outgoing.get(id) ?? []).map((edge) => edge.accessoryItemId),
  );

/** How many of these kit links point at each item of the kit. */
const buildInDegrees = (
  kitIds: ReadonlySet<number>,
  edges: readonly { readonly accessoryItemId: number }[],
): Map<number, number> => {
  const incoming = groupByAccessory(edges);
  return new Map(
    [...kitIds].map((id) => [id, incoming.get(id)?.length ?? 0] as const),
  );
};

/** A write refuses a link that closes a loop, so a loop is broken data. */
const refuseKitLoop = (rootId: number, waiting: boolean): void => {
  if (waiting) {
    throw new Error(`The kit links of stock item ${rootId} form a loop`);
  }
};

export class KitQuantityOverflow extends Error {
  constructor(readonly itemId: number) {
    super("The kit total exceeds the safe integer limit.");
  }
}

export const safeKitQuantity = (quantity: number, itemId: number): number => {
  if (!Number.isSafeInteger(quantity)) throw new KitQuantityOverflow(itemId);
  return quantity;
};

export const readKitQuantity = <T>(read: () => T): T | KitQuantityOverflow => {
  try {
    return read();
  } catch (error) {
    if (error instanceof KitQuantityOverflow) return error;
    throw error;
  }
};

const propagateEdge = (
  state: WalkState,
  parentQty: bigint,
  parentRequired: bigint,
  edge: KitQuantityEdge,
  limit: bigint,
): { readonly overflow: boolean; readonly ready: number | null } => {
  const target = edge.accessoryItemId;
  const edgeQty = BigInt(edge.quantityRequired);
  // Required paths are a subset of all paths. All quantities are positive.
  if (addToBigIntTotal(state.qtyByNode, target, parentQty * edgeQty) > limit) {
    return { overflow: true, ready: null };
  }
  if (parentRequired > 0n && edge.requiredInKit) {
    addToBigIntTotal(state.requiredByNode, target, parentRequired * edgeQty);
  }
  return {
    overflow: false,
    ready: addToTotal(state.inDegree, target, -1) === 0 ? target : null,
  };
};

/** Sum accessory demand for `rootId` in topological order with exact BigInt
 *  math. Stop early if any node exceeds `limit`. */
const walkKitDemand = (
  rootId: number,
  outgoing: ReadonlyMap<number, readonly KitQuantityEdge[]>,
  limit: bigint,
): WalkOutcome => {
  const descendantIds = reachableAccessories(rootId, outgoing);
  const kitIds = new Set<number>([rootId, ...descendantIds]);
  const state: WalkState = {
    inDegree: buildInDegrees(
      kitIds,
      [...kitIds].flatMap((id) => outgoing.get(id) ?? []),
    ),
    qtyByNode: new Map([[rootId, 1n]]),
    requiredByNode: new Map([[rootId, 1n]]),
  };
  refuseKitLoop(rootId, requiredMapValue(state.inDegree, rootId) > 0);
  const visitNode = (nodeId: number) => {
    const parentQty = requiredMapValue(state.qtyByNode, nodeId);
    const parentRequired = state.requiredByNode.get(nodeId) ?? 0n;
    return (outgoing.get(nodeId) ?? []).map((edge) =>
      propagateEdge(state, parentQty, parentRequired, edge, limit),
    );
  };
  const outcome = iterateUntil<readonly number[], WalkOutcome>(
    [rootId],
    (frontier) => {
      const step = frontier.flatMap(visitNode);
      if (step.some((row) => row.overflow)) {
        return { done: true, value: { overflow: true } };
      }
      const next = mapNotNullish(
        (row: { readonly ready: number | null }) => row.ready,
      )(step);
      return next.length === 0
        ? {
            done: true,
            value: {
              ids: sortedNumbers([...descendantIds]),
              overflow: false,
              qtyByNode: state.qtyByNode,
              requiredByNode: state.requiredByNode,
            },
          }
        : { done: false, next };
    },
  );
  if (!outcome.overflow) {
    refuseKitLoop(
      rootId,
      [...state.inDegree.values()].some((degree) => degree > 0),
    );
  }
  return outcome;
};

type KitMember = {
  readonly item: StockMeasureItem;
  readonly quantity: number;
  readonly requiredQuantity: number;
};

const blockerOrNull = (
  { item, requiredQuantity }: KitMember,
  reservedCountsAsReady: boolean,
): KitBlocker | null => {
  const reason: KitBlockerReason | null = !isStockItemReadyForKit(
    item,
    reservedCountsAsReady,
  )
    ? "status"
    : item.quantity < requiredQuantity
      ? "short_quantity"
      : null;
  return reason === null
    ? null
    : {
        ...pick(item, ["name", "sku", "status"]),
        availableQuantity: item.quantity,
        itemId: item.id,
        reason,
        requiredQuantity,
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

const OVERFLOW_READINESS: KitReadiness = {
  ...NO_ACCESSORIES_READINESS,
  kind: "quantity_overflow",
};

const readinessOf = (
  members: readonly KitMember[],
  reservedCountsAsReady: boolean,
): KitReadiness => {
  if (members.length === 0) return NO_ACCESSORIES_READINESS;
  const required = members.filter((member) => member.requiredQuantity > 0);
  const blocking = mapNotNullish((member: KitMember) =>
    blockerOrNull(member, reservedCountsAsReady),
  )(required);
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

const toSafeNumbers = (
  totals: ReadonlyMap<number, bigint>,
): ReadonlyMap<number, number> =>
  new Map([...totals.entries()].map(([id, value]) => [id, Number(value)]));

const kitDemandOf = (links: readonly StockKitLink[]) => {
  const outgoing = Map.groupBy(links, (link) => link.parentItemId);
  return (rootId: number) => {
    const outcome = walkKitDemand(rootId, outgoing, MAX_SAFE_BIGINT);
    if (outcome.overflow) throw new KitQuantityOverflow(rootId);
    return {
      ids: outcome.ids,
      qtyByNode: toSafeNumbers(outcome.qtyByNode),
      requiredByNode: toSafeNumbers(outcome.requiredByNode),
    };
  };
};

/** The kits of one set of items and links. It groups the links one time, so
 *  a caller can ask for many kits. `reservedCountsAsReady` comes from the
 *  site's Warehouse setting. A page can read an item, and a delete can remove
 *  it before this read: that item has an empty kit. A missing accessory is
 *  broken data, and throws. */
export const kitsOf = (
  itemsById: ReadonlyMap<number, StockMeasureItem>,
  links: readonly StockKitLink[],
  reservedCountsAsReady: boolean,
  checkedOutByItem?: ReadonlyMap<number, number>,
) => {
  const demandOf = kitDemandOf(links);
  const membersOf = (rootId: number): KitMember[] | KitQuantityOverflow => {
    const demand = readKitQuantity(() => demandOf(rootId));
    if (demand instanceof KitQuantityOverflow) return demand;
    const { ids, qtyByNode, requiredByNode } = demand;
    return ids.map((id) => {
      const item = requiredMapValue(itemsById, id);
      const out = checkedOutByItem?.get(id);
      return {
        item:
          out === undefined
            ? item
            : { ...item, quantity: onHandQuantityOf(item, out) },
        quantity: requiredMapValue(qtyByNode, id),
        requiredQuantity: requiredByNode.get(id) ?? 0,
      };
    });
  };
  /** Readiness alone, for a list that shows no kit totals. */
  const readiness = (rootId: number): KitReadiness => {
    if (!itemsById.has(rootId)) return NO_ACCESSORIES_READINESS;
    const members = membersOf(rootId);
    return members instanceof KitQuantityOverflow
      ? OVERFLOW_READINESS
      : readinessOf(members, reservedCountsAsReady);
  };
  /** Readiness and the physical totals of the assembled kit. */
  const rollup = (rootId: number): KitRollup => {
    const root = itemsById.get(rootId);
    if (root === undefined) return EMPTY_KIT_ROLLUP;
    const members = membersOf(rootId);
    if (members instanceof KitQuantityOverflow) {
      return { ...EMPTY_KIT_ROLLUP, readiness: OVERFLOW_READINESS };
    }
    const summary = summarizeStockCollection(
      [
        { ...root, quantity: UNIT_QUANTITY },
        ...members.map(({ item, quantity }) => ({ ...item, quantity })),
      ],
      links,
      "assembled",
    );
    return kitRollupFrom(summary, readinessOf(members, reservedCountsAsReady));
  };
  return { readiness, rollup };
};

export type RequiredAccessory = {
  readonly itemId: number;
  readonly quantityRequired: number;
};

/** Only paths of required edges add to a reservation. */
export const requiredKitAccessories = (links: readonly StockKitLink[]) => {
  const demandOf = kitDemandOf(links);
  return (rootId: number): readonly RequiredAccessory[] => {
    const { ids, requiredByNode } = demandOf(rootId);
    return mapNotNullish((itemId: number) => {
      const quantityRequired = requiredByNode.get(itemId);
      return quantityRequired === undefined
        ? null
        : { itemId, quantityRequired };
    })(ids);
  };
};

/** Check in exact BigInt arithmetic whether any kit rooted at an ancestor of
 *  `parentItemId` can accumulate an accessory quantity above `limit`. */
export const kitQuantitiesExceedLimit = (
  edges: readonly KitQuantityEdge[],
  parentItemId: number,
  limit = MAX_KIT_TOTAL_QUANTITY,
): boolean => {
  const outgoing = Map.groupBy(edges, (edge) => edge.parentItemId);
  const incoming = groupByAccessory(edges);
  const roots = [...ancestorsOf(edges, parentItemId)].filter(
    (id) => (incoming.get(id)?.length ?? 0) === 0,
  );
  const maxBig = BigInt(limit);
  return roots.some(
    (rootId) => walkKitDemand(rootId, outgoing, maxBig).overflow,
  );
};

/** The rollup of one assembled kit rooted at `rootId`. */
export const kitRollupFor = (
  rootId: number,
  ...kitFacts: Parameters<typeof kitsOf>
): KitRollup => kitsOf(...kitFacts).rollup(rootId);
