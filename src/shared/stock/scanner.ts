// effects: pure
/**
 * Pure warehouse scanner declarations and domain logic. Covers scan modes,
 * replay keys, accessory moves, capacity overload checks, audit diffs, and
 * browser wording.
 */

import * as v from "valibot";
import {
  byId,
  groupToMap,
  iterateUntil,
  mapNotNullish,
  requiredMapValue,
  sortedNumbers,
} from "#fp";
import { reachableFrom } from "#shared/graph.ts";
import { defineWordTable } from "#shared/scanner-words.ts";
import {
  type LocationCapacity,
  locationCapacities,
  type StockCapacityLocation,
  type StockKitLink,
  type StockMeasureItem,
} from "#shared/stock/calculators.ts";
import { itemIsMovable, locationTakes } from "#shared/stock/items.ts";
import type {
  StockItemStatus,
  StockLocationState,
} from "#shared/stock/machines.ts";

/* jscpd:ignore-start -- static data, not code */
/** The four declared operating modes of `/admin/stock/scanner`. */
export const STOCK_SCAN_MODES = [
  "inspect",
  "putaway",
  "status",
  "audit",
] as const;

export const StockScanModeSchema = v.picklist(STOCK_SCAN_MODES);
export type StockScanMode = v.InferOutput<typeof StockScanModeSchema>;
/* jscpd:ignore-end */

/** Client-supplied replay identity for idempotent stock move and transition writes. */
export const IdempotencyKeySchema = v.pipe(
  v.string("idempotency_key must be text"),
  v.regex(
    /^[A-Za-z0-9_-]{8,64}$/,
    "idempotency_key must be 8 to 64 URL-safe characters",
  ),
);

/** Why one reachable kit accessory was not moved alongside its parent item. */
export const SkippedAccessoryReasonSchema = v.picklist([
  "already_there",
  "different_location",
  "location_closed",
  "not_movable",
]);
export type SkippedAccessoryReason = v.InferOutput<
  typeof SkippedAccessoryReasonSchema
>;

/**
 * One location whose weight or volume limit a move pushes further over.
 *
 * @unread-fields external-output: serialized into move conflict JSON by
 *   api-stock-scanner.ts
 */
export type StockLocationOverload = {
  readonly locationId: number;
  readonly locationPath: string;
  readonly maxVolumeCm3: number | null;
  readonly maxWeightG: number | null;
  readonly projectedVolumeCm3: number;
  readonly projectedWeightG: number;
};

/** Location row with path plus capacity bounds, for overload projection. */
export type OverloadCheckLocation = StockCapacityLocation & {
  readonly path: string;
};

/** Cycle-safe upward chain from `startId` to the root location. */
export const ancestorIds = (
  locations: readonly Pick<StockCapacityLocation, "id" | "parentId">[],
  startId: number,
): number[] => {
  const map = byId(locations);
  const visited = new Set<number>();
  const chain: number[] = [];
  return iterateUntil<number | null, number[]>(startId, (current) => {
    if (current === null || visited.has(current)) {
      return { done: true, value: chain };
    }
    const loc = map.get(current);
    if (loc === undefined) return { done: true, value: chain };
    // single-assignment-ignore: O(depth) bounded local chain builder
    visited.add(current);
    // single-assignment-ignore: O(depth) bounded local chain builder
    chain.push(current);
    return { done: false, next: loc.parentId };
  });
};

const addsOverload = (
  before: LocationCapacity,
  after: LocationCapacity,
): boolean =>
  (after.weightG.overloaded && after.weightG.used > before.weightG.used) ||
  (after.volumeCm3.overloaded && after.volumeCm3.used > before.volumeCm3.used);

/** Project location capacities after moving `movingItemIds` into `destinationId`
 *  and find the nearest destination/ancestor location whose weight or volume
 *  limit is newly or further exceeded. Reuses `locationCapacities` directly. */
