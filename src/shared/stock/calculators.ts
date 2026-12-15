// effects: pure
/** Pure stock measurement calculators: weight, volume, footprint, and location
 *  subtree capacity. All arithmetic uses exact integer units (g, mm, cm³, cm²). */

import { distinctBy } from "@std/collections/distinct-by";
import { pick } from "@std/collections/pick";
import {
  byId,
  compact,
  mapBy,
  mapById,
  mapNotNullish,
  requiredMapValue,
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

/** The fields of one stock item that the calculators read. */
export type StockMeasureItem = StockItemCoreFields & {
  readonly heightMm: number | null;
  readonly lengthMm: number | null;
  readonly locationId: number;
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

/** The product of the lengths in mm, or null when a length is missing. */
const productMmOrNull = (
  lengths: readonly (number | null)[],
): bigint | null => {
  const known = compact([...lengths]);
  return known.length < lengths.length
    ? null
    : known.reduce((product, mm) => product * BigInt(mm), 1n);
};

/** How one kind of space is measured: the measure of one unit in the small
 *  unit, and how many small units make one large unit. */
type SpaceMeasure = {
  readonly smallPerLarge: bigint;
  readonly unitMeasureOf: (item: StockMeasureItem) => bigint | null;
};

const VOLUME_CM3: SpaceMeasure = {
  smallPerLarge: 1000n,
  unitMeasureOf: ({ heightMm, lengthMm, widthMm }) =>
    productMmOrNull([lengthMm, widthMm, heightMm]),
};

const FOOTPRINT_CM2: SpaceMeasure = {
  smallPerLarge: 100n,
  unitMeasureOf: ({ lengthMm, widthMm }) =>
    productMmOrNull([lengthMm, widthMm]),
};

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const clampSafeBigInt = (value: bigint): number =>
  value > MAX_SAFE_BIGINT ? Number.MAX_SAFE_INTEGER : Number(value);

const sumBigInt = (values: readonly bigint[]): number =>
  clampSafeBigInt(values.reduce((total, value) => total + value, 0n));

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
export type PackingMode = "assembled" | "in_place";

const packedInParent = (
  item: StockMeasureItem,
  parent: StockMeasureItem,
  packing: PackingMode,
): boolean =>
  packing === "assembled" ||
  (item.locationId === parent.locationId &&
    isStockItemOnHand(item) === isStockItemOnHand(parent));

/** Split the units of `item` into loose and packed. Each unit of the parent
 *  holds `quantityRequired` units when both satisfy `packing`. */
const unitSplitFor = (
  item: StockMeasureItem,
  presentById: ReadonlyMap<number, StockMeasureItem>,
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

/** Fold per-item optional measurements into one `MeasuredTotal`. */
const sumMeasured = (
  items: readonly StockMeasureItem[],
  measureOf: (item: StockMeasureItem) => bigint | null,
): MeasuredTotal => {
  const measured = mapNotNullish(measureOf)(items);
  return {
    measuredItems: measured.length,
    total: sumBigInt(measured),
    unmeasuredItems: items.length - measured.length,
  };
};

/** The space of the loose or the packed units of one item. An item with no
 *  lengths is unmeasured whatever its count, so the count of unmeasured items
 *  equals the rows that the "Missing size" filter shows. */
const spaceOfPart =
  <Unmeasured extends bigint | null>(
    part: keyof UnitSplit,
    unmeasured: Unmeasured,
    splitById: ReadonlyMap<number, UnitSplit>,
    measure: SpaceMeasure,
  ) =>
  (item: StockMeasureItem): bigint | Unmeasured => {
    const units = requiredMapValue(splitById, item.id)[part];
    const unitMeasure = measure.unitMeasureOf(item);
    return unitMeasure === null
      ? unmeasured
      : spaceOfUnits(unitMeasure, units, measure.smallPerLarge);
  };

const spatialTotal = (
  items: readonly StockMeasureItem[],
  splitById: ReadonlyMap<number, UnitSplit>,
  measure: SpaceMeasure,
): SpatialTotal => ({
  ...sumMeasured(items, spaceOfPart("loose", null, splitById, measure)),
  packedInside: sumBigInt(
    items.map(spaceOfPart("packed", 0n, splitById, measure)),
  ),
});

const summarizeWithPackedParents = (
  items: readonly StockMeasureItem[],
  packedParents: ReadonlyMap<number, PackedEdge>,
  packing: PackingMode,
): StockCollectionSummary => {
  const uniqueItems = distinctBy(items, (item) => item.id);
  const presentById = byId(uniqueItems);
  const splitById = mapById((item: StockMeasureItem) =>
    unitSplitFor(item, presentById, packedParents, packing),
  )(uniqueItems);
  return {
    footprintCm2: spatialTotal(uniqueItems, splitById, FOOTPRINT_CM2),
    itemCount: uniqueItems.length,
    totalQuantity: sumBigInt(uniqueItems.map((item) => BigInt(item.quantity))),
    volumeCm3: spatialTotal(uniqueItems, splitById, VOLUME_CM3),
    weightG: sumMeasured(uniqueItems, (item) =>
      item.weightG === null
        ? null
        : BigInt(item.weightG) * BigInt(item.quantity),
    ),
  };
};

/** Summarize physical inventory over `items`, deduplicating by `item.id`.
 *  Weight always adds. Volume and footprint count the loose units, and name
 *  the space of the packed units apart. */
export const summarizeStockCollection = (
  items: readonly StockMeasureItem[],
  links: readonly StockKitLink[] = [],
  packing: PackingMode = "in_place",
): StockCollectionSummary =>
  summarizeWithPackedParents(items, packedParentsOf(links), packing);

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

/** Compute live subtree capacity for every location. Only on-hand items
 *  occupy warehouse space. It reads the tree and the place of each item one
 *  time: the work grows with the sizes of the subtrees. */
export const locationCapacities = (
  locations: readonly StockCapacityLocation[],
  items: readonly StockMeasureItem[],
  links: readonly StockKitLink[],
  checkedOutByItem: ReadonlyMap<number, number> = new Map(),
): ReadonlyMap<number, LocationCapacity> => {
  const onHandByLocation = Map.groupBy(
    projectOnHandItems(items, checkedOutByItem),
    (item) => item.locationId,
  );
  const subtreeOf = locationSubtreeIds(locations);
  const packedParents = packedParentsOf(links);
  return mapById((location: StockCapacityLocation): LocationCapacity => {
    const summary = summarizeWithPackedParents(
      [...subtreeOf(location.id)].flatMap(
        (id) => onHandByLocation.get(id) ?? [],
      ),
      packedParents,
      "in_place",
    );
    return {
      ...pick(summary, ["footprintCm2", "itemCount", "totalQuantity"]),
      volumeCm3: {
        ...capacityDimension(summary.volumeCm3, volumeLimitCm3OrNull(location)),
        packedInside: summary.volumeCm3.packedInside,
      },
      weightG: capacityDimension(summary.weightG, location.maxWeightG),
    };
  })(locations);
};
