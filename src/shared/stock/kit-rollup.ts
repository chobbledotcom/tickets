// effects: pure
/** Pure DAG kit rollups and readiness evaluation for assembled stock kits.
 *  Runs in O(V + E) topological order over reachable kit accessories. */

import { pick } from "@std/collections";
import * as v from "valibot";
import {
  addToTotal,
  groupToMap,
  iterateUntil,
  mapNotNullish,
  requiredMapValue,
  sortedNumbers,
} from "#fp";
import { reachableFrom } from "#shared/graph.ts";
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
      readonly kind: "no_accessories";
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

type DagDemand = {
  readonly qtyByNode: ReadonlyMap<number, number>;
  readonly requiredByNode: ReadonlyMap<number, number>;
};

type DagState = {
  readonly inDegree: Map<number, number>;
  readonly qtyByNode: Map<number, number>;
  readonly requiredByNode: Map<number, number>;
};

const outgoingByParent = groupToMap<StockKitLink, number, StockKitLink>(
  (link) => link.parentItemId,
  (link) => link,
);

/** How many of these kit links point at each item of the kit. */
const buildInDegrees = (
  kitIds: ReadonlySet<number>,
  edges: readonly StockKitLink[],
): Map<number, number> => {
  const incoming = Map.groupBy(edges, (edge) => edge.accessoryItemId);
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

const propagateEdge = (
  state: DagState,
  parentQty: number,
  parentRequired: number,
  edge: StockKitLink,
): number | null => {
  const target = edge.accessoryItemId;
  addToTotal(state.qtyByNode, target, parentQty * edge.quantityRequired);
  if (parentRequired > 0 && edge.requiredInKit) {
    addToTotal(
      state.requiredByNode,
      target,
      parentRequired * edge.quantityRequired,
    );
  }
  return addToTotal(state.inDegree, target, -1) === 0 ? target : null;
};

/** Add up the demand for every accessory of the kit of `rootId`, along every
 *  path, in topological order. An item that is tracked one by one adds up the
 *  same way, so a kit that needs it twice shows as short. */
const propagateKitDemand = (
  rootId: number,
  descendantIds: ReadonlySet<number>,
  outgoing: ReadonlyMap<number, readonly StockKitLink[]>,
): DagDemand => {
  const kitIds = new Set<number>([rootId, ...descendantIds]);
  const state: DagState = {
    inDegree: buildInDegrees(
      kitIds,
      [...kitIds].flatMap((id) => outgoing.get(id) ?? []),
    ),
    qtyByNode: new Map<number, number>([[rootId, UNIT_QUANTITY]]),
    requiredByNode: new Map([[rootId, UNIT_QUANTITY]]),
  };
  refuseKitLoop(rootId, requiredMapValue(state.inDegree, rootId) > 0);
  const visitNode = (nodeId: number): number[] => {
    const parentQty = requiredMapValue(state.qtyByNode, nodeId);
    const parentRequired = state.requiredByNode.get(nodeId) ?? 0;
    return mapNotNullish((edge: StockKitLink) =>
      propagateEdge(state, parentQty, parentRequired, edge),
    )(outgoing.get(nodeId) ?? []);
  };
  const demand = iterateUntil<readonly number[], DagDemand>(
    [rootId],
    (frontier) => {
      const next = frontier.flatMap(visitNode);
      return next.length === 0
        ? {
            done: true,
            value: pick(state, ["qtyByNode", "requiredByNode"]),
          }
        : { done: false, next };
    },
  );
  refuseKitLoop(
    rootId,
    [...state.inDegree.values()].some((degree) => degree > 0),
  );
  return demand;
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

const descendantIdsOf = (
  rootId: number,
  outgoing: ReadonlyMap<number, readonly StockKitLink[]>,
): ReadonlySet<number> =>
  reachableFrom(rootId, (id) =>
    (outgoing.get(id) ?? []).map((edge) => edge.accessoryItemId),
  );

/** The kits of one set of items and links. It groups the links one time, so
 *  a caller can ask for many kits. `reservedCountsAsReady` comes from the
 *  site's Warehouse setting. A page can read an item, and a delete can remove
 *  it before this read: that item has an empty kit. A missing accessory is
 *  broken data, and throws. */
export const kitsOf = (
  itemsById: ReadonlyMap<number, StockMeasureItem>,
  links: readonly StockKitLink[],
  reservedCountsAsReady: boolean,
) => {
  const outgoing = outgoingByParent(links);
  const membersOf = (rootId: number): KitMember[] => {
    const descendantIds = descendantIdsOf(rootId, outgoing);
    const { qtyByNode, requiredByNode } = propagateKitDemand(
      rootId,
      descendantIds,
      outgoing,
    );
    return sortedNumbers([...descendantIds]).map((id) => ({
      item: requiredMapValue(itemsById, id),
      quantity: requiredMapValue(qtyByNode, id),
      requiredQuantity: requiredByNode.get(id) ?? 0,
    }));
  };
  /** Readiness alone, for a list that shows no kit totals. */
  const readiness = (rootId: number): KitReadiness =>
    itemsById.has(rootId)
      ? readinessOf(membersOf(rootId), reservedCountsAsReady)
      : NO_ACCESSORIES_READINESS;
  /** Readiness and the physical totals of the assembled kit. */
  const rollup = (rootId: number): KitRollup => {
    const root = itemsById.get(rootId);
    if (root === undefined) return EMPTY_KIT_ROLLUP;
    const members = membersOf(rootId);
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

/** Required descendant accessories for one unit of `rootId`, sorted by item id. */
export const requiredKitAccessories = (
  rootId: number,
  links: readonly StockKitLink[],
): { readonly itemId: number; readonly quantityRequired: number }[] => {
  const outgoing = outgoingByParent(links);
  const descendantIds = descendantIdsOf(rootId, outgoing);
  if (descendantIds.size === 0) return [];
  const { requiredByNode } = propagateKitDemand(
    rootId,
    descendantIds,
    outgoing,
  );
  return mapNotNullish((itemId: number) => {
    const quantityRequired = requiredByNode.get(itemId) ?? 0;
    return quantityRequired > 0 ? { itemId, quantityRequired } : null;
  })(sortedNumbers([...descendantIds]));
};

/** The rollup of one assembled kit rooted at `rootId`. */
export const kitRollupFor = (
  rootId: number,
  ...kitFacts: Parameters<typeof kitsOf>
): KitRollup => kitsOf(...kitFacts).rollup(rootId);
