/** Stock collection, item Overview, and record forms. */

import { settingsRead } from "#db/settings/read.ts";
import type {
  StockItemChoices,
  StockItemSummary,
} from "#db/stock/item-choices.ts";
import type { StockItemOverview } from "#db/stock/item-overview.ts";
import type { StockItem, StockMovement } from "#db/stock/items.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import type { ChoiceField, Field } from "#shared/forms/field.ts";
import { entityToFieldValues, type FieldValues } from "#shared/forms/values.ts";
import { stockItemRecord } from "#shared/records/stock-items.ts";
import type { StockCollectionSummary } from "#shared/stock/calculators.ts";
import {
  EMPTY_STOCK_FILTERS,
  hasActiveStockFilters,
  stockFilterHref,
} from "#shared/stock/filters.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import { itemIsMovable, type MovementPlace } from "#shared/stock/items.ts";
import type { KitReadinessKind } from "#shared/stock/kit-rollup.ts";
import { hasBatchLoan } from "#shared/stock/machines.ts";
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
import {
  StockFilterBar,
  type StockFilterBarView,
} from "#templates/admin/stock/filter-bar.tsx";
import { StockHoldsPanel } from "#templates/admin/stock/holds.tsx";
import { StockListingsPanel } from "#templates/admin/stock/item-listings.tsx";
import { ItemReservationsPanel } from "#templates/admin/stock/item-reservations.tsx";
import { stockItemSummaryColumns } from "#templates/admin/stock/link-section.tsx";
import {
  KitSummaryPanel,
  StockSummaryBanner,
} from "#templates/admin/stock/metrics.tsx";
import {
  revisionEditPanel,
  StatusPanel,
  StockRecordSheet,
  sectionedFields,
  sectionOf,
  stockDetails,
  wordColumn,
} from "#templates/admin/stock/shared.tsx";
import { ActionButton } from "#templates/components/actions.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { idOptions } from "#templates/components/select-field.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  datetimeColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";
import type { AdminSession } from "#types";

export const getStockItemForm = fieldsForm(STOCK_SYSTEM.fields.item);

/** Show names and paths instead of numeric ids. */
const boxWithChoices =
  ({ locations, pools }: StockItemChoices) =>
  (field: Field): Field => {
    if (field.name !== "locationId" && field.name !== "poolId") return field;
    const pool = field.name === "poolId";
    const list: ChoiceField<"select"> = {
      label: field.label,
      name: field.name,
      options: [
        {
          label: pool
            ? t("stock.item.no_pool")
            : t("stock.item.choose_location"),
          value: "",
        },
        ...(pool
          ? idOptions(pools, (row) => row.name)
          : idOptions(locations, (row) => row.path)),
      ],
      required: field.required === true,
      section: sectionOf(field),
      type: "select",
    };
    return list;
  };

/** The fields of the item form, in their fieldsets. */
const itemSections = (
  choices: StockItemChoices,
  values?: FieldValues,
): JSX.Element =>
  sectionedFields(
    getStockItemForm().fields.map(boxWithChoices(choices)),
    values,
  );

export const stockItemDeletePage = recordDeletePage<StockItem>(
  "stockItemDelete",
  { name: recordName },
);

