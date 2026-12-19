// effects: pure
/** Pure stock measurement calculators: weight, volume, footprint, and location
 *  subtree capacity. All arithmetic uses exact integer units (g, mm, cm³, cm²). */

import { distinctBy } from "@std/collections/distinct-by";
import { byId, identity, mapBy, mapById, mapNotNullish, once } from "#fp";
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

/** Plaintext physical and occupancy fields read by capacity calculators.
 *  Tracking mode is present only when checked-out bulk stock must be
 *  subtracted from on-hand capacity. */
export type StockPhysicalItem = {
  readonly heightMm: number | null;
  readonly id: number;
  readonly lengthMm: number | null;
  readonly locationId: number;
  readonly quantity: number;
  readonly status: StockItemStatus;
  readonly trackingMode?: TrackingMode;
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

type UnitSplit = { readonly loose: bigint; readonly packed: bigint };

/** A write refuses a second packing parent. */
const packedParentsOf = (links: readonly StockKitLink[]) =>
  mapBy(
    "accessoryItemId",
    identity<StockKitLink>,
  )(links.filter((link) => link.packedInsideParent));

/** Physical units of one stock item currently sitting in the warehouse.
 *  Unit items follow their on-hand status. Bulk items subtract physically
 *  checked-out allocations, while future reservations remain on hand. */
export const onHandQuantityOf = (
  item: Pick<StockItemCoreFields, "quantity" | "status"> & {
    readonly trackingMode?: TrackingMode;
  },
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
  Item extends Pick<StockItemCoreFields, "id" | "quantity" | "status"> & {
    readonly trackingMode?: TrackingMode;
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

/** When a packed accessory sits inside its parent. `in_place` needs both
 *  items at the same location, and both on hand or both away. A parent that
 *  is away leaves its accessory loose on the shelf. `assembled` packs any kit
 *  accessory whose parent is in the kit. */
export type PackingMode = "assembled" | "in_place";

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
  packedParents: ReadonlyMap<number, StockKitLink>,
  packing: PackingMode,
): UnitSplit => {
  const quantity = BigInt(item.quantity);
  const edge = packedParents.get(item.id);
  const parent =
    edge === undefined ? undefined : presentById.get(edge.parentItemId);
  if (
    edge === undefined ||
    parent === undefined ||
    !packedInParent(item, parent, packing)
  ) {
    return { loose: quantity, packed: 0n };
  }
  const room = BigInt(edge.quantityRequired) * BigInt(parent.quantity);
  const packed = room < quantity ? room : quantity;
  return { loose: quantity - packed, packed };
};

/** Keep the small units until the whole collection or subtree is known. */
const EMPTY_SPACE = { loose: 0n, measured: 0, packed: 0n };

type Space = typeof EMPTY_SPACE;

const spaceOf = (unit: bigint | null, split: UnitSplit): Space =>
  unit === null
    ? EMPTY_SPACE
    : { loose: unit * split.loose, measured: 1, packed: unit * split.packed };

const addSpace = (a: Space, b: Space): Space => ({
  loose: a.loose + b.loose,
  measured: a.measured + b.measured,
  packed: a.packed + b.packed,
});

const EMPTY_TOTALS = {
  footprintMm2: EMPTY_SPACE,
  itemCount: 0,
  totalQuantity: 0n,
  volumeMm3: EMPTY_SPACE,
  weighed: 0,
  weightG: 0n,
};

type Totals = typeof EMPTY_TOTALS;

const addTotals = (a: Totals, b: Totals): Totals => ({
  footprintMm2: addSpace(a.footprintMm2, b.footprintMm2),
  itemCount: a.itemCount + b.itemCount,
  totalQuantity: a.totalQuantity + b.totalQuantity,
  volumeMm3: addSpace(a.volumeMm3, b.volumeMm3),
  weighed: a.weighed + b.weighed,
  weightG: a.weightG + b.weightG,
});

const itemTotals = (
  { lengthMm, widthMm, heightMm, weightG }: StockPhysicalItem,
  split: UnitSplit,
): Totals => {
  const totalQuantity = split.loose + split.packed;
  const area =
    lengthMm === null || widthMm === null
      ? null
      : BigInt(lengthMm) * BigInt(widthMm);
  const volume =
    area === null || heightMm === null ? null : area * BigInt(heightMm);
  return {
    footprintMm2: spaceOf(area, split),
    itemCount: 1,
    totalQuantity,
    volumeMm3: spaceOf(volume, split),
    weighed: Number(weightG !== null),
    weightG: weightG === null ? 0n : BigInt(weightG) * totalQuantity,
  };
};

const uniqueItems = (items: readonly StockPhysicalItem[]) =>
  distinctBy(items, (item) => item.id);

const totalsOf = (
  items: readonly StockPhysicalItem[],
  packedParents: ReadonlyMap<number, StockKitLink>,
  packing: PackingMode,
): Totals => {
  const present = byId(items);
  return items.reduce((sum, item) => {
    const split = unitSplitFor(item, present, packedParents, packing);
    return addTotals(sum, itemTotals(item, split));
  }, EMPTY_TOTALS);
};

const MAX_WIRE_VALUE = BigInt(Number.MAX_SAFE_INTEGER);

/** The JSON contract accepts only safe integers. Never cap a limit check. */
const wireCount = (value: bigint): number =>
  value > MAX_WIRE_VALUE
    ? Number.MAX_SAFE_INTEGER
    : value < -MAX_WIRE_VALUE
      ? Number.MIN_SAFE_INTEGER
      : Number(value);

const roundUp = (amount: bigint, divisor: bigint) =>
  (amount + divisor - 1n) / divisor;

const counts = (items: number, measuredItems: number) => ({
  measuredItems,
  unmeasuredItems: items - measuredItems,
});

const collection = (totals: Totals) => ({
  footprintCm2: {
    ...counts(totals.itemCount, totals.footprintMm2.measured),
    packedInside: wireCount(roundUp(totals.footprintMm2.packed, 100n)),
    total: wireCount(roundUp(totals.footprintMm2.loose, 100n)),
  },
  itemCount: totals.itemCount,
  totalQuantity: wireCount(totals.totalQuantity),
});

const packedVolume = (totals: Totals) =>
  wireCount(roundUp(totals.volumeMm3.packed, 1000n));

/** A packed accessory still adds its weight, but not its space. */
export const summarizeStockCollection = (
  items: readonly StockPhysicalItem[],
  links: readonly StockKitLink[] = [],
  packing: PackingMode = "in_place",
): StockCollectionSummary => {
  const totals = totalsOf(uniqueItems(items), packedParentsOf(links), packing);
  return {
    ...collection(totals),
    volumeCm3: {
      ...counts(totals.itemCount, totals.volumeMm3.measured),
      packedInside: packedVolume(totals),
      total: wireCount(roundUp(totals.volumeMm3.loose, 1000n)),
    },
    weightG: {
      ...counts(totals.itemCount, totals.weighed),
      total: wireCount(totals.weightG),
    },
  };
};

const capacityDimension = (
  items: number,
  measured: number,
  used: bigint,
  max: number | null,
): CapacityDimension => {
  const limit = max === null ? null : BigInt(max);
  return {
    ...counts(items, measured),
    max,
    overloaded: limit !== null && used > limit,
    percent:
      limit === null || limit === 0n
        ? null
        : wireCount((used * 100n + limit / 2n) / limit),
    remaining: limit === null ? null : wireCount(limit - used),
    used: wireCount(used),
  };
};

export const locationCapacity = (
  location: StockCapacityLocation,
  totals: Totals,
): LocationCapacity => ({
  ...collection(totals),
  volumeCm3: {
    ...capacityDimension(
      totals.itemCount,
      totals.volumeMm3.measured,
      roundUp(totals.volumeMm3.loose, 1000n),
      volumeLimitCm3OrNull(location),
    ),
    packedInside: packedVolume(totals),
  },
  weightG: capacityDimension(
    totals.itemCount,
    totals.weighed,
    totals.weightG,
    location.maxWeightG,
  ),
});

/** Only items on hand at the same location can share space. A parent
 *  reuses the exact totals of each bin, not its rounded display values. */
const binTotals = (
  items: readonly StockPhysicalItem[],
  packed: ReadonlyMap<number, StockKitLink>,
) => {
  const bins = Map.groupBy(
    uniqueItems(items).filter(isStockItemOnHand),
    (item) => item.locationId,
  );
  return new Map(
    Array.from(
      bins,
      ([id, rows]) =>
        [id, once(() => totalsOf(rows, packed, "assembled"))] as const,
    ),
  );
};

/** A move uses the same tree and kit links before and after the move. */
export const locationLoadReader = (
  locations: readonly StockCapacityLocation[],
  links: readonly StockKitLink[],
) => {
  const subtreeOf = locationSubtreeIds(locations);
  const packed = packedParentsOf(links);
  return (items: readonly StockPhysicalItem[]) => {
    const bins = binTotals(items, packed);
    const readBin = mapNotNullish((id: number) => bins.get(id)?.());
    return (id: number) =>
      readBin(subtreeOf(id)).reduce(addTotals, EMPTY_TOTALS);
  };
};

/** A detail page needs the contents of its subtree, but only one meter. */
export const locationCapacities = (
  locations: readonly StockCapacityLocation[],
  items: readonly StockPhysicalItem[],
  links: readonly StockKitLink[],
  targetIds?: ReadonlySet<number>,
  checkedOutByItem: ReadonlyMap<number, number> = new Map(),
): ReadonlyMap<number, LocationCapacity> => {
  const onHand = projectOnHandItems(items, checkedOutByItem);
  const read = locationLoadReader(locations, links)(onHand);
  const targets =
    targetIds === undefined
      ? locations
      : locations.filter((location) => targetIds.has(location.id));
  return mapById((location: StockCapacityLocation) =>
    locationCapacity(location, read(location.id)),
  )(targets);
};
