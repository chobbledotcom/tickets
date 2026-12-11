// effects: pure
/** Pure stock measurement calculators: weight, volume, footprint, and location
 *  subtree capacity. All arithmetic uses exact integer units (g, mm, cm³, cm²). */

import { mapNotNullish, requiredMapValue, sumOf, uniqueBy } from "#fp";
import { reachableFrom } from "#shared/graph.ts";
import {
  boxVolumeCm3OrNull,
  type LocationSpace,
  volumeLimitCm3OrNull,
} from "#shared/stock/format.ts";
import {
  locationSubtreeIds,
  type TreeLocation,
} from "#shared/stock/hierarchy.ts";
import {
  isStockItemOnHand,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import type { TrackingMode } from "#shared/stock/primitives.ts";

/** The fields of one stock item that the calculators read. */
export type StockMeasureItem = {
  readonly heightMm: number | null;
  readonly id: number;
  readonly lengthMm: number | null;
  readonly locationId: number;
  readonly name: string;
  readonly quantity: number;
  readonly sku: string;
  readonly status: StockItemStatus;
  readonly trackingMode: TrackingMode;
  readonly weightG: number | null;
  readonly widthMm: number | null;
};

/** One kit edge that the calculators read. */
export type StockKitLink = {
  readonly accessoryItemId: number;
  readonly packedInsideParent: boolean;
  readonly parentItemId: number;
  readonly quantityRequired: number;
  readonly requiredInKit: boolean;
};

/** One location that the capacity calculator reads. */
export type StockCapacityLocation = LocationSpace &
  Pick<TreeLocation, "id" | "parentId"> & {
    readonly maxWeightG: number | null;
  };

/** One measured aggregate total. Missing values never become zero. */
export type MeasuredTotal = {
  readonly measuredItems: number;
  readonly total: number;
  readonly unmeasuredItems: number;
};

/** One capacity dimension for a location subtree. */
export type CapacityDimension = {
  readonly max: number | null;
  readonly overloaded: boolean;
  readonly percent: number | null;
  /**
   * @unread-fields external-output: serialized into location capacity JSON by
   * wireLocationCapacity
   */
  readonly remaining: number | null;
  readonly unmeasuredItems: number;
  readonly used: number;
};

/** Physical totals shared by stock collection summaries and kit rollups. */
export type PhysicalTotals = {
  readonly footprintCm2: MeasuredTotal;
  readonly volumeCm3: MeasuredTotal;
  readonly weightG: MeasuredTotal;
};

/** Physical totals over a deduplicated set of stock items. */
export type StockCollectionSummary = PhysicalTotals & {
  readonly itemCount: number;
  readonly totalQuantity: number;
};

/** Live subtree capacity of one warehouse location. */
export type LocationCapacity = {
  readonly footprintCm2: MeasuredTotal;
  readonly itemCount: number;
  readonly totalQuantity: number;
  readonly volumeCm3: CapacityDimension;
  readonly weightG: CapacityDimension;
};

type PackedEdge = Pick<StockKitLink, "parentItemId" | "quantityRequired">;
type PackedParentMap = ReadonlyMap<number, PackedEdge>;

/** Unit volume in cm³, rounded up so required bin space is never understated. */
export const unitVolumeCm3OrNull = (
  item: Pick<StockMeasureItem, "heightMm" | "lengthMm" | "widthMm">,
): number | null =>
  boxVolumeCm3OrNull(item.lengthMm, item.widthMm, item.heightMm, Math.ceil);

/** Unit footprint in cm², rounded up so shelf footprint is never understated. */
export const unitFootprintCm2OrNull = (
  item: Pick<StockMeasureItem, "lengthMm" | "widthMm">,
): number | null => {
  const { lengthMm, widthMm } = item;
  if (lengthMm === null || widthMm === null) return null;
  return Math.ceil((lengthMm * widthMm) / 100);
};

/** Build the strict-forest lookup from accessory id to its packing parent. */
const packedParentsOf = (links: readonly StockKitLink[]): PackedParentMap =>
  new Map(
    links
      .filter((link) => link.packedInsideParent)
      .map((link) => [
        link.accessoryItemId,
        {
          parentItemId: link.parentItemId,
          quantityRequired: link.quantityRequired,
        },
      ]),
  );

/** Whether walking `packedParents` upward from `itemId` reaches any id in
 *  `presentIds` without looping on corrupted data. */
const hasPresentPackedAncestor = (
  itemId: number,
  presentIds: ReadonlySet<number>,
  packedParents: PackedParentMap,
): boolean => {
  const ancestors = reachableFrom(itemId, (id) => {
    const parent = packedParents.get(id);
    return parent === undefined ? [] : [parent.parentItemId];
  });
  return [...ancestors].some((id) => presentIds.has(id));
};

const EMPTY_QTY_MAP: ReadonlyMap<number, number> = new Map();

/** How many units of `item` are packed inside an enclosing ancestor present in
 *  `presentIds`. Multiplies by the parent's kit demand when rolling up a kit. */
const packedUnitsFor = (
  item: Pick<StockMeasureItem, "id" | "quantity">,
  presentIds: ReadonlySet<number>,
  packedParents: PackedParentMap,
  parentQuantities: ReadonlyMap<number, number>,
): number => {
  const direct = packedParents.get(item.id);
  if (direct === undefined) return 0;
  if (!hasPresentPackedAncestor(item.id, presentIds, packedParents)) return 0;
  const packedCap =
    direct.quantityRequired * (parentQuantities.get(direct.parentItemId) ?? 1);
  return Math.min(item.quantity, packedCap);
};

/** Fold per-item optional measurements into one `MeasuredTotal`. */
const sumMeasured = (
  items: readonly StockMeasureItem[],
  measureOf: (item: StockMeasureItem) => number | null,
): MeasuredTotal => {
  const values = items.map(measureOf);
  const measured = mapNotNullish((value: number | null) => value)(values);
  return {
    measuredItems: measured.length,
    total: sumOf((value: number) => value)(measured),
    unmeasuredItems: values.length - measured.length,
  };
};

const spatialTotal = (
  unpackedQty: number,
  fullyPacked: boolean,
  unitMeasure: number | null,
): number | null => {
  if (fullyPacked) return 0;
  return unitMeasure === null ? null : unitMeasure * unpackedQty;
};

/** Summarize physical inventory over `items`, deduplicating by `item.id`.
 *  Weight always adds. Volume and footprint suppress units packed inside a
 *  parent present in the same set. */
export const summarizeStockCollection = (
  items: readonly StockMeasureItem[],
  links: readonly StockKitLink[] = [],
  parentQuantities: ReadonlyMap<number, number> = EMPTY_QTY_MAP,
): StockCollectionSummary => {
  const uniqueItems = uniqueBy((item: StockMeasureItem) => item.id)([...items]);
  const presentIds = new Set(uniqueItems.map((item) => item.id));
  const packedParents = packedParentsOf(links);
  const unpackedById = new Map(
    uniqueItems.map((item) => {
      const packed = packedUnitsFor(
        item,
        presentIds,
        packedParents,
        parentQuantities,
      );
      const unpacked = item.quantity - packed;
      return [
        item.id,
        { fullyPacked: packed > 0 && unpacked === 0, unpacked },
      ] as const;
    }),
  );
  const spatial =
    (measure: (item: StockMeasureItem) => number | null) =>
    (item: StockMeasureItem): number | null => {
      const state = requiredMapValue(unpackedById, item.id);
      return spatialTotal(state.unpacked, state.fullyPacked, measure(item));
    };
  return {
    footprintCm2: sumMeasured(uniqueItems, spatial(unitFootprintCm2OrNull)),
    itemCount: uniqueItems.length,
    totalQuantity: sumOf((item: StockMeasureItem) => item.quantity)(
      uniqueItems,
    ),
    volumeCm3: sumMeasured(uniqueItems, spatial(unitVolumeCm3OrNull)),
    weightG: sumMeasured(uniqueItems, (item) =>
      item.weightG === null ? null : item.weightG * item.quantity,
    ),
  };
};

/** Compare one measured total against an optional limit. */
const capacityDimension = (
  measured: MeasuredTotal,
  max: number | null,
): CapacityDimension => ({
  max,
  overloaded: max !== null && measured.total > max,
  percent:
    max === null || max === 0 ? null : Math.round((measured.total / max) * 100),
  remaining: max === null ? null : max - measured.total,
  unmeasuredItems: measured.unmeasuredItems,
  used: measured.total,
});

/** Compute live subtree capacity for every location in one pass. Only on-hand
 *  items occupy warehouse space. */
export const locationCapacities = (
  locations: readonly StockCapacityLocation[],
  items: readonly StockMeasureItem[],
  links: readonly StockKitLink[],
): ReadonlyMap<number, LocationCapacity> => {
  const onHand = items.filter(isStockItemOnHand);
  return new Map(
    locations.map((location) => {
      const subtree = locationSubtreeIds(locations, location.id);
      const inSubtree = onHand.filter((item) => subtree.has(item.locationId));
      const summary = summarizeStockCollection(inSubtree, links);
      return [
        location.id,
        {
          footprintCm2: summary.footprintCm2,
          itemCount: summary.itemCount,
          totalQuantity: summary.totalQuantity,
          volumeCm3: capacityDimension(
            summary.volumeCm3,
            volumeLimitCm3OrNull(location),
          ),
          weightG: capacityDimension(summary.weightG, location.maxWeightG),
        },
      ] as const;
    }),
  );
};
