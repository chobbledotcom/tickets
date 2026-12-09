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
import { guardFor } from "#shared/validation/guard.ts";

/** The kinds of record a reusable link can point at. */
export const ItemLinkTypeSchema = v.picklist([
  "listing",
  "group",
  "news",
  "page",
]);

export type ItemLinkType = v.InferOutput<typeof ItemLinkTypeSchema>;

/** Type guard: is this string a valid {@link ItemLinkType}? */
export const isItemLinkType = guardFor(ItemLinkTypeSchema);

/** The table each kind of link target lives in. Trusted constants, never
 *  anything a user typed. */
export const itemLinkTables: Readonly<Record<ItemLinkType, TableWithId>> = {
  group: "groups",
  listing: "listings",
  news: "news_posts",
  page: "site_pages",
};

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

/** The link kinds that are public Site content: news posts and pages. */
export const isSiteContentItemLinkType = (type: ItemLinkType): boolean =>
  type === "news" || type === "page";
