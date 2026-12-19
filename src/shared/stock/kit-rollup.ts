// effects: pure
/** Count the parts of one assembled kit, including shared accessories. */

import { pick } from "@std/collections/pick";
import { sortBy } from "@std/collections/sort-by";
import * as v from "valibot";
import { mapBy, mapNotNullish, requiredMapValue, sumOf } from "#fp";
import { bindFirst } from "#shared/fp-bind.ts";
import {
  onHandQuantityOf,
  type PhysicalTotals,
  type StockItemCoreFields,
  type StockKitLink,
  type StockMeasureItem,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import {
  effectiveStockStatus,
  freeStockQuantity,
  type HeldStock,
  holdQuantity,
} from "#shared/stock/holds.ts";
import { kitPartsFor } from "#shared/stock/kit-counts.ts";
import {
  isStockItemReadyForKit,
  isStockItemReserved,
} from "#shared/stock/machines.ts";
import { type TrackingMode, UNIT_QUANTITY } from "#shared/stock/primitives.ts";

export const KitBlockerReasonSchema = v.picklist(["short_quantity", "status"]);

/** Why a required accessory blocks a kit from being ready. */
type KitBlockerReason = v.InferOutput<typeof KitBlockerReasonSchema>;

/** One required accessory blocking a kit from being ready. */
export type KitBlocker = Pick<StockMeasureItem, "name" | "sku" | "status"> & {
  readonly availableQuantity: number;
  readonly itemId: number;
  readonly reason: KitBlockerReason;
  readonly requiredQuantity: number;
};

export const KitReadinessKindSchema = v.picklist([
  "complete",
  "incomplete",
  "no_accessories",
  "quantity_overflow",
]);
export type KitReadinessKind = v.InferOutput<typeof KitReadinessKindSchema>;

/** A hold counts once per required accessory, even during a repair. */
type KitCounts = {
  readonly optionalCount: number;
  readonly ready: number;
  readonly reservedCount: number;
  readonly total: number;
};

const NO_ACCESSORIES_READINESS = {
  blocking: [],
  kind: "no_accessories",
  optionalCount: 0,
  ready: 0,
  reservedCount: 0,
  total: 0,
} as const;

const OVERFLOW_READINESS = {
  ...NO_ACCESSORIES_READINESS,
  kind: "quantity_overflow",
} as const;

/** Readiness state of one item's kit. */
type KitReadiness =
  | typeof NO_ACCESSORIES_READINESS
  | typeof OVERFLOW_READINESS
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

type KitItem = StockMeasureItem & { readonly heldQuantity?: number };
export type KitStatusItem = Pick<
  StockItemCoreFields,
  "id" | "quantity" | "status"
> & {
  readonly heldQuantity?: number;
  readonly trackingMode?: TrackingMode;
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
    if (error instanceof RangeError) return new KitQuantityOverflow(0);
    throw error;
  }
};

export const heldQuantityByItem = mapBy("stockItemId", holdQuantity);

const withOnHand = <
  Item extends Parameters<typeof onHandQuantityOf>[0] & { readonly id: number },
>(
  item: Item,
  checkedOutByItem?: ReadonlyMap<number, number>,
): Item & { readonly quantity: number } =>
  checkedOutByItem === undefined
    ? item
    : {
        ...item,
        quantity: onHandQuantityOf(item, checkedOutByItem.get(item.id) ?? 0),
      };

export const showStockAvailability =
  (heldIds: Pick<ReadonlySet<number>, "has">) =>
  <Item extends KitStatusItem>(item: Item): Item => {
    const status = effectiveStockStatus(item.status, heldIds.has(item.id));
    return status === item.status ? item : { ...item, status };
  };

/** A hold must still count when the physical status hides Reserved. */
export const withKitHolds =
  (totals: ReadonlyMap<number, number>) =>
  <Item extends KitStatusItem>(item: Item) => {
    const heldQuantity = totals.get(item.id);
    if (heldQuantity === undefined) return item;
    const status = effectiveStockStatus(item.status, true);
    return { ...item, heldQuantity, status };
  };

export const kitAvailability = (
  items: readonly StockMeasureItem[],
  holds: readonly HeldStock[],
): readonly KitItem[] => {
  if (holds.length === 0) return items;
  const totals = heldQuantityByItem(holds);
  return items.map(withKitHolds(totals));
};

/** Null means that the status blocks the part. An empty batch can still
 *  have the status Available. */
