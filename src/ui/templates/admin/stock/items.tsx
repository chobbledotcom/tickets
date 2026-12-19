/** Stock collection, item Overview, and record forms. */

import { settingsRead } from "#db/settings/read.ts";
import type { ItemAllocationView } from "#db/stock/allocations/reads.ts";
import type { StockItemChoices } from "#db/stock/item-choices.ts";
import type { StockItemOverview, StockMovement } from "#db/stock/item-reads.ts";
import type { StockItem } from "#db/stock/items.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import type { ChoiceField, Field } from "#shared/forms/field.ts";
import { entityToFieldValues, type FieldValues } from "#shared/forms/values.ts";
import { stockItemRecord } from "#shared/records/stock-items.ts";
import {
  onHandQuantityOf,
  type StockCollectionSummary,
} from "#shared/stock/calculators.ts";
import {
  EMPTY_STOCK_FILTERS,
  hasActiveStockFilters,
  stockFilterHref,
} from "#shared/stock/filters.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import { canMoveStock, type MovementPlace } from "#shared/stock/items.ts";
import type { KitReadinessKind } from "#shared/stock/kit-rollup.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { errorFlash } from "#templates/admin/admin-page.tsx";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  catalogStemOf,
  recordDeletePage,
  recordName,
} from "#templates/admin/delete-page.tsx";
import {
  catalogParagraph,
  defineRecordPages,
} from "#templates/admin/resource-pages.tsx";
import { StockItemKitPanel } from "#templates/admin/stock/accessories.tsx";
import { allocationActionsColumn } from "#templates/admin/stock/allocation-actions.tsx";
import {
  StockFilterBar,
  type StockFilterBarView,
} from "#templates/admin/stock/filter-bar.tsx";
import { StockHoldsPanel } from "#templates/admin/stock/holds.tsx";
import { StockItemListingsPanel } from "#templates/admin/stock/item-listings.tsx";
import {
  defineWritableActionTable,
  stockItemSummaryColumns,
  TablePanel,
} from "#templates/admin/stock/link-section.tsx";
import { StockSummaryBanner } from "#templates/admin/stock/metrics.tsx";
import {
  allocationDateText,
  attendeeStockHref,
  itemStatusWord,
  ReturnLocations,
  revisionEditPanel,
  StatusPanel,
  StockRecordSheet,
  sectionedFields,
  sectionOf,
} from "#templates/admin/stock/shared.tsx";
import { ActionButton } from "#templates/components/actions.tsx";
import { blankThenIdOptions } from "#templates/components/select-field.tsx";
import {
  datetimeColumn,
  translatedTableColumn,
  wordColumn,
} from "#templates/components/translated-table-column.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";
import type { AdminSession } from "#types";

export const getStockItemForm = fieldsForm(STOCK_SYSTEM.fields.item);

const selectBox = (
  field: Field,
  options: ChoiceField<"select">["options"],
): ChoiceField<"select"> => ({
  label: field.label,
  name: field.name,
  options,
  required: field.required === true,
  section: sectionOf(field),
  type: "select",
});

/** The box of one field. `locationId` becomes a list of location paths, and
 *  `poolId` becomes a list of stock pools. */
const boxWithChoices =
  ({ locations, pools }: StockItemChoices) =>
  (field: Field): Field => {
    if (field.name === "locationId") {
      return selectBox(
        field,
        blankThenIdOptions(
          t("stock.item.choose_location"),
          locations,
          (location) => location.path,
        ),
      );
    }
    if (field.name === "poolId") {
      return selectBox(
        field,
        blankThenIdOptions(t("stock.item.no_pool"), pools, (pool) => pool.name),
      );
    }
    return field;
  };

/** The fields of the item form, in their fieldsets. */
const itemSections = (
  choices: StockItemChoices,
  values?: FieldValues,
  fields = getStockItemForm().fields,
): JSX.Element => sectionedFields(fields.map(boxWithChoices(choices)), values);

export const stockItemDeletePage = recordDeletePage<StockItem>(
  "stockItemDelete",
  { name: recordName },
);

/** One stock item row rendered in `/admin/stock/items`.
 *  @unread-fields dynamic-read: locationPath is read via stockItemSummaryColumns. */
export type StockItemListRow = Pick<
  StockItem,
  "id" | "itemKind" | "name" | "quantity" | "sku" | "status"
