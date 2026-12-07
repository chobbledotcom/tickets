// effects: pure
/**
 * The admin listings tables: column definitions, cell renderers, and the
 * composition helpers the dashboard, listings index, and group detail page use.
 *
 * The operator picks which columns appear, and in what order, with a
 * Liquid-style template saved in `listing_column_order`. The pure layout schema
 * lives in `#shared/tables/configurable.ts`, so settings code can parse a saved
 * template without an import of this UI module.
 *
 * Editors get a money-free variant whose name column links to the edit form,
 * because the detail page is staff-only.
 */

import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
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

/** Name cell: thumbnail + a link to the given listing page. The link target
 * varies by role — staff get the attendee detail page, editors (who can't
 * open it) get the edit form — so the path is a parameter. */
const nameCell = (e: ListingWithCount, href: string): JSX.Element => (
  <>
    <Raw html={renderListingImage(e, "listing-thumbnail", { thumb: true })} />
    <a href={href}>{e.name}</a>
  </>
);

const name: ListingRenderer = {
  ...listingColumnText("name", "header"),
  cell: (e) => nameCell(e, `/admin/listing/${e.id}`),
};

/** Editor variant: links to the edit form instead of the staff-only detail page. */
const editorName: ListingRenderer = {
  ...name,
  cell: (e) => nameCell(e, `/admin/listing/${e.id}/edit`),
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
 *  may add via a saved column template. */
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
  { ...editorName, key: "name" },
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

/** A listings table in the columns and filters the owner chose in settings. */
export const configuredListingsTable = (
  listings: readonly ListingWithCount[],
  emptyText: string,
): JSX.Element => {
  const { columnKeys, filters } = settingsRead.listingColumnLayout;
  return renderListingsTableSection({
    columnKeys,
    emptyText,
    filters,
    listings: [...listings],
  });
};

/** A listings table with an optional filter row above it and CSV-export
 *  footer below. Shared by the dashboard and the listings index. */
export const ListingsTableBlock = (
  args: ListingTableArgs & {
    csvExport?: boolean | undefined;
    csvHref?: string | undefined;
    headerHtml?: string | undefined;
  },
): JSX.Element => (
  <PageBlock>
    {args.headerHtml !== undefined && <Raw html={args.headerHtml} />}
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
