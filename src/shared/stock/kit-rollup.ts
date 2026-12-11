// effects: pure
/** Pure DAG kit rollups and readiness evaluation for assembled stock kits.
 *  Runs in O(V + E) topological order over reachable kit accessories. */

import * as v from "valibot";
import { groupToMap, iterateUntil, mapNotNullish, requiredMapValue } from "#fp";
import { reachableFrom } from "#shared/graph.ts";
import {
  type PhysicalTotals,
  type StockKitLink,
  type StockMeasureItem,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import {
  isStockItemReadyForKit,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";

/** Why a required accessory blocks a kit from being ready. */
export type KitBlockerReason = "short_quantity" | "status";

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

/**
 * Readiness state of one item's kit.
 * @unread-fields external-output: optionalCount is serialized into kit summary
 * JSON by wireKitSummary
 */
export type KitReadiness =
  | {
      readonly blocking: readonly [];
      readonly kind: "no_accessories";
      readonly optionalCount: 0;
      readonly ready: 0;
      readonly total: 0;
    }
  | {
      readonly blocking: readonly [];
      readonly kind: "complete";
      readonly optionalCount: number;
      readonly ready: number;
      readonly total: number;
    }
  | {
      readonly blocking: readonly KitBlocker[];
      readonly kind: "incomplete";
      readonly optionalCount: number;
      readonly ready: number;
      readonly total: number;
    };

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
  readonly itemsById: ReadonlyMap<number, StockMeasureItem>;
  readonly qtyByNode: Map<number, number>;
  readonly requiredByNode: Map<number, number>;
  readonly rootId: number;
  readonly subNodes: ReadonlySet<number>;
};

const outgoingByParent = groupToMap<StockKitLink, number, StockKitLink>(
  (link) => link.parentItemId,
  (link) => link,
);

const buildInDegrees = (
  rootId: number,
  subNodes: ReadonlySet<number>,
  outgoing: ReadonlyMap<number, readonly StockKitLink[]>,
): Map<number, number> => {
  const inDegree = new Map<number, number>(
    [...subNodes].map((id) => [id, 0] as const),
  );
  for (const nodeId of subNodes) {
    for (const edge of outgoing.get(nodeId) ?? []) {
      const target = edge.accessoryItemId;
      if (target !== rootId && subNodes.has(target)) {
        // single-assignment-ignore: Kahn in-degree counter for O(V+E) DAG walk
        inDegree.set(target, requiredMapValue(inDegree, target) + 1);
      }
    }
  }
  return inDegree;
};

const addDemand = (
  quantities: Map<number, number>,
  edge: StockKitLink,
  parentQty: number,
  unit: boolean,
): void => {
  const id = edge.accessoryItemId;
  const qty = unit
    ? UNIT_QUANTITY
    : (quantities.get(id) ?? 0) + parentQty * edge.quantityRequired;
  // single-assignment-ignore: accumulate demand across incoming kit links
  quantities.set(id, qty);
};

const propagateEdge = (
  state: DagState,
  parentQty: number,
  parentRequired: number,
  edge: StockKitLink,
): number | null => {
  const target = edge.accessoryItemId;
  if (target === state.rootId || !state.subNodes.has(target)) return null;
  const unit = state.itemsById.get(target)?.trackingMode === UNIT_TRACKING_MODE;
  addDemand(state.qtyByNode, edge, parentQty, unit);
  if (parentRequired > 0 && edge.requiredInKit) {
    addDemand(state.requiredByNode, edge, parentRequired, unit);
  }
  const nextDegree = requiredMapValue(state.inDegree, target) - 1;
  // single-assignment-ignore: decrement Kahn in-degree to unlock target
  state.inDegree.set(target, nextDegree);
  return nextDegree === 0 ? target : null;
};

/** Propagate required counts and requiredness through the reachable DAG from
 *  `rootId` in topological order. Runs in O(V + E) and terminates on cycles. */
const propagateKitDemand = (
  rootId: number,
  descendantIds: ReadonlySet<number>,
  itemsById: ReadonlyMap<number, StockMeasureItem>,
  outgoing: ReadonlyMap<number, readonly StockKitLink[]>,
): DagDemand => {
  const subNodes = new Set<number>([rootId, ...descendantIds]);
  const state: DagState = {
    inDegree: buildInDegrees(rootId, subNodes, outgoing),
    itemsById,
    qtyByNode: new Map<number, number>([[rootId, UNIT_QUANTITY]]),
    requiredByNode: new Map([[rootId, UNIT_QUANTITY]]),
    rootId,
    subNodes,
  };
  const visitNode = (nodeId: number): number[] => {
    const parentQty = requiredMapValue(state.qtyByNode, nodeId);
    const parentRequired = state.requiredByNode.get(nodeId) ?? 0;
    return mapNotNullish((edge: StockKitLink) =>
      propagateEdge(state, parentQty, parentRequired, edge),
    )(outgoing.get(nodeId) ?? []);
  };
  return iterateUntil<readonly number[], DagDemand>([rootId], (frontier) => {
    const next = frontier.flatMap(visitNode);
    return next.length === 0
      ? {
          done: true,
          value: {
            qtyByNode: state.qtyByNode,
            requiredByNode: state.requiredByNode,
          },
        }
      : { done: false, next };
  });
};

const blockerOrNull = (
  item: StockMeasureItem,
  requiredQuantity: number,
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
  if (reason === null) return null;
  return {
    availableQuantity: item.quantity,
    itemId: item.id,
    name: item.name,
    reason,
    requiredQuantity,
    sku: item.sku,
    status: item.status,
  };
};

const NO_ACCESSORIES_READINESS: KitReadiness = {
  blocking: [],
  kind: "no_accessories",
  optionalCount: 0,
  ready: 0,
  total: 0,
};

/** Compute kit rollup and readiness for one assembled kit rooted at `rootId`.
 *  `reservedCountsAsReady` comes from the site's Warehouse setting. */
export const kitRollupFor = (
  rootId: number,
  itemsById: ReadonlyMap<number, StockMeasureItem>,
  links: readonly StockKitLink[],
  reservedCountsAsReady: boolean,
): KitRollup => {
  const root = itemsById.get(rootId);
  const outgoing = outgoingByParent(links);
  const descendantIds = reachableFrom(rootId, (id) =>
    (outgoing.get(id) ?? []).map((edge) => edge.accessoryItemId),
  );
  const rootKitItem =
    root === undefined ? [] : [{ ...root, quantity: UNIT_QUANTITY }];
  if (descendantIds.size === 0) {
    const base = summarizeStockCollection(rootKitItem, links);
    return {
      footprintCm2: base.footprintCm2,
      readiness: NO_ACCESSORIES_READINESS,
      volumeCm3: base.volumeCm3,
      weightG: base.weightG,
    };
  }
  const { qtyByNode, requiredByNode } = propagateKitDemand(
    rootId,
    descendantIds,
    itemsById,
    outgoing,
  );
  const descendants = mapNotNullish((id: number) => {
    const item = itemsById.get(id);
    const quantity = qtyByNode.get(id) ?? 0;
    return item === undefined || quantity === 0
      ? null
      : { item, quantity, requiredQuantity: requiredByNode.get(id) ?? 0 };
  })([...descendantIds].toSorted((a, b) => a - b));
  const kitItems: StockMeasureItem[] = [
    ...rootKitItem,
    ...descendants.map(({ item, quantity }) => ({ ...item, quantity })),
  ];
  const summary = summarizeStockCollection(kitItems, links, qtyByNode);
  const requiredDescendants = descendants.filter(
    (entry) => entry.requiredQuantity > 0,
  );
  const optionalCount = descendants.length - requiredDescendants.length;
  const blocking = mapNotNullish(
    ({
      item,
      requiredQuantity,
    }: {
      item: StockMeasureItem;
      requiredQuantity: number;
    }) => blockerOrNull(item, requiredQuantity, reservedCountsAsReady),
  )(requiredDescendants);
  const total = requiredDescendants.length;
  const ready = total - blocking.length;
  const readiness: KitReadiness =
    descendants.length === 0
      ? NO_ACCESSORIES_READINESS
      : blocking.length === 0
        ? { blocking: [], kind: "complete", optionalCount, ready, total }
        : { blocking, kind: "incomplete", optionalCount, ready, total };
  return {
    footprintCm2: summary.footprintCm2,
    readiness,
    volumeCm3: summary.volumeCm3,
    weightG: summary.weightG,
  };
};