> & {
  readonly kitReadiness: KitReadinessKind;
  readonly listingNames: readonly string[];
  readonly locationPath: string;
};

/** The filter form and the totals beside the stock items table. A page that
 *  refuses its filters shows no rows and so has no totals. */
export type StockItemListView = {
  readonly bar: StockFilterBarView;
  readonly summary: StockCollectionSummary | null;
};

/** The words of the empty table. Refused filters ask for a fix first. */
const emptyListKey = ({ errors, filters }: StockFilterBarView): string => {
  if (errors.length > 0) return "stock.filter.fix";
  return hasActiveStockFilters(filters)
    ? "stock.item.none_matching"
    : "stock.item.none";
};

const stockListWords = (bar: StockFilterBarView, hasItems: boolean) => {
  if (!settingsRead.features.warehouse) {
    return {
      empty: catalogParagraph(emptyListKey(bar)),
      intro: catalogParagraph("stock.item.intro"),
    };
  }
  if (
    bar.errors.length === 0 &&
    bar.filters.statuses.length === 1 &&
    bar.filters.statuses[0] === "reserved" &&
    !hasActiveStockFilters({ ...bar.filters, statuses: [] })
  ) {
    return {
      empty: catalogParagraph("stock.item.none_reserved"),
      intro: hasItems && catalogParagraph("stock.item.reserved_hint"),
    };
  }
  const path = adminPath("stockItems", {});
  const reserved = stockFilterHref(path, {
    ...EMPTY_STOCK_FILTERS,
    statuses: ["reserved"],
  });
  return {
    empty: catalogParagraph(emptyListKey(bar)),
    intro: (
      <p>
        {t("stock.item.intro")}{" "}
        <a href={reserved}>{t("stock.item.view_reserved")}</a>
      </p>
    ),
  };
};

/** The columns of the list. A row names its location by the path, its kit
 *  readiness, and its linked listings by their names. */
const itemColumns: TableColumn<StockItemListRow>[] = [
  ...stockItemSummaryColumns,
  wordColumn("stock.item.kind", "stock.item_kind", "itemKind"),
  wordColumn("stock.kit.readiness", "stock.kit.state", "kitReadiness"),
  translatedTableColumn("stock.item.listings", (item) =>
    item.listingNames.length === 0 ? "—" : item.listingNames.join(", "),
  ),
];

/** A location as a row of history shows it. A row that holds no location
 *  shows a dash. */
const placeText = (place: MovementPlace): string => {
  if (place === "none") return "—";
  return place === "deleted"
    ? t("stock.movement.deleted_location")
    : place.path;
};

/** What the From cell of each kind of history row shows. */
const movementFrom = (movement: StockMovement): string => {
  switch (movement.kind) {
    case "move":
      return placeText(movement.fromPlace);
    case "receive":
      return "—";
    case "status_change":
      return itemStatusWord(movement.fromStatus);
  }
};

/** What the To cell of each kind of history row shows. */
const movementTo = (movement: StockMovement): string =>
  movement.kind === "status_change"
    ? itemStatusWord(movement.toStatus)
    : placeText(movement.toPlace);

/** The history of an item: when each row arrived, and what it records. */
const movementTable = defineTable<StockMovement>([
  datetimeColumn("stock.movement.when", (movement) => movement.created),
  wordColumn("stock.movement.what", "stock.movement.kind", "kind"),
  translatedTableColumn("stock.movement.from", movementFrom),
  translatedTableColumn("stock.movement.to", movementTo),
]);

export const StockItemEditPanel = ({
  choices,
  item,
  error,
  values,
}: {
  choices: StockItemChoices;
  item: StockItem;
} & SubmittedValueProps): JSX.Element => {
  const fields = getStockItemForm().fields;
  const movable = canMoveStock(item, choices.checkedOut);
  const locations = movable
    ? choices.locations
    : choices.locations.filter((location) => location.id === item.locationId);
  const notice = movable
    ? choices.checkedOut > 0 &&
      t("stock.item.partial_move", {
        count: onHandQuantityOf(item, choices.checkedOut),
        out: choices.checkedOut,
      })
    : t("stock.item.error.not_movable");
  return revisionEditPanel("stockItemEdit")(
    item,
    error,
    values,
    <>
      {notice && <p class="notice">{notice}</p>}
      {itemSections(
        { ...choices, locations },
        values ?? entityToFieldValues(item, fields, {}),
        fields,
      )}
    </>,
  );
};

