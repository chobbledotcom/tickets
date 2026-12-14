// effects: pure
/**
 * What a reusable link points at: a product, a category, a news post, or a
 * page. Images and reviews both hang off the same kinds of record through
 * their own link tables.
 *
 * The naming and the SQL come from the shared record-target vocabulary. This
 * module says only which kinds a link accepts and which table each kind lives
 * in. An attach can then insist the record is really there.
 */

import * as v from "valibot";
import {
  defineRecordTarget,
  ITEM_TARGET_COLUMNS,
  type RecordTarget,
  type RecordTargets,
} from "#db/record-target.ts";
import type { TableWithId } from "#db/select/tables.ts";
import {
  STOCK_TARGET_TABLES,
  StockTargetKindSchema,
} from "#shared/stock/targets.ts";
import { guardFor } from "#shared/validation/guard.ts";

/** The kinds of record a public customer review can point at. */
export const ReviewItemLinkTypeSchema = v.picklist([
  "listing",
  "group",
  "news",
  "page",
]);

export type ReviewItemLinkType = v.InferOutput<typeof ReviewItemLinkTypeSchema>;

/** Type guard: is this link kind allowed on a public customer review? */
export const isReviewItemLinkType = guardFor(ReviewItemLinkTypeSchema);

/** The kinds of record a reusable link can point at. Images accept all six.
 *  Public reviews accept only {@link ReviewItemLinkTypeSchema}. */
export const ItemLinkTypeSchema = v.picklist([
  ...ReviewItemLinkTypeSchema.options,
  ...StockTargetKindSchema.options,
]);

export type ItemLinkType = v.InferOutput<typeof ItemLinkTypeSchema>;

/** Type guard: is this string a valid {@link ItemLinkType}? */
export const isItemLinkType = guardFor(ItemLinkTypeSchema);

/** The table each kind of link target lives in. Trusted constants, never
 *  anything a user typed. */
export const itemLinkTables = {
  group: "groups",
  listing: "listings",
  news: "news_posts",
  page: "site_pages",
  ...STOCK_TARGET_TABLES,
} as const satisfies Readonly<Record<ItemLinkType, TableWithId>>;

/** One record a link points at: its kind, and which one of that kind. */
export type ItemLinkTarget = RecordTarget<ItemLinkType>;

/** How to name and ask for the records links point at. */
export const itemLinkTargets: RecordTargets<ItemLinkType> = defineRecordTarget({
  columns: ITEM_TARGET_COLUMNS,
  kinds: ItemLinkTypeSchema.options,
  tables: itemLinkTables,
});

/** One item a link editor can offer: its kind, its id, the name it shows, and
 *  whether it is still active. */
export type ItemLinkOption = {
  active: boolean;
  id: number;
  label: string;
  type: ItemLinkType;
};

const isLinkKindIn =
  (kinds: readonly ItemLinkType[]) =>
  (type: ItemLinkType): boolean =>
    kinds.includes(type);

/** The link kinds that are public Site content: news posts and pages. */
export const isSiteContentItemLinkType = isLinkKindIn(["news", "page"]);

/** The link kinds that belong to the internal warehouse: stock items and
 *  locations. Staff-only and gated by the warehouse feature. */
export const isWarehouseItemLinkType = guardFor(StockTargetKindSchema);
