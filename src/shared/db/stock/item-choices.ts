/** Stock item choices and the details that identify an item. */
import {
  combinePageParts,
  type PagePart,
  primaryPageRows,
} from "#db/fill-together.ts";
import { orderedNameRows } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { requireValue } from "#shared/required-value.ts";
import { inTreeOrder } from "#shared/stock/hierarchy.ts";
import { attachableListingChoices } from "#shared/stock/item-listings.ts";
import type {
  LinkOptionChoice,
  LocationPathRow,
  StockMemberSummary,
} from "./link-writes.ts";
import { onHandQuantity } from "./on-hand.ts";

export type StockItemSummary = Pick<
  DecodedRowOf<"stock_items">,
  "id" | "name" | "quantity" | "sku" | "status"
> &
  Pick<StockMemberSummary, "locationPath">;

export const locatedItems = from(tables.stock_items, { location: {} }).sortedBy(
  "id",
);

export const itemAtLocation = (
  item: Node<"stock_items", { location: object }>,
) => ({
  id: item.id,
  locationPath: item.location.path,
  name: item.name,
  sku: item.sku,
});

export type StockItemChoices = {
  readonly locations: readonly LocationPathRow[];
  readonly onHand: number;
  readonly pools: readonly LinkOptionChoice[];
};

export const stockPoolsPart = () =>
  primaryPageRows(orderedNameRows(from(tables.stock_pools)));

export const stockItemChoicesPart = (id?: number): PagePart<StockItemChoices> =>
  combinePageParts(
    {
      locations: primaryPageRows(
        from(tables.stock_locations).pick("id", "path"),
      ),
      physical: primaryPageRows(
        id !== undefined
          ? from(tables.stock_items)
              .where({ id })
              .select((row) => ({ quantity: onHandQuantity(row) }))
          : null,
      ),
      pools: stockPoolsPart(),
    },
    ({ locations, physical, pools }) => ({
      locations: inTreeOrder(locations),
      onHand:
        id !== undefined
          ? requireValue(physical[0], "Missing stock item").quantity
          : 0,
      pools,
    }),
  );

export const listingChoicesQuery = () => orderedNameRows(from(tables.listings));

export const listingChoices = (
  choices: readonly LinkOptionChoice[] | undefined,
  linked: readonly { listingId: number }[],
) =>
  choices
    ? attachableListingChoices(
        choices.toReversed(),
        new Set(linked.map((link) => link.listingId)),
      )
    : [];
