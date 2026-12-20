// effects: pure
/** A link changes demand, not the items that can meet it. */
import type * as v from "valibot";
import { byId, mapNotNullish, requiredMapValue } from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import type { CamelCasedDeep } from "#shared/column-names.ts";
import { collectItemsWith } from "#shared/fp-cells.ts";
import {
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";
import { sha256Hex } from "#shared/sha256.ts";
import type { ImpactConflictSchema } from "#shared/stock/impact-wire.ts";
import { bookingNeedsFor } from "#shared/stock/kit-counts.ts";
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

const scaleChanges = (quantity: number) =>
  parseEach((change: Change) => {
    const afterRequired = change.afterRequired * quantity;
    const beforeRequired = change.beforeRequired * quantity;
    return Number.isSafeInteger(afterRequired) &&
      Number.isSafeInteger(beforeRequired)
      ? okResult({ ...change, afterRequired, beforeRequired })
      : errorResult("count_overflow" as const);
  });

/** Compare once per listing. Only the changed counts need the size of each booking. */
export const affectedBookings = (
  bookings: readonly ImpactBooking[],
  listingIds: readonly number[],
  changesFor: (listingId: number) => readonly Change[] | "count_overflow",
): ImpactOrder[] | "count_overflow" => {
  const perListing = new Map(listingIds.map((id) => [id, changesFor(id)]));
  const { items, result } = collectItemsWith<
    ImpactOrder,
    "count_overflow" | null
  >((emit) => {
    for (const line of bookings) {
      const changes = requiredMapValue(perListing, line.listingId);
      if (changes === "count_overflow") return changes;
      if (!changes.length) continue;
      const scaled = scaleChanges(line.quantity)(changes);
      if (!scaled.ok) return scaled.error;
      emit({ ...line, changes: scaled.value });
    }
    return null;
  });
  return result ?? items;
};

const replaceLink = <Row extends { quantityRequired: number }>(
  rows: readonly Row[],
  matches: (row: Row) => boolean,
  next: Row,
) => {
  const others = rows.filter((row) => !matches(row));
  return next.quantityRequired ? [...others, next] : others;
};

type NeedInputs = Parameters<typeof bookingNeedsFor>;

/** Use the Stock tab totals on both sides. A direct item can cover a kit requirement. */
export const itemChangesFor = (
  { table, parentId, childId, quantityRequired }: CatalogueEdit,
  [items, direct, parts]: readonly [
    NeedInputs[0],
    NeedInputs[1],
    NeedInputs[2],
  ],
) => {
  const before = bookingNeedsFor(items, direct, parts, []);
  const after =
    table === "stock_item_listings"
      ? bookingNeedsFor(
          items,
          replaceLink(
            direct,
            (row) => row.stockItemId === parentId && row.listingId === childId,
            { listingId: childId, quantityRequired, stockItemId: parentId },
          ),
          parts,
          [],
        )
      : bookingNeedsFor(
          items,
          direct,
          replaceLink(
            parts,
            (row) =>
              row.parentItemId === parentId && row.accessoryItemId === childId,
            {
              accessoryItemId: childId,
              parentItemId: parentId,
              quantityRequired,
              requiredInKit: true,
            },
          ),
          [],
        );
  return (listingId: number): Change[] | "count_overflow" => {
    const previousNeeds = before(listingId, 1);
    const proposedNeeds = after(listingId, 1);
    if (previousNeeds.kind === "broken" || proposedNeeds.kind === "broken")
      return "count_overflow";
    const old = byId(previousNeeds.items);
    const next = byId(proposedNeeds.items);
    const ids = new Set([...old.keys(), ...next.keys()]);
    return mapNotNullish((id: number) => {
      const previous = old.get(id);
      const current = next.get(id);
      if (previous?.quantity === current?.quantity) return null;
      const { sku, name } = previous ?? requiredMapValue(next, id);
      return {
        afterRequired: current?.quantity ?? 0,
        beforeRequired: previous?.quantity ?? 0,
        resourceId: id,
        resourceKind: "item" as const,
        resourceName: stockOptionLabel({ code: sku, name }),
      };
    })(ids);
  };
};
