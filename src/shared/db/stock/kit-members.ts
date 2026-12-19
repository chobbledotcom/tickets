/** Display one stock item's kit links in both directions. */
import type { DecodedRowOf } from "#db/select/tables.ts";
import {
  type LocationPathRow,
  type StockChoiceItem,
  type StockMemberSummary,
  stockMemberResolver,
} from "#db/stock/link-writes.ts";

type StockItemAccessory = DecodedRowOf<"stock_item_accessories">;

/** One linked item on a stock item Overview. */
export type StockItemKitMember = StockItemAccessory & StockMemberSummary;

/** Split loaded kit links into sorted direct accessories and direct parents. */
export const directKitDirections = (
  links: readonly StockItemAccessory[],
  itemId: number,
) => {
  const ofDirection = (
    matchKey: "accessoryItemId" | "parentItemId",
    otherKey: "accessoryItemId" | "parentItemId",
  ) =>
    links
      .filter((link) => link[matchKey] === itemId)
      .toSorted((a, b) => a[otherKey] - b[otherKey]);
  return {
    accessories: ofDirection("parentItemId", "accessoryItemId"),
    parents: ofDirection("accessoryItemId", "parentItemId"),
  };
};

/** Assemble both kit tables of `itemId` from the loaded links, items, and
 *  location paths without extra joins. */
export const kitMembersOf = (
  links: readonly StockItemAccessory[],
  items: readonly StockChoiceItem[],
  locations: readonly LocationPathRow[],
  itemId: number,
): {
  readonly accessories: StockItemKitMember[];
  readonly parents: StockItemKitMember[];
} => {
  const toMember = stockMemberResolver(items, locations);
  const { accessories, parents } = directKitDirections(links, itemId);
  return {
    accessories: accessories.map((link) =>
      toMember(link, link.accessoryItemId),
    ),
    parents: parents.map((link) => toMember(link, link.parentItemId)),
  };
};
