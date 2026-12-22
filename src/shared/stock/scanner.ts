// effects: pure
/**
 * Pure warehouse scanner declarations and domain logic. Covers scan modes,
 * accessory moves, capacity overload checks, audit diffs, and browser
 * wording.
 */

import * as v from "valibot";
import { byId, mapNotNullish, partition, requiredMapValue, unique } from "#fp";
import { parentChain } from "#shared/graph.ts";
import { firstOf } from "#shared/required-value.ts";
import { defineWordTable, labelWords } from "#shared/scanner-words.ts";
import { type KitEdge, kitDescendantIds } from "#shared/stock/accessories.ts";
import {
  type LocationCapacity,
  locationCapacity,
  locationLoadReader,
  type StockCapacityLocation,
  type StockKitLink,
  type StockMeasureItem,
  type StockPhysicalItem,
} from "#shared/stock/calculators.ts";
import { itemIsMovable, locationTakes } from "#shared/stock/items.ts";
import {
  STOCK_ITEM_MACHINE,
  StockItemStatusSchema,
  type StockLocationState,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";
import type { SkippedAccessoryReason } from "#shared/stock/primitives.ts";
import type {
  AuditItemSummary,
  SkippedAccessory,
  StockLocationOverload,
} from "#shared/stock/wire.ts";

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

/** Location row with path plus capacity bounds, for overload projection. */
export type OverloadCheckLocation = StockCapacityLocation & {
  readonly path: string;
};

/** A return can exceed several limits. A scanner move asks about the first one. */
export const destinationLoads = (
  locations: readonly OverloadCheckLocation[],
  packedLinks: readonly StockKitLink[],
  loads: {
    before: readonly StockPhysicalItem[];
    after: readonly StockPhysicalItem[];
  },
  destinationIds: readonly number[],
) => {
  const measure = locationLoadReader(locations, packedLinks);
  const before = measure(loads.before);
  const after = measure(loads.after);
  const locationsById = byId(locations);

  const parents = (destination: number) =>
    parentChain(destination, (id) => locationsById.get(id)?.parentId);
  return unique(destinationIds.flatMap(parents)).map((id) => {
    const location = requiredMapValue(locationsById, id);
    const initial = before(id);
    const projected = after(id);
    const capacity = locationCapacity(location, projected);
    const worse =
      (capacity.weightG.overloaded && projected.weightG > initial.weightG) ||
      (capacity.volumeCm3.overloaded &&
        projected.volumeMm3.loose > initial.volumeMm3.loose);
    return { capacity, location, worse };
  });
};

/** Check the destination first, then its parents. Compare the exact loads
 *  even when both values exceed the largest number that the API can send. */
export const findMoveOverload = (
  locations: readonly OverloadCheckLocation[],
  items: readonly StockPhysicalItem[],
  packedLinks: readonly StockKitLink[],
  movingItemIds: readonly number[],
  destinationId: number,
): {
  readonly locationCapacity: LocationCapacity;
  readonly overload: StockLocationOverload | null;
} => {
  const moving = new Set(movingItemIds);
  const projectedItems = items.map((item) =>
    moving.has(item.id) ? { ...item, locationId: destinationId } : item,
  );
  const checks = destinationLoads(
    locations,
    packedLinks,
    { after: projectedItems, before: items },
    [destinationId],
  );
  const [destination] = firstOf(checks, "The move needs a destination");
  const exceeded = checks.find((check) => check.worse);
  if (exceeded === undefined) {
    return { locationCapacity: destination.capacity, overload: null };
  }
  const { capacity: cap, location: loc } = exceeded;
  return {
    locationCapacity: destination.capacity,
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
  "id" | "locationId" | "name" | "quantity" | "sku" | "status"
> & { readonly out: number };

const accessorySkipReason = (
  item: MovableAccessoryCandidate,
  fromLocationId: number,
  destination: StockLocationState & { readonly id: number },
): SkippedAccessoryReason | null => {
  if (item.locationId === destination.id) return "already_there";
  if (item.locationId !== fromLocationId) return "different_location";
  if (!itemIsMovable(item, item.quantity - item.out)) return "not_movable";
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
  kitLinks: readonly KitEdge[],
): {
  readonly skipped: readonly SkippedAccessory[];
  readonly toMove: readonly Item[];
} => {
  const judged = mapNotNullish((id: number) => itemsById.get(id))(
    kitDescendantIds(kitLinks, parentId),
  ).map((item) => ({
    item,
    reason: accessorySkipReason(item, fromLocationId, destination),
  }));
  const [moving, staying] = partition(
    (entry: (typeof judged)[number]) => entry.reason === null,
  )(judged);
  return {
    skipped: mapNotNullish(
      ({ item, reason }: (typeof judged)[number]) =>
        reason && { id: item.id, name: item.name, reason, sku: item.sku },
    )(staying),
    toMove: moving.map((entry) => entry.item),
  };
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
  const [matched, missing] = partition((item: Item) =>
    latestScanned.has(item.id),
  )(expected);
  return {
    matched: mapNotNullish((item: Item) => latestScanned.get(item.id))(matched),
    missing,
    unexpected: [...latestScanned.values()].filter(
      (item) => !expectedIds.has(item.id),
    ),
  };
};

/* jscpd:ignore-start -- static data, not code */
/** The words of the warehouse scanner page itself. */
const SCANNER_PAGE_WORDS = {
  accessoriesMoved: {
    holes: ["count"],
    key: "stock.scanner.accessories_moved",
  },
  accessoriesSkipped: {
    holes: ["count"],
    key: "stock.scanner.accessories_skipped",
  },
  ambiguousPick: { holes: [], key: "stock.scanner.ambiguous_pick" },
  attributesLabel: { holes: [], key: "stock.scanner.attributes_label" },
  auditHeading: { holes: ["path"], key: "stock.scanner.audit_heading" },
  auditLocked: { holes: ["count", "path"], key: "stock.scanner.audit_locked" },
  auditMatched: { holes: ["sku"], key: "stock.scanner.audit_matched" },
  auditMatchedHeading: {
    holes: ["count"],
    key: "stock.scanner.audit_matched_heading",
  },
  auditMissingHeading: {
    holes: ["count"],
    key: "stock.scanner.audit_missing_heading",
  },
  auditNeedLocation: { holes: [], key: "stock.scanner.audit_need_location" },
  auditNone: { holes: [], key: "stock.scanner.audit_none" },
  auditScanAgain: { holes: [], key: "stock.scanner.audit_scan_again" },
  auditUnexpected: {
    holes: ["path", "sku"],
    key: "stock.scanner.audit_unexpected",
  },
  auditUnexpectedHeading: {
    holes: ["count"],
    key: "stock.scanner.audit_unexpected_heading",
  },
  cameraDenied: { holes: [], key: "stock.scanner.camera_denied" },
  cameraScanning: { holes: [], key: "stock.scanner.camera_scanning" },
  cameraStopped: { holes: [], key: "stock.scanner.camera_stopped" },
  capacityItems: { holes: ["count"], key: "stock.scanner.capacity_items" },
  capacityLabel: { holes: [], key: "stock.location.capacity_heading" },
  editRecord: { holes: [], key: "stock.scanner.edit_record" },
  itemLabel: { holes: [], key: "stock.scanner.item_label" },
  kitLabel: { holes: [], key: "stock.kit.readiness" },
  kitReady: { holes: ["ready", "total"], key: "stock.scanner.kit_ready" },
  locationLabel: { holes: [], key: "stock.scanner.location_label" },
  movedOk: { holes: ["path", "sku"], key: "stock.scanner.moved_ok" },
  movedReplayed: {
    holes: ["path", "sku"],
    key: "stock.scanner.moved_replayed",
  },
  moveHere: { holes: [], key: "stock.scanner.move_here" },
  networkError: { holes: [], key: "stock.scanner.network_error" },
  ofLimit: { holes: ["limit", "load"], key: "stock.metrics.of_limit" },
  onHand: { holes: [], key: "stock.metrics.on_hand" },
  onHandHere: { holes: [], key: "stock.scanner.on_hand_here" },
  overloadConfirm: {
    holes: ["details", "path"],
    key: "stock.scanner.overload_confirm",
  },
  pageError: { holes: [], key: "stock.scanner.page_error" },
  partialMove: { holes: ["count", "out", "sku"], key: "stock.move.partial" },
  putawayLocked: { holes: ["path"], key: "stock.scanner.putaway_locked" },
  putawayNeedLocation: {
    holes: [],
    key: "stock.scanner.putaway_need_location",
  },
  quantityLabel: { holes: [], key: "stock.item.quantity" },
  reportMissing: { holes: [], key: "stock.scanner.report_missing" },
  retryAction: { holes: [], key: "stock.scanner.retry_action" },
  serverError: { holes: [], key: "stock.scanner.server_error" },
  statusLabel: { holes: [], key: "stock.item.status" },
  statusNeedItem: { holes: [], key: "stock.scanner.status_need_item" },
  statusUpdated: {
    holes: ["sku", "status"],
    key: "stock.scanner.status_updated",
  },
  statusUpdatedReplayed: {
    holes: ["sku", "status"],
    key: "stock.scanner.status_updated_replayed",
  },
  volumeLabel: { holes: [], key: "stock.metrics.volume" },
  volumeOver: {
    holes: ["max", "projected"],
    key: "stock.scanner.volume_over",
  },
  weightLabel: { holes: [], key: "stock.metrics.weight" },
  weightOver: {
    holes: ["max", "projected"],
    key: "stock.scanner.weight_over",
  },
} as const;
/* jscpd:ignore-end */

/** Every word the warehouse scanner page hands its browser bundle: its own
 *  words, and the label of each status and each item event. */
export const STOCK_SCANNER_WORDS = {
  ...SCANNER_PAGE_WORDS,
  ...labelWords(
    "itemEvent_",
    "stock.item.event",
    STOCK_ITEM_MACHINE.EventSchema.options,
  ),
  ...labelWords(
    "itemStatus_",
    "stock.item_status",
    StockItemStatusSchema.options,
  ),
  ...labelWords(
    "locationStatus_",
    "stock.location_status",
    StockLocationStatusSchema.options,
  ),
};

export const STOCK_SCANNER_WORD_TABLE = defineWordTable(STOCK_SCANNER_WORDS);

export const StockScannerWordsSchema = STOCK_SCANNER_WORD_TABLE.Schema;
export const stockScannerWording = STOCK_SCANNER_WORD_TABLE.of;
