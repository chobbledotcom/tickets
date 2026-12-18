// effects: pure
/**
 * Admin listings tables: column definitions, cell renderers, and helpers for
 * the dashboard, listings index, and group detail page.
 *
 * Operators set column order via a Liquid-style template in
 * `listing_column_order`, parsed by `#shared/tables/configurable.ts`.
 *
 * Editors get a money-free table whose name column links to the listing page.
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { formatCurrency } from "#shared/currency.ts";
import { datetimeDayLabel } from "#shared/date-labels.ts";
import { markdownToPlainText } from "#shared/markdown-plain-text.ts";
import type {
  KeyedTableColumn,
  ReorderColumnOptions,
  TableColumn,
} from "#shared/tables/column.ts";
import {
  configurableTableLayouts,
  type ListingColumnKey,
} from "#shared/tables/configurable.ts";
import {
  attachTableRenderers,
  defineKeyedTable,
  type KeyedTableDefinition,
} from "#shared/tables/definition.ts";
import type { TableLayoutSelection } from "#shared/tables/layout.ts";
import { PageBlock } from "#templates/components/page-structure.tsx";
import { renderTable, tableColumnText } from "#templates/components/table.tsx";
import { renderListingImage } from "#templates/public/shared.tsx";
import type { ListingWithCount } from "#types";

type ListingRenderer = TableColumn<ListingWithCount>;

const listingColumnText = tableColumnText("listings_table.column");

// ---------------------------------------------------------------------------
// Column definitions
// ---------------------------------------------------------------------------

/** Name cell: thumbnail and link to the listing page. Staff open Overview.
 * Editors land on the first tab they can see. */
const name: ListingRenderer = {
  ...listingColumnText("name", "header"),
  cell: (e) => (
    <>
      <Raw html={renderListingImage(e, "listing-thumbnail", { thumb: true })} />
      <a href={`/admin/listing/${e.id}`}>{e.name}</a>
    </>
  ),
};

const description: ListingRenderer = {
  ...listingColumnText("description"),
  cell: (e) => markdownToPlainText(e.description),
  className: "cell-description",
};

const status: ListingRenderer = {
  ...listingColumnText("status"),
  cell: (e) => (e.active ? t("common.active") : t("common.inactive")),
};

const attendees: ListingRenderer = {
  ...listingColumnText("attendees"),
  cell: (e) => `${e.attendeeCount} / ${e.maxAttendees}`,
};

const tickets: ListingRenderer = {
  ...listingColumnText("tickets"),
  cell: (e) => String(e.ticketsCount),
  rawValue: (e) => e.ticketsCount,
};

/** A column that shows one value in its display form and sorts on the value. */
const valueColumn = <Value extends number | string>(
  key: string,
  read: (listing: ListingWithCount) => Value,
  format: (value: Value) => string,
): ListingRenderer => ({
  ...listingColumnText(key),
  cell: (e) => format(read(e)),
  rawValue: read,
});

const currencyColumn = (
  key: "cost" | "profit" | "revenue",
  read: (listing: ListingWithCount) => number,
): ListingRenderer => valueColumn(key, read, formatCurrency);

const revenue = currencyColumn("revenue", (e) => e.income);
const cost = currencyColumn("cost", (e) => e.cost);
const profit = currencyColumn("profit", (e) => e.profit);
const created = valueColumn("created", (e) => e.created, datetimeDayLabel);

const date: ListingRenderer = {
  ...listingColumnText("date"),
  cell: (e) => (e.date ? datetimeDayLabel(e.date) : ""),
  rawValue: (e) => e.date || "",
};

const location: ListingRenderer = {
  ...listingColumnText("location"),
  cell: (e) => e.location,
};

const price: ListingRenderer = {
  ...listingColumnText("price"),
  cell: (e) =>
    e.unitPrice > 0 ? formatCurrency(e.unitPrice) : t("listings_table.free"),
  rawValue: (e) => e.unitPrice,
};

