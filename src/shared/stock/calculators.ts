// effects: pure
/** Pure stock measurement calculators: weight, volume, footprint, and location
 *  subtree capacity. All arithmetic uses exact integer units (g, mm, cm³, cm²). */

import { distinctBy } from "@std/collections/distinct-by";
import { pick } from "@std/collections/pick";
import {
  byId,
  mapBy,
  mapById,
  mapNotNullish,
  once,
  requiredMapValue,
  sumOf,
} from "#fp";
import {
  type LocationSpace,
  volumeLimitCm3OrNull,
} from "#shared/stock/format.ts";
import {
  locationSubtreeIds,
  type TreeLocation,
} from "#shared/stock/hierarchy.ts";
import {
  isStockItemOnHand,
  type StockItemAvailability,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import {
  MAX_SAFE_BIGINT,
  type TrackingMode,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";

/** Shared identity, supply, status, and tracking fields of a stock item. */
export type StockItemCoreFields = {
  readonly id: number;
  readonly name: string;
  readonly quantity: number;
  readonly sku: string;
  readonly status: StockItemStatus;
  readonly trackingMode: TrackingMode;
};

/** Plaintext physical and occupancy fields read by capacity calculators. */
export type StockPhysicalItem = {
  readonly heightMm: number | null;
  readonly id: number;
  readonly lengthMm: number | null;
  readonly locationId: number;
  readonly quantity: number;
  readonly status: StockItemStatus;
  readonly trackingMode: TrackingMode;
  readonly weightG: number | null;
  readonly widthMm: number | null;
};

/** The fields of one stock item that display calculators and kit rollups read. */
export type StockMeasureItem = StockItemCoreFields & StockPhysicalItem;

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

/** One measured total of loose space. `packedInside` is the space of the units
 *  that sit inside a parent of the same set. `total` leaves that space out. */
export type SpatialTotal = MeasuredTotal & {
  readonly packedInside: number;
};

/** One capacity dimension for a location subtree. `used` is a lower bound
 *  when `unmeasuredItems` is above zero. */
export type CapacityDimension = {
  readonly max: number | null;
  readonly measuredItems: number;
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
  readonly footprintCm2: SpatialTotal;
  readonly volumeCm3: SpatialTotal;
  readonly weightG: MeasuredTotal;
};

/** Physical totals over a deduplicated set of stock items. */
export type StockCollectionSummary = PhysicalTotals & {
  readonly itemCount: number;
  readonly totalQuantity: number;
};

/** Live subtree capacity of one warehouse location. */
export type LocationCapacity = Pick<
  StockCollectionSummary,
  "footprintCm2" | "itemCount" | "totalQuantity"
> & {
  readonly volumeCm3: CapacityDimension & Pick<SpatialTotal, "packedInside">;
  readonly weightG: CapacityDimension;
};

type PackedEdge = Pick<StockKitLink, "parentItemId" | "quantityRequired">;

/** How many units of one item sit loose and how many sit inside its parent. */
type UnitSplit = { readonly loose: number; readonly packed: number };

/** How one kind of space is measured: the measure of one unit in the small
 *  unit, and how many small units make one large unit. */
type SpaceMeasure = {
  readonly smallPerLarge: bigint;
  readonly unitMeasureOf: (item: StockPhysicalItem) => bigint | null;
};

const VOLUME_CM3: SpaceMeasure = {
  smallPerLarge: 1000n,
  unitMeasureOf: ({ heightMm, lengthMm, widthMm }) =>
    lengthMm === null || widthMm === null || heightMm === null
      ? null
      : BigInt(lengthMm) * BigInt(widthMm) * BigInt(heightMm),
};

const FOOTPRINT_CM2: SpaceMeasure = {
  smallPerLarge: 100n,
  unitMeasureOf: ({ lengthMm, widthMm }) =>
    lengthMm === null || widthMm === null
      ? null
      : BigInt(lengthMm) * BigInt(widthMm),
};

const clampSafeBigInt = (value: bigint): number =>
  value > MAX_SAFE_BIGINT ? Number.MAX_SAFE_INTEGER : Number(value);

const sumBigInts = (values: readonly bigint[]): bigint =>
  values.reduce((total, value) => total + value, 0n);

type RawMeasured = {
  readonly measuredItems: number;
  readonly total: bigint;
  readonly unmeasuredItems: number;
};

type RawSpatial = RawMeasured & { readonly packedInside: bigint };

type RawTotals = {
  readonly footprintCm2: RawSpatial;
  readonly itemCount: number;
  readonly totalQuantity: bigint;
  readonly volumeCm3: RawSpatial;
  readonly weightG: RawMeasured;
};

/** The space that `units` units need. One round up for the whole count keeps
 *  the total from understating the space, and from overstating it per unit. */
const spaceOfUnits = (
  unitMeasure: bigint,
  units: number,
  smallPerLarge: bigint,
): bigint => (unitMeasure * BigInt(units) + smallPerLarge - 1n) / smallPerLarge;

/** Physical units of one stock item currently sitting in the warehouse.
 *  Unit items follow their on-hand status. Bulk items subtract physically
 *  checked-out allocations, while future reservations remain on hand. */
export const onHandQuantityOf = (
  item: StockItemAvailability & { readonly quantity: number },
  checkedOutQuantity: number,
): number => {
  if (!isStockItemOnHand(item)) return 0;
  return item.trackingMode === UNIT_TRACKING_MODE
    ? item.quantity
    : Math.max(0, item.quantity - checkedOutQuantity);
};

/** Project physical on-hand quantities onto items, dropping non-on-hand rows
 *  and bulk batches whose entire stock is currently checked out. */
export const projectOnHandItems = <
  Item extends StockItemAvailability & {
    readonly id: number;
    readonly quantity: number;
  },
>(
  items: readonly Item[],
  checkedOutByItem: ReadonlyMap<number, number>,
): Item[] =>
  items.flatMap((item) => {
    if (!isStockItemOnHand(item)) return [];
    const checkedOut = checkedOutByItem.get(item.id) ?? 0;
    const quantity = onHandQuantityOf(item, checkedOut);
    return quantity > 0 || checkedOut === 0 ? [{ ...item, quantity }] : [];
  });

/** The packing parent of each accessory. A write refuses a second one. */
const packedParentsOf = (
  links: readonly StockKitLink[],
): ReadonlyMap<number, PackedEdge> =>
  mapBy("accessoryItemId", (link: StockKitLink) =>
    pick(link, ["parentItemId", "quantityRequired"]),
  )(links.filter((link) => link.packedInsideParent));

/** When a packed accessory sits inside its parent. `in_place` needs both
 *  items at the same location, and both on hand or both away. A parent that
 *  is away leaves its accessory loose on the shelf. `assembled` packs any kit
 *  accessory whose parent is in the kit. */
type PackingMode = "assembled" | "in_place";

const packedInParent = (
  item: StockPhysicalItem,
  parent: StockPhysicalItem,
  packing: PackingMode,
): boolean =>
  packing === "assembled" ||
  (item.locationId === parent.locationId &&
    isStockItemOnHand(item) === isStockItemOnHand(parent));

/** Split the units of `item` into loose and packed. Each unit of the parent
 *  holds `quantityRequired` units when both satisfy `packing`. */
const unitSplitFor = (
  item: StockPhysicalItem,
  presentById: ReadonlyMap<number, StockPhysicalItem>,
  packedParents: ReadonlyMap<number, PackedEdge>,
  packing: PackingMode,
): UnitSplit => {
  const edge = packedParents.get(item.id);
  const parent =
    edge === undefined ? undefined : presentById.get(edge.parentItemId);
  if (
    edge === undefined ||
    parent === undefined ||
    !packedInParent(item, parent, packing)
  ) {
    return { loose: item.quantity, packed: 0 };
  }
  const packed = Math.min(
    item.quantity,
    edge.quantityRequired * parent.quantity,
  );
  return { loose: item.quantity - packed, packed };
};

const measuredCounts = (totalItems: number, measuredItems: number) => ({
  measuredItems,
  unmeasuredItems: totalItems - measuredItems,
});

/** Fold per-item optional measurements into exact BigInt totals. */
const rawMeasured = (
  items: readonly StockPhysicalItem[],
  measureOf: (item: StockPhysicalItem) => bigint | null,
): RawMeasured => {
  const measured = mapNotNullish(measureOf)(items);
  return {
    ...measuredCounts(items.length, measured.length),
    total: sumBigInts(measured),
  };
};

const rawSpatialTotal = (
  items: readonly StockPhysicalItem[],
  splitById: ReadonlyMap<number, UnitSplit>,
  measure: SpaceMeasure,
): RawSpatial => {
  const entries = mapNotNullish((item: StockPhysicalItem) => {
    const unitMeasure = measure.unitMeasureOf(item);
    if (unitMeasure === null) return null;
    const { loose, packed } = requiredMapValue(splitById, item.id);
    return {
      loose: spaceOfUnits(unitMeasure, loose, measure.smallPerLarge),
      packed: spaceOfUnits(unitMeasure, packed, measure.smallPerLarge),
    };
  })(items);
  const { loose, packed } = entries.reduce(
    (acc, entry) => ({
      loose: acc.loose + entry.loose,
      packed: acc.packed + entry.packed,
    }),
    { loose: 0n, packed: 0n },
  );
  return {
    ...measuredCounts(items.length, entries.length),
    packedInside: packed,
    total: loose,
  };
};

const rawTotalsOf = (
  items: readonly StockPhysicalItem[],
  packedParents: ReadonlyMap<number, PackedEdge>,
  packing: PackingMode,
): RawTotals => {
  const uniqueItems = distinctBy(items, (item) => item.id);
  const presentById = byId(uniqueItems);
  const splitById = mapById((item: StockPhysicalItem) =>
    unitSplitFor(item, presentById, packedParents, packing),
  )(uniqueItems);
  return {
    footprintCm2: rawSpatialTotal(uniqueItems, splitById, FOOTPRINT_CM2),
    itemCount: uniqueItems.length,
    totalQuantity: sumBigInts(uniqueItems.map((item) => BigInt(item.quantity))),
    volumeCm3: rawSpatialTotal(uniqueItems, splitById, VOLUME_CM3),
    weightG: rawMeasured(uniqueItems, (item) =>
      item.weightG === null
        ? null
        : BigInt(item.weightG) * BigInt(item.quantity),
    ),
  };
};

const sumMeasuredRaw = (parts: readonly RawMeasured[]): RawMeasured => ({
  measuredItems: sumOf((part: RawMeasured) => part.measuredItems)(parts),
  total: sumBigInts(parts.map((part) => part.total)),
  unmeasuredItems: sumOf((part: RawMeasured) => part.unmeasuredItems)(parts),
});

const sumSpatialRaw = (parts: readonly RawSpatial[]): RawSpatial => ({
  ...sumMeasuredRaw(parts),
  packedInside: sumBigInts(parts.map((part) => part.packedInside)),
});

const mergeRawTotals = (parts: readonly RawTotals[]): RawTotals => ({
  footprintCm2: sumSpatialRaw(parts.map((part) => part.footprintCm2)),
  itemCount: sumOf((part: RawTotals) => part.itemCount)(parts),
  totalQuantity: sumBigInts(parts.map((part) => part.totalQuantity)),
  volumeCm3: sumSpatialRaw(parts.map((part) => part.volumeCm3)),
  weightG: sumMeasuredRaw(parts.map((part) => part.weightG)),
});

const clampMeasured = (raw: RawMeasured): MeasuredTotal => ({
  measuredItems: raw.measuredItems,
  total: clampSafeBigInt(raw.total),
  unmeasuredItems: raw.unmeasuredItems,
});

const clampSpatial = (raw: RawSpatial): SpatialTotal => ({
  ...clampMeasured(raw),
  packedInside: clampSafeBigInt(raw.packedInside),
});

const clampSummary = (raw: RawTotals): StockCollectionSummary => ({
  footprintCm2: clampSpatial(raw.footprintCm2),
  itemCount: raw.itemCount,
  totalQuantity: clampSafeBigInt(raw.totalQuantity),
  volumeCm3: clampSpatial(raw.volumeCm3),
  weightG: clampMeasured(raw.weightG),
});

/** Summarize physical inventory over `items`, deduplicating by `item.id`.
 *  Weight always adds. Volume and footprint count the loose units, and name
 *  the space of the packed units apart. */
export const summarizeStockCollection = (
  items: readonly StockPhysicalItem[],
  links: readonly StockKitLink[] = [],
  packing: PackingMode = "in_place",
): StockCollectionSummary =>
  clampSummary(rawTotalsOf(items, packedParentsOf(links), packing));

/** Compare one measured total against an optional limit. */
const capacityDimension = (
  measured: MeasuredTotal,
  max: number | null,
): CapacityDimension => ({
  max,
  measuredItems: measured.measuredItems,
  overloaded: max !== null && measured.total > max,
  percent:
    max === null || max === 0 ? null : Math.round((measured.total / max) * 100),
  remaining: max === null ? null : max - measured.total,
  unmeasuredItems: measured.unmeasuredItems,
  used: measured.total,
});

/** Compute live subtree capacity for every requested location. Only on-hand
 *  items occupy warehouse space. Each non-empty location is summarized once
 *  and summed across subtrees in exact BigInt arithmetic. */
export const locationCapacities = (
  locations: readonly StockCapacityLocation[],
  items: readonly StockPhysicalItem[],
  links: readonly StockKitLink[],
  checkedOutByItem: ReadonlyMap<number, number> = new Map(),
  targetIds?: ReadonlySet<number>,
): ReadonlyMap<number, LocationCapacity> => {
  const onHandByLocation = Map.groupBy(
    projectOnHandItems(
      distinctBy(items, (item) => item.id),
      checkedOutByItem,
    ),
    (item) => item.locationId,
  );
  const subtreeOf = locationSubtreeIds(locations);
  const packedParents = packedParentsOf(links);
  const localRawOf = new Map(
    [...onHandByLocation.entries()].map(
      ([locId, locItems]) =>
        [
          locId,
          once(() => rawTotalsOf(locItems, packedParents, "assembled")),
        ] as const,
    ),
  );
  const targets =
    targetIds === undefined
      ? locations
      : locations.filter((location) => targetIds.has(location.id));
  return mapById((location: StockCapacityLocation): LocationCapacity => {
    const parts = mapNotNullish((id: number) => localRawOf.get(id)?.())([
      ...subtreeOf(location.id),
    ]);
    const summary = clampSummary(mergeRawTotals(parts));
    return {
      ...pick(summary, ["footprintCm2", "itemCount", "totalQuantity"]),
      volumeCm3: {
        ...capacityDimension(summary.volumeCm3, volumeLimitCm3OrNull(location)),
        packedInside: summary.volumeCm3.packedInside,
      },
      weightG: capacityDimension(summary.weightG, location.maxWeightG),
    };
  })(targets);
};
