// effects: pure
/** Link edits can change what a reservation covers without moving any stock. */
import type * as v from "valibot";
import {
  byId,
  mapNotNullish,
  requiredMapValue,
  sortedNumbers,
  unique,
} from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import type { CamelCasedDeep } from "#shared/column-names.ts";
import { collectItemsWith } from "#shared/fp-cells.ts";
import type { Result } from "#shared/result.ts";
import { sha256Hex } from "#shared/sha256.ts";
import type { ImpactConflictSchema } from "#shared/stock/impact-wire.ts";
import {
  bookingCoverageFor,
  type Claim,
  type NeededItem,
  type NeededPool,
} from "#shared/stock/kit-counts.ts";
import { stockOptionLabel } from "#shared/stock/targets.ts";

export type CatalogueEdit = {
  readonly table:
    | "stock_item_listings"
    | "stock_pool_listings"
    | "stock_item_accessories";
  readonly parentId: number;
  readonly childId: number;
  /** A detached or optional link requires zero units. */
  readonly quantityRequired: number;
};

export type ImpactOrder = BookingPeriod &
  CamelCasedDeep<
    v.InferOutput<typeof ImpactConflictSchema>["affected_orders"][number]
  >;
export type ImpactRefusal = {
  readonly affectedOrders: readonly ImpactOrder[];
  readonly confirmImpact: string;
  readonly messageKey: "stock.impact.required" | "stock.impact.changed";
};
type ImpactBooking = Omit<ImpactOrder, "changes">;
type Change = ImpactOrder["changes"][number];
export type LinkReview = ImpactRefusal & {
  readonly table: CatalogueEdit["table"];
  readonly itemName: string;
  readonly targetName: string;
  readonly quantityRequired: number;
};
export type ImpactBlock = "count_overflow" | "has_reservation";
export type LinkFailure<Failure> = Failure | ImpactBlock | LinkReview;
export type LinkResult<Row, Failure> = Result<Row, LinkFailure<Failure>>;

/** No preview is necessary if the edit has no effect or staff saw this exact effect. */
export const reviewImpact = async (
  edit: CatalogueEdit,
  affectedOrders: readonly ImpactOrder[],
  confirmation?: string,
): Promise<ImpactRefusal | null> => {
  if (!affectedOrders.length) return null;
  const confirmImpact = await sha256Hex(JSON.stringify([edit, affectedOrders]));
  return confirmation === confirmImpact
    ? null
    : {
        affectedOrders,
        confirmImpact,
        messageKey:
          confirmation === undefined
            ? "stock.impact.required"
            : "stock.impact.changed",
      };
};

type Catalogue = Parameters<typeof bookingCoverageFor>;
type Need = NeededItem | NeededPool;

const changesBetween = (
  before: readonly Need[],
  after: readonly Need[],
): Change[] => {
  const old = byId(before);
  const next = byId(after);
  const ids = unique([...old.keys(), ...next.keys()]);
  return mapNotNullish((resourceId: number): Change | null => {
    const previous = old.get(resourceId);
    const current = next.get(resourceId);
    if (
      previous?.quantity === current?.quantity &&
      previous?.assigned === current?.assigned
    )
      return null;
    const row = previous ?? requiredMapValue(next, resourceId);
    return {
      afterAssigned: current?.assigned ?? 0,
      afterRequired: current?.quantity ?? 0,
      beforeAssigned: previous?.assigned ?? 0,
      beforeRequired: previous?.quantity ?? 0,
      resourceId,
      resourceKind: "sku" in row ? "item" : "pool",
      resourceName:
        "sku" in row
          ? stockOptionLabel({ code: row.sku, name: row.name })
          : row.name,
    };
  })(sortedNumbers(ids));
};

const replaceLink = <Row extends { quantityRequired: number }>(
  rows: readonly Row[],
  parent: keyof Row,
  child: keyof Row,
  next: Row,
) => {
  const others = rows.filter(
    (row) => row[parent] !== next[parent] || row[child] !== next[child],
  );
  return next.quantityRequired ? [...others, next] : others;
};

const proposedCatalogue = (
  { table, parentId, childId, quantityRequired }: CatalogueEdit,
  poolName: string,
  [items, direct, parts, pools]: Catalogue,
): Catalogue => {
  switch (table) {
    case "stock_item_listings": {
      const links = replaceLink(direct, "stockItemId", "listingId", {
        listingId: childId,
        quantityRequired,
        stockItemId: parentId,
      });
      return [items, links, parts, pools];
    }
    case "stock_pool_listings": {
      const links = replaceLink(pools, "poolId", "listingId", {
        listingId: childId,
        poolId: parentId,
        poolName,
        quantityRequired,
      });
      return [items, direct, parts, links];
    }
    case "stock_item_accessories": {
      const links = replaceLink(parts, "parentItemId", "accessoryItemId", {
        accessoryItemId: childId,
        parentItemId: parentId,
        quantityRequired,
        requiredInKit: true,
      });
      return [items, direct, links, pools];
    }
  }
};

/** Bookings on the same listing can cover different pool slots and kit parts. */
export const affectedBookings = (
  edit: CatalogueEdit,
  itemName: string,
  catalogue: Catalogue,
  bookings: readonly ImpactBooking[],
  claims: readonly (Claim & { bookingId: number })[],
): ImpactOrder[] | "count_overflow" => {
  const before = bookingCoverageFor(...catalogue);
  const after = bookingCoverageFor(
    ...proposedCatalogue(edit, itemName, catalogue),
  );
  const reserved = Map.groupBy(claims, (row) => row.bookingId);
  const { items, result } = collectItemsWith<
    ImpactOrder,
    "count_overflow" | null
  >((emit) => {
    for (const line of bookings) {
      const rows = reserved.get(line.listingAttendeeId) ?? [];
      const previous = before(line.listingId, line.quantity, rows).needs;
      const current = after(line.listingId, line.quantity, rows).needs;
      if (previous.kind === "broken" || current.kind === "broken")
        return "count_overflow";
      const changes = [
        ...changesBetween(previous.items, current.items),
        ...changesBetween(previous.pools, current.pools),
      ];
      if (changes.length) emit({ ...line, changes });
    }
    return null;
  });
  return result ?? items;
};