const renewal: ListingRenderer = {
  ...listingColumnText("renewal"),
  cell: (e) =>
    e.monthsPerUnit > 0
      ? t("listings_table.column.renewal.value", {
          months: e.monthsPerUnit,
        })
      : "",
  rawValue: (e) => e.monthsPerUnit,
};

// ---------------------------------------------------------------------------
// Table definitions
// ---------------------------------------------------------------------------

/** The staff listing table — 9 default columns plus 4 extras the operator
 *  can add via a saved column template. */
export const listingTable = attachTableRenderers(
  configurableTableLayouts.listing,
  {
    attendees,
    cost,
    created,
    date,
    description,
    location,
    name,
    price,
    profit,
    renewal,
    revenue,
    status,
    tickets,
  },
);

/* jscpd:ignore-start -- static editor listing column list, not code */
const editorListingColumns = [
  { ...name, key: "name" },
  { ...description, key: "description" },
  { ...status, key: "status" },
  { ...attendees, key: "attendees" },
  { ...tickets, key: "tickets" },
  { ...created, key: "created" },
] as const satisfies readonly KeyedTableColumn<
  ListingWithCount,
  undefined,
  ListingColumnKey
>[];
/* jscpd:ignore-end */

type EditorListingColumnKey = (typeof editorListingColumns)[number]["key"];

/** The editor listing table: a money-free subset at a fixed order. */
const editorListingTable = defineKeyedTable<
  ListingWithCount,
  undefined,
  EditorListingColumnKey
>(editorListingColumns);

// ---------------------------------------------------------------------------
// Composition helpers
// ---------------------------------------------------------------------------

type ListingRows<TKey extends ListingColumnKey> = TableLayoutSelection<TKey> & {
  listings: ListingWithCount[];
  /** The drag handle and arrows, on the listings page only. */
  readonly reorder?: ReorderColumnOptions<ListingWithCount> | undefined;
};

/** The table variant and its supported columns stay one typed choice. */
type ListingTableArgs =
  | (ListingRows<ListingColumnKey> & { readonly table?: "staff" | undefined })
  | (ListingRows<EditorListingColumnKey> & { readonly table: "editor" });

const renderListingTable = <TKey extends ListingColumnKey>(
  table: KeyedTableDefinition<ListingWithCount, undefined, TKey>,
  args: ListingRows<TKey>,
  emptyText: string,
  defaultColumnKeys?: readonly TKey[],
): JSX.Element =>
  renderTable(table, args.listings, {
    columnKeys: args.columnKeys ?? defaultColumnKeys,
    empty: emptyText,
    filters: args.filters,
    reorder: args.reorder,
    rowAttrs: (listing) => (listing.active ? {} : { class: "inactive-row" }),
  });

/** Render the listings table (rows + header + scroll wrapper). */
export const renderListingsTableSection = (
  args: ListingTableArgs & { emptyText: string },
): JSX.Element =>
  args.table === "editor"
    ? renderListingTable(editorListingTable, args, args.emptyText)
    : renderListingTable(
        listingTable,
        args,
        args.emptyText,
        listingTable.layout.defaultColumnKeys,
      );

/** A listings table with an optional filter row above it and CSV-export
 *  footer below. Shared by the dashboard and the listings index. */
export const ListingsTableBlock = (
  args: ListingTableArgs & {
    csvExport?: boolean | undefined;
    csvHref?: string | undefined;
    header?: Child | undefined;
  },
): JSX.Element => (
  <PageBlock>
    {args.header}
    {renderListingsTableSection({
      ...args,
      emptyText: t("admin.dashboard.no_listings"),
    })}
    {args.csvExport && (
      <div class="table-actions">
        <a href={args.csvHref ?? "/admin/listings/csv"}>
          {t("listings_table.export_csv")}
        </a>
      </div>
    )}
  </PageBlock>
);
