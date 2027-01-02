/** The image library offers all allowed targets. Reviews exclude stock. */

import { choicePart } from "#db/choice-part.ts";
import {
  combinePageParts,
  type PagePart,
  pageRows,
  projectPageRows,
  projectPart,
  readPart,
} from "#db/fill-together.ts";
import { groupChoicesPart } from "#db/groups.ts";
import { listingLinkPart } from "#db/listings/catalog.ts";
import { settingsRead } from "#db/settings/read.ts";
import { stockItemLinkRows } from "#db/stock/items.ts";
import { stockLocationLinkPart } from "#db/stock/locations.ts";
import { activeHolidaysPart } from "#features/holidays/db.ts";
import { newsLinkRows } from "#features/news/db.ts";
import { pageLinkRows } from "#features/site-pages/db.ts";
import { mapNotNullish } from "#fp";
import { currentAdminSurface } from "#shared/admin-surface/context.ts";
import { itemLinkKindRefusal } from "#shared/images/library.ts";
import { sortListings } from "#shared/sort-listings.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
} from "#shared/stock/machines.ts";
import { stockOptionLabel } from "#shared/stock/targets.ts";
import type { NamedRecord } from "#types";
import {
  type ItemLinkOption,
  type ItemLinkType,
  ItemLinkTypeSchema,
  itemLinkTargets,
} from "./target.ts";

const namedOptions =
  (type: ItemLinkType, read: () => PagePart<NamedRecord[]>) => () =>
    projectPart(read(), (rows) =>
      rows.map(({ id, name }) => ({ active: true, id, label: name, type })),
    );

const stockOptions = <Row extends NamedRecord>(
  type: "stock_item" | "stock_location",
  rows: readonly Row[],
  code: (row: Row) => string,
  deletable: (row: Row) => boolean,
): ItemLinkOption[] =>
  rows.map((row) => ({
    active: !deletable(row),
    id: row.id,
    label: stockOptionLabel({ code: code(row), name: row.name }),
    type,
  }));

const optionParts: Record<ItemLinkType, () => PagePart<ItemLinkOption[]>> = {
  group: namedOptions("group", () =>
    projectPart(groupChoicesPart(), (rows) => rows.toReversed()),
  ),
  listing: () =>
    combinePageParts(
      { holidays: activeHolidaysPart(), listings: listingLinkPart() },
      ({ holidays, listings }) =>
        sortListings(listings, holidays).map(({ active, id, name }) => ({
          active,
          id,
          label: name,
          type: "listing" as const,
        })),
    ),
  news: namedOptions("news", () => pageRows(newsLinkRows)),
  page: namedOptions("page", () => pageRows(pageLinkRows)),
  stock_item: () =>
    projectPageRows(stockItemLinkRows, (rows) =>
      stockOptions(
        "stock_item",
        rows,
        (item) => item.sku,
        STOCK_ITEM_MACHINE.deletable,
      ),
    ),
  stock_location: () =>
    projectPart(stockLocationLinkPart(), (rows) =>
      stockOptions(
        "stock_location",
        rows,
        (location) => location.path,
        STOCK_LOCATION_MACHINE.deletable,
      ),
    ),
};

/** Check access before a target adds its reads. Keep the API's kind order. */
export const itemLinkOptionsPart = (
  kinds: readonly ItemLinkType[] = ItemLinkTypeSchema.options,
): PagePart<ItemLinkOption[]> => {
  const adminLevel = currentAdminSurface().adminLevel;
  const features = settingsRead.features;
  const parts = mapNotNullish((kind: ItemLinkType) =>
    itemLinkKindRefusal(adminLevel, features, kind) === null
      ? ([kind, optionParts[kind]()] as const)
      : null,
  )(kinds);
  return combinePageParts(Object.fromEntries(parts), (groups) =>
    Object.values(groups).flat(),
  );
};

type StoredTarget = { itemType: ItemLinkType; itemId: number };

export const readItemLinkChoices = async (
  selected: PagePart<StoredTarget[]> | StoredTarget[],
  kinds?: readonly ItemLinkType[],
) => {
  const choices = choicePart({
    options: itemLinkOptionsPart(kinds),
    selected,
  });
  const { options, selected: targets } = await readPart(choices);
  const keys = targets.map(({ itemType, itemId }) =>
    itemLinkTargets.key({ id: itemId, kind: itemType }),
  );
  return { options, selected: new Set(keys) };
};