export const findMoveOverload = (
  locations: readonly OverloadCheckLocation[],
  items: readonly StockMeasureItem[],
  packedLinks: readonly StockKitLink[],
  movingItemIds: readonly number[],
  destinationId: number,
): {
  readonly after: ReadonlyMap<number, LocationCapacity>;
  readonly overload: StockLocationOverload | null;
} => {
  const before = locationCapacities(locations, items, packedLinks);
  const moving = new Set(movingItemIds);
  const projectedItems = items.map((item) =>
    moving.has(item.id) ? { ...item, locationId: destinationId } : item,
  );
  const after = locationCapacities(locations, projectedItems, packedLinks);
  const locationsById = byId(locations);

  const overloadedId = ancestorIds(locations, destinationId).find((id) =>
    addsOverload(requiredMapValue(before, id), requiredMapValue(after, id)),
  );
  if (overloadedId === undefined) return { after, overload: null };
  const loc = requiredMapValue(locationsById, overloadedId);
  const cap = requiredMapValue(after, overloadedId);
  return {
    after,
    overload: {
      locationId: loc.id,
      locationPath: loc.path,
      maxVolumeCm3: cap.volumeCm3.max,
      maxWeightG: cap.weightG.max,
      projectedVolumeCm3: cap.volumeCm3.used,
      projectedWeightG: cap.weightG.used,
    },
  };
};

/** One candidate accessory considered for `include_accessories` on a move. */
export type MovableAccessoryCandidate = Pick<
  StockMeasureItem,
  "id" | "locationId" | "name" | "sku" | "status"
>;

/**
 * One reachable accessory that stayed behind during a parent move.
 *
 * @unread-fields external-output: serialized into move response JSON by
 *   api-stock-scanner.ts
 */
export type SkippedAccessory = {
  readonly id: number;
  readonly name: string;
  readonly reason: SkippedAccessoryReason;
  readonly sku: string;
};

const accessorySkipReason = (
  item: MovableAccessoryCandidate,
  fromLocationId: number,
  destination: StockLocationState & { readonly id: number },
): SkippedAccessoryReason | null => {
  if (item.locationId === destination.id) return "already_there";
  if (item.locationId !== fromLocationId) return "different_location";
  if (!itemIsMovable(item)) return "not_movable";
  if (!locationTakes(destination, item.status)) return "location_closed";
  return null;
};

/** Partition reachable kit accessories of `parentId` into those that move
 *  atomically with the parent and those skipped with an explicit reason. */
export const planAccessoryMoves = <Item extends MovableAccessoryCandidate>(
  parentId: number,
  fromLocationId: number,
  destination: StockLocationState & { readonly id: number },
  itemsById: ReadonlyMap<number, Item>,
  kitLinks: readonly Pick<StockKitLink, "accessoryItemId" | "parentItemId">[],
): {
  readonly skipped: readonly SkippedAccessory[];
  readonly toMove: readonly Item[];
} => {
  const childrenByParent = groupToMap<
    Pick<StockKitLink, "accessoryItemId" | "parentItemId">,
    number,
    number
  >(
    (link) => link.parentItemId,
    (link) => link.accessoryItemId,
  )(kitLinks);
  const reachable = mapNotNullish((id: number) => itemsById.get(id))(
    sortedNumbers([
      ...reachableFrom(parentId, (id) => childrenByParent.get(id) ?? []),
    ]),
  );
  const skipped: SkippedAccessory[] = [];
  const toMove: Item[] = [];
  for (const item of reachable) {
    const reason = accessorySkipReason(item, fromLocationId, destination);
    if (reason === null) {
      // single-assignment-ignore: O(n) single-pass partition builder
      toMove.push(item);
    } else {
      // single-assignment-ignore: O(n) single-pass partition builder
      skipped.push({ id: item.id, name: item.name, reason, sku: item.sku });
    }
  }
  return { skipped, toMove };
};

/**
 * One stock item snapshot compared in a warehouse bin audit.
 *
 * @unread-fields external-output: serialized into inspect location JSON by
 *   api-stock-scanner.ts
 */
export type AuditItemSummary = {
  readonly id: number;
  readonly locationId: number;
  readonly locationPath: string;
  readonly name: string;
  readonly quantity: number;
  readonly revision: number;
  readonly sku: string;
  readonly status: StockItemStatus;
};

/** Pure live diff between expected on-hand bin items and physically scanned items. */
export type AuditDiff<Item extends Pick<AuditItemSummary, "id">> = {
  readonly matched: readonly Item[];
  readonly missing: readonly Item[];
  readonly unexpected: readonly Item[];
};

