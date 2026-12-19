// effects: pure
/** A link changes demand, not the items that can meet it. */
import * as v from "valibot";
import { byId, mapNotNullish, requiredMapValue } from "#fp";
import type { CamelCasedDeep } from "#shared/column-names.ts";
import type { Result } from "#shared/result.ts";
import { sha256Hex } from "#shared/sha256.ts";
import type { ImpactConflictSchema } from "#shared/stock/impact-wire.ts";
import { bookingNeedsFor } from "#shared/stock/kit-counts.ts";
import { stockOptionLabel } from "#shared/stock/targets.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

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

export type ImpactRefusal = CamelCasedDeep<
  Pick<
    v.InferOutput<typeof ImpactConflictSchema>,
    "affected_orders" | "confirm_impact"
  >
>;
export type ImpactOrder = ImpactRefusal["affectedOrders"][number];
type ImpactBooking = Omit<ImpactOrder, "changes">;
type Change = ImpactOrder["changes"][number];
export type LinkResult<Row, Failure> = Result<Row, Failure | ImpactRefusal>;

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
    : { affectedOrders, confirmImpact };
};

const Units = integerAtLeast(0);

/** Compare once per listing. Only the changed counts need the size of each booking. */
export const affectedBookings = (
  bookings: readonly ImpactBooking[],
  listingIds: readonly number[],
  changesFor: (listingId: number) => readonly Change[],
): ImpactOrder[] => {
  const perListing = new Map(listingIds.map((id) => [id, changesFor(id)]));
  return mapNotNullish((line: ImpactBooking) => {
    const changes = requiredMapValue(perListing, line.listingId);
    if (!changes.length) return null;
    return {
      ...line,
      changes: changes.map((change) => ({
        ...change,
        afterRequired: v.parse(Units, change.afterRequired * line.quantity),
        beforeRequired: v.parse(Units, change.beforeRequired * line.quantity),
      })),
    };
  })(bookings);
};

const itemNeeds = (
  needs: ReturnType<typeof bookingNeedsFor>,
  listingId: number,
) => {
  const result = needs(listingId, 1);
  if (result.kind === "broken")
    throw new RangeError(`Cannot count the stock for listing ${listingId}`);
  return byId(result.items);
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
  return (listingId: number): Change[] => {
    const old = itemNeeds(before, listingId);
    const next = itemNeeds(after, listingId);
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