/** One stock item row rendered in `/admin/stock/items`. */
export type StockItemListRow = StockItemSummary &
  Pick<StockItem, "itemKind"> & {
    readonly kitReadiness: KitReadinessKind;
    readonly listingNames: readonly string[];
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

const kitReadinessWord = catalogLabel("stock.kit.state");

/** The columns of the list. A row names its location by the path, its kit
 *  readiness, and its linked listings by their names. */
const itemColumns: TableColumn<StockItemListRow>[] = [
  ...stockItemSummaryColumns,
  wordColumn("stock.item.kind", "stock.item_kind", "itemKind"),
  translatedTableColumn("stock.kit.readiness", (item) =>
    kitReadinessWord(item.kitReadiness),
  ),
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

const statusWord = catalogLabel("stock.item_status");

/** What the From and To cells of each kind of row show. A change of status
 *  shows the two statuses. A move shows the two locations. A new item shows
 *  a dash and the location that it arrived at. */
const movementEnds = (
  movement: StockMovement,
): readonly [from: string, to: string] => {
  switch (movement.kind) {
    case "move":
      return [placeText(movement.fromPlace), placeText(movement.toPlace)];
    case "receive":
      return ["—", placeText(movement.toPlace)];
    case "status_change":
      return [statusWord(movement.fromStatus), statusWord(movement.toStatus)];
  }
};

/** One end of a row of history: 0 is From, and 1 is To. */
const movementEnd =
  (end: 0 | 1) =>
  (movement: StockMovement): string =>
    movementEnds(movement)[end];

/** The history of an item: when each row arrived, and what it records. */
const movementTable = defineTable<StockMovement>([
  datetimeColumn("stock.movement.when", (movement) => movement.created),
  wordColumn("stock.movement.what", "stock.movement.kind", "kind"),
  translatedTableColumn("stock.movement.from", movementEnd(0)),
  translatedTableColumn("stock.movement.to", movementEnd(1)),
]);

const batchCounts = (item: StockItem, onHand: number) =>
  hasBatchLoan(item, onHand) && (
    <p>
      {t("stock.physical.counts", {
        count: onHand,
        out: item.quantity - onHand,
      })}
    </p>
  );

export const StockItemEditPanel = ({
  choices,
  item,
  error,
  values,
}: {
  choices: StockItemChoices;
  item: StockItem;
} & SubmittedValueProps): JSX.Element => {
  const movable = itemIsMovable(item, choices.onHand);
  const locations = movable
    ? choices.locations
    : choices.locations.filter((location) => location.id === item.locationId);
  return revisionEditPanel("stockItemEdit")(
    item,
    error,
    values,
    <>
      {batchCounts(item, choices.onHand)}
      {!movable && <p>{t("stock.item.error.not_movable")}</p>}
      {itemSections(
        { ...choices, locations },
        values ?? entityToFieldValues(item, getStockItemForm().fields, {}),
      )}
    </>,
  );
};

export const StockItemOverviewPanel = (
  item: StockItem,
  overview: StockItemOverview,
  holdError?: string,
): JSX.Element => (
  <StockRecordSheet
    details={stockDetails(
      "item",
      item.sku,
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
    )}
    name={item.name}
    stats={[
      {
        label: t("stock.item.status"),
        value: statusWord(
          effectiveStockStatus(item.status, overview.holds.length > 0),
        ),
      },
      { label: t("stock.metrics.total_stock"), value: item.quantity },
      { label: t("stock.metrics.on_hand"), value: overview.onHand },
    ]}
  >
    {errorFlash(holdError)}
    {batchCounts(item, overview.onHand)}
    <KitSummaryPanel kitRollup={overview.kitRollup} />
    <StockHoldsPanel
      holds={overview.holds}
      item={item}
      occupiedToday={overview.occupiedToday}
      today={overview.today}
    />
    {overview.reservations.length > 0 && (
      <ItemReservationsPanel
        rows={overview.reservations}
        today={overview.today}
      />
    )}
    <StatusPanel
      held={overview.reservations.length > 0 || overview.holds.length > 0}
      kind="item"
      onHand={overview.onHand}
      row={item}
    />
    <StockItemKitPanel {...overview} itemId={item.id} />
    <StockListingsPanel
      attachAction={adminPath("stockItemListingAttach", { id: item.id })}
      attachableListings={overview.attachableListings}
      linkedListings={overview.linkedListings}
    />
    <Panel title={t("stock.movement.heading")}>
      {renderTable(movementTable, overview.movements)}
    </Panel>
  </StockRecordSheet>
);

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