/** Partition expected vs. scanned items in one bin audit. Duplicate scans keep
 *  the latest snapshot of that item. */
export const computeAuditDiff = <Item extends Pick<AuditItemSummary, "id">>(
  expected: readonly Item[],
  scanned: readonly Item[],
): AuditDiff<Item> => {
  const expectedIds = new Set(expected.map((item) => item.id));
  const latestScanned = new Map<number, Item>(
    scanned.map((item) => [item.id, item]),
  );
  return {
    matched: mapNotNullish((item: Item) => latestScanned.get(item.id))(
      expected,
    ),
    missing: expected.filter((item) => !latestScanned.has(item.id)),
    unexpected: [...latestScanned.values()].filter(
      (item) => !expectedIds.has(item.id),
    ),
  };
};

/* jscpd:ignore-start -- static data, not code */
/** Every word the warehouse scanner page hands its browser bundle. */
export const STOCK_SCANNER_WORDS = {
  accessoriesMoved: {
    holes: ["count"],
    key: "stock.scanner.accessories_moved",
  },
  accessoriesSkipped: {
    holes: ["count"],
    key: "stock.scanner.accessories_skipped",
  },
  ambiguousPick: { holes: [], key: "stock.scanner.ambiguous_pick" },
  auditLocked: { holes: ["count", "path"], key: "stock.scanner.audit_locked" },
  auditMatched: { holes: ["sku"], key: "stock.scanner.audit_matched" },
  auditNeedLocation: { holes: [], key: "stock.scanner.audit_need_location" },
  auditUnexpected: {
    holes: ["path", "sku"],
    key: "stock.scanner.audit_unexpected",
  },
  cameraDenied: { holes: [], key: "stock.scanner.camera_denied" },
  cameraScanning: { holes: [], key: "stock.scanner.camera_scanning" },
  cameraStopped: { holes: [], key: "stock.scanner.camera_stopped" },
  editRecord: { holes: [], key: "stock.scanner.edit_record" },
  itemLabel: { holes: [], key: "stock.scanner.item_label" },
  locationLabel: { holes: [], key: "stock.scanner.location_label" },
  movedOk: { holes: ["path", "sku"], key: "stock.scanner.moved_ok" },
  movedReplayed: {
    holes: ["path", "sku"],
    key: "stock.scanner.moved_replayed",
  },
  moveHere: { holes: [], key: "stock.scanner.move_here" },
  networkError: { holes: [], key: "stock.scanner.network_error" },
  overloadConfirm: {
    holes: ["details", "path"],
    key: "stock.scanner.overload_confirm",
  },
  pageError: { holes: [], key: "stock.scanner.page_error" },
  putawayLocked: { holes: ["path"], key: "stock.scanner.putaway_locked" },
  putawayNeedLocation: {
    holes: [],
    key: "stock.scanner.putaway_need_location",
  },
  reportMissing: { holes: [], key: "stock.scanner.report_missing" },
  retryAction: { holes: [], key: "stock.scanner.retry_action" },
  statusNeedItem: { holes: [], key: "stock.scanner.status_need_item" },
  statusUpdated: {
    holes: ["sku", "status"],
    key: "stock.scanner.status_updated",
  },
  statusUpdatedReplayed: {
    holes: ["sku", "status"],
    key: "stock.scanner.status_updated_replayed",
  },
  volumeOver: {
    holes: ["max", "projected"],
    key: "stock.scanner.volume_over",
  },
  weightOver: {
    holes: ["max", "projected"],
    key: "stock.scanner.weight_over",
  },
} as const;
/* jscpd:ignore-end */

export const STOCK_SCANNER_WORD_TABLE = defineWordTable(STOCK_SCANNER_WORDS);

export type StockScannerWordName = keyof typeof STOCK_SCANNER_WORDS;
export type StockScannerWords = Record<StockScannerWordName, string>;
export const StockScannerWordsSchema = STOCK_SCANNER_WORD_TABLE.Schema;
export const stockScannerWording = STOCK_SCANNER_WORD_TABLE.of;
