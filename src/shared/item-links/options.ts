/** The link targets an admin can pick. The image library offers all allowed
 *  targets. The review form excludes warehouse targets. */

import { getAllGroupNames } from "#db/groups.ts";
import { getActiveHolidays } from "#db/holidays.ts";
import { getAllListingLinkOptions } from "#db/listings/catalog.ts";
import { getNewsPostNames } from "#db/news-posts.ts";
import { settingsRead } from "#db/settings/read.ts";
import { sitePages } from "#db/site-pages.ts";
import { getAllStockItems } from "#db/stock/items.ts";
import { getAllStockLocations } from "#db/stock/locations.ts";
import { mapParallel } from "#fp";
import { sortListings } from "#shared/sort-listings.ts";
import { inTreeOrder } from "#shared/stock/hierarchy.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
} from "#shared/stock/machines.ts";
import { type AdminLevel, isSiteRole, isStaffRole } from "#types";
import {
  type ItemLinkOption,
  type ItemLinkType,
  ItemLinkTypeSchema,
  isSiteContentItemLinkType,
  isWarehouseItemLinkType,
} from "./target.ts";

const listingOptions = async (): Promise<ItemLinkOption[]> => {
  const listings = await getAllListingLinkOptions();
  const holidays = listings.some((listing) => listing.listingType === "daily")
    ? await getActiveHolidays()
    : [];
  return sortListings(listings, holidays).map((listing) => ({
    active: listing.active,
    id: listing.id,
    label: listing.name,
    type: "listing" as const,
  }));
};

const newestOptions = (
  type: ItemLinkType,
  names: ReadonlyMap<number, string>,
): ItemLinkOption[] => {
  const options = Array.from(names, ([id, label]) => ({
    active: true,
    id,
    label,
    type,
  }));
  return options.toSorted((left, right) => right.id - left.id);
};

const stockOptions = <
  Row extends { readonly id: number; readonly name: string },
>(
  type: "stock_item" | "stock_location",
  rows: readonly Row[],
  code: (row: Row) => string,
  deletable: (row: Row) => boolean,
): ItemLinkOption[] =>
  rows.map((row) => ({
    active: !deletable(row),
    id: row.id,
    label: `${code(row)} — ${row.name}`,
    type,
  }));

const loadOptions: Record<ItemLinkType, () => Promise<ItemLinkOption[]>> = {
  group: async () => newestOptions("group", await getAllGroupNames()),
  listing: listingOptions,
  news: async () => newestOptions("news", await getNewsPostNames()),
  page: async () =>
    (await sitePages.getAll()).map(({ id, name }) => ({
      active: true,
      id,
      label: name,
      type: "page",
    })),
  stock_item: async () =>
    stockOptions(
      "stock_item",
      await getAllStockItems(),
      (item) => item.sku,
      STOCK_ITEM_MACHINE.deletable,
    ),
  stock_location: async () =>
    stockOptions(
      "stock_location",
      inTreeOrder(await getAllStockLocations()),
      (location) => location.path,
      STOCK_LOCATION_MACHINE.deletable,
    ),
};

/** The link targets this session can manage. News posts and pages need a Site
 *  role. Stock items and locations need a staff role and the warehouse feature. */
export const itemLinkOptions = async (
  adminLevel: AdminLevel,
  options: { readonly includeWarehouse?: boolean } = {},
): Promise<ItemLinkOption[]> => {
  const allowSite = isSiteRole(adminLevel);
  const allowWarehouse =
    options.includeWarehouse !== false &&
    isStaffRole(adminLevel) &&
    settingsRead.features.warehouse;
  const allowed = ItemLinkTypeSchema.options.filter(
    (kind) =>
      (allowSite || !isSiteContentItemLinkType(kind)) &&
      (allowWarehouse || !isWarehouseItemLinkType(kind)),
  );
  const loaded = await mapParallel((type: ItemLinkType) => loadOptions[type]())(
    allowed,
  );
  return loaded.flat();
};