type ItemAllocationRow = ItemAllocationView & {
  readonly locationId: number;
  readonly locationPath: string;
};

const itemAllocationColumns: readonly TableColumn<ItemAllocationRow>[] = [
  translatedTableColumn("terms.attendee", (row) => (
    <a href={attendeeStockHref(row.attendeeId)}>{row.attendeeName}</a>
  )),
  translatedTableColumn("terms.listing", (row) => row.listingName),
  translatedTableColumn(
    "stock.allocation.dates",
    (row) => allocationDateText(row) || "—",
  ),
  translatedTableColumn("stock.item.quantity", (row) => row.quantity),
  wordColumn("stock.item.status", "stock.allocation_status", "status"),
];

const itemAllocationsTable = (returnTo: string) =>
  defineWritableActionTable<ItemAllocationRow>(
    itemAllocationColumns,
    allocationActionsColumn(returnTo),
  );

export const StockItemOverviewPanel = (
  item: StockItem,
  overview: StockItemOverview,
  holdError?: string,
): JSX.Element => {
  const itemHref = adminPath("stockItem", { id: item.id });
  const onHand = onHandQuantityOf(item, overview.checkedOutQuantity);
  return (
    <StockRecordSheet
      details={{
        items: [
          { label: t("stock.item.sku"), value: item.sku },
          {
            href: adminPath("stockLocation", { id: overview.location.id }),
            label: t("stock.item.location"),
            value: overview.location.path,
          },
          {
            href: overview.pool
              ? adminPath("stockPool", { id: overview.pool.id })
              : undefined,
            label: t("stock.item.pool"),
            value: overview.pool?.name ?? "—",
          },
        ],
        titleKey: "stock.item.section.details",
      }}
      name={item.name}
      stats={[
        { label: t("stock.metrics.total_stock"), value: item.quantity },
        { label: t("stock.metrics.on_hand"), value: onHand },
        {
          label: t("stock.item_status.checked_out"),
          value:
            item.status === "checked_out"
              ? item.quantity
              : overview.checkedOutQuantity,
        },
      ]}
      status={{
        labelKey: "stock.item.status",
        value: itemStatusWord(
          effectiveStockStatus(item.status, overview.holds.length > 0),
        ),
      }}
    >
      {errorFlash(holdError)}
      <ReturnLocations />
      <StatusPanel
        allowedEvents={overview.allowedEvents}
        kind="item"
        row={item}
      />
      <StockHoldsPanel
        freeQuantity={overview.freeQuantity}
        holds={overview.holds}
        item={item}
        today={overview.today}
      />
      <TablePanel
        emptyKey="stock.allocation.none_for_item"
        rows={overview.allocations.map((row) => ({
          ...row,
          locationId: overview.location.id,
          locationPath: overview.location.path,
        }))}
        table={itemAllocationsTable(itemHref)}
        titleKey="stock.allocation.heading"
      />
      <StockItemKitPanel {...overview} itemId={item.id} />
      <StockItemListingsPanel {...overview} itemId={item.id} />
      <TablePanel
        rows={overview.movements}
        table={movementTable}
        titleKey="stock.movement.heading"
      />
    </StockRecordSheet>
  );
};

export const stockItemListPage = (
  rows: StockItemListRow[],
  view: StockItemListView,
  session: AdminSession,
  success?: string,
  error?: string,
): string => {
  const words = stockListWords(view.bar, rows.length > 0);
  return renderAdminPageSpec({
    actions: view.summary !== null && (
      <ActionButton
        href={stockFilterHref(adminPath("stockLabels", {}), view.bar.filters)}
      >
        {t("stock.labels.print_action")}
      </ActionButton>
    ),
    flash: { error, success },
    guide: true,
    list: {
      columns: itemColumns,
      empty: words.empty,
      intro: (
        <>
          {words.intro}
          <StockFilterBar view={view.bar} />
          {view.summary === null ? null : (
            <StockSummaryBanner summary={view.summary} />
          )}
        </>
      ),
      items: rows,
    },
    route: stockItemRecord.list,
    session,
    title: t(`terms.${catalogStemOf(stockItemRecord)}`),
  });
};

export const stockItemNewPage = (choices: StockItemChoices) =>
  defineRecordPages(stockItemRecord, {
    fieldLayout: "sections",
    renderFields: () => itemSections(choices),
  }).newPage;