const kitQuantityOrNull = (
  item: KitStatusItem,
  reservedCountsAsReady: boolean,
): number | null => {
  if (isStockItemReadyForKit(item, reservedCountsAsReady)) return item.quantity;
  if (item.heldQuantity === undefined) return null;
  const free = freeStockQuantity(item, item.heldQuantity);
  return free === 0 ? null : free;
};

type KitMember = {
  readonly item: KitItem;
  readonly required: number;
};

const blockerOrNull = (
  reservedCountsAsReady: boolean,
  { item, required }: KitMember,
): KitBlocker | null => {
  const quantity = kitQuantityOrNull(item, reservedCountsAsReady);
  if (quantity !== null && quantity >= required) return null;
  return {
    ...pick(item, ["name", "sku", "status"]),
    availableQuantity: quantity ?? 0,
    itemId: item.id,
    reason: quantity === null ? "status" : "short_quantity",
    requiredQuantity: required,
  };
};

const blockerFor = bindFirst(blockerOrNull);
const reservedCount = sumOf(({ item }: KitMember) =>
  Number(item.heldQuantity !== undefined || isStockItemReserved(item)),
);

const readinessOf = (
  members: readonly KitMember[],
  reservedCountsAsReady: boolean,
): KitReadiness => {
  const required = members.filter((member) => member.required > 0);
  const blockers = mapNotNullish(blockerFor(reservedCountsAsReady))(required);
  const blocking = sortBy(blockers, (blocker) => blocker.itemId);
  const counts: KitCounts = {
    optionalCount: members.length - required.length,
    ready: required.length - blocking.length,
    reservedCount: reservedCount(required),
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

/** Rollup for a kit whose exact part count exceeds the safe integer limit. */
export const overflowKitRollup = (): KitRollup => ({
  ...EMPTY_KIT_ROLLUP,
  readiness: OVERFLOW_READINESS,
});

export type RequiredAccessory = {
  readonly itemId: number;
  readonly quantityRequired: number;
};

/** Only paths of required edges add to a reservation. */
export const requiredKitAccessories = (links: readonly StockKitLink[]) => {
  const countKit = kitPartsFor(links);
  const demandOf = (rootId: number) => {
    try {
      return countKit(rootId);
    } catch (error) {
      if (error instanceof RangeError) throw new KitQuantityOverflow(rootId);
      throw error;
    }
  };
  return (rootId: number): readonly RequiredAccessory[] =>
    demandOf(rootId)
      .filter(({ required }) => required > 0)
      .map(({ id, required }) => ({
        itemId: id,
        quantityRequired: required,
      }));
};

/** Readiness kind alone for stock lists, with checked-out bulk stock removed. */
export const kitReadinessKindOf = ({
  checkedOutByItem,
  itemsById,
  links,
  reservedCountsAsReady,
}: {
  readonly checkedOutByItem?: ReadonlyMap<number, number>;
  readonly itemsById: ReadonlyMap<number, KitStatusItem>;
  readonly links: readonly StockKitLink[];
  readonly reservedCountsAsReady: boolean;
}): ((rootId: number) => KitReadinessKind) => {
  const countKit = kitPartsFor(links);
  const quantityOf = (item: KitStatusItem): KitStatusItem =>
    withOnHand(item, checkedOutByItem);
  return (rootId: number): KitReadinessKind => {
    if (!itemsById.has(rootId)) return "no_accessories";
    const demand = readKitQuantity(() => countKit(rootId));
    if (demand instanceof KitQuantityOverflow) return "quantity_overflow";
    if (demand.length === 0) return "no_accessories";
    return demand.some(({ id, required }) => {
      if (required === 0) return false;
      const item = quantityOf(requiredMapValue(itemsById, id));
      return required > (kitQuantityOrNull(item, reservedCountsAsReady) ?? 0);
    })
      ? "incomplete"
      : "complete";
  };
};

/** A delete can remove the root before this read. A missing accessory is
 *  broken data and must fail the read. */
export const kitRollupFor = (
  rootId: number,
  itemsById: ReadonlyMap<number, KitItem>,
  links: readonly StockKitLink[],
  reservedCountsAsReady: boolean,
  checkedOutByItem?: ReadonlyMap<number, number>,
): KitRollup => {
  const root = itemsById.get(rootId);
  if (root === undefined) return EMPTY_KIT_ROLLUP;
  const demand = kitPartsFor(links)(rootId);
  const members = demand.map(({ id, all, required }) => ({
    item: withOnHand(requiredMapValue(itemsById, id), checkedOutByItem),
    quantity: all,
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
