/**
 * Admin stock item page templates: the list, the create page, the Edit tab
 * with its status buttons and history, and the delete page.
 */

import type { StockItemKitMember } from "#db/stock/accessories.ts";
import type { StockItemListingMember } from "#db/stock/item-listings.ts";
import type {
  StockItem,
  StockMovement,
  stockItemChoices,
} from "#db/stock/items.ts";
import type { LinkOptionChoice } from "#db/stock/link-writes.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import type { ChoiceField, Field } from "#shared/forms/field.ts";
import { entityToFieldValues, type FieldValues } from "#shared/forms/values.ts";
import { stockItemRecord } from "#shared/records/stock-items.ts";
import type { StockCollectionSummary } from "#shared/stock/calculators.ts";
import {
  hasActiveStockFilters,
  stockFilterHref,
} from "#shared/stock/filters.ts";
import type { MovementPlace } from "#shared/stock/items.ts";
import type { KitReadinessKind, KitRollup } from "#shared/stock/kit-rollup.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  catalogStemOf,
  recordDeletePage,
  recordName,
} from "#templates/admin/delete-page.tsx";
import {
  addButton,
  catalogParagraph,
  defineRecordPages,
  editNameColumn,
} from "#templates/admin/resource-pages.tsx";
import { StockItemKitPanel } from "#templates/admin/stock/accessories.tsx";
import {
  StockFilterBar,
  type StockFilterBarView,
} from "#templates/admin/stock/filter-bar.tsx";
import { StockItemListingsPanel } from "#templates/admin/stock/item-listings.tsx";
import type { StockItemChoice } from "#templates/admin/stock/link-section.tsx";
import { StockSummaryBanner } from "#templates/admin/stock/metrics.tsx";
import {
  revisionEditPanel,
  StatusPanel,
  sectionedFields,
  sectionOf,
  wordColumn,
} from "#templates/admin/stock/shared.tsx";
import { ActionButton } from "#templates/components/actions.tsx";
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

/** The locations that an item names by id, shown by path. */
export type StockItemChoices = Awaited<ReturnType<typeof stockItemChoices>>;

/** The box of one field. `locationId` becomes a list of location paths. */
const boxWithChoices =
  ({ locations }: StockItemChoices) =>
  (field: Field): Field => {
    if (field.name !== "locationId") return field;
    const list: ChoiceField<"select"> = {
      label: field.label,
      name: field.name,
      options: [
        { label: t("stock.item.choose_location"), value: "" },
        ...idOptions(locations, (location) => location.path),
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

const kitReadinessWord = catalogLabel("stock.kit.state");

/** The columns of the list. A row names its location by the path, its kit
 *  readiness, and its linked listings by their names. */
const itemColumns: TableColumn<StockItemListRow>[] = [
  translatedTableColumn("stock.item.sku", (item) => item.sku),
  editNameColumn("stockItem"),
  wordColumn("stock.item.kind", "stock.item_kind", "itemKind"),
  translatedTableColumn("stock.item.quantity", (item) => item.quantity),
  wordColumn("stock.item.status", "stock.item_status", "status"),
  translatedTableColumn("stock.kit.readiness", (item) =>
    kitReadinessWord(item.kitReadiness),
  ),
  translatedTableColumn("stock.item.location", (item) => item.locationPath),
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

/** The Edit tab of the page of an item, with the status, its linked listings,
 *  its kit links, and the history below the form. */
export const StockItemEditPanel = ({
  accessories,
  attachableChoices,
  attachableListings,
  choices,
  item,
  kitRollup,
  linkedListings,
  movements,
  parents,
  error,
  values,
}: {
  accessories: readonly StockItemKitMember[];
  attachableChoices: readonly StockItemChoice[];
  attachableListings: readonly LinkOptionChoice[];
  choices: StockItemChoices;
  item: StockItem;
  kitRollup: KitRollup;
  linkedListings: readonly StockItemListingMember[];
  movements: readonly StockMovement[];
  parents: readonly StockItemKitMember[];
} & SubmittedValueProps): JSX.Element => (
  <>
    {revisionEditPanel("stockItemEdit")(
      item,
      error,
      values,
      itemSections(
        choices,
        values ?? entityToFieldValues(item, getStockItemForm().fields, {}),
      ),
    )}
    <StatusPanel kind="item" row={item} />
    <StockItemListingsPanel
      attachableListings={attachableListings}
      item={item}
      linkedListings={linkedListings}
    />
    <StockItemKitPanel
      accessories={accessories}
      attachableChoices={attachableChoices}
      item={item}
      kitRollup={kitRollup}
      parents={parents}
    />
    <h2>{t("stock.movement.heading")}</h2>
    {renderTable(movementTable, movements)}
  </>
);

export const stockItemListPage = (
  rows: StockItemListRow[],
  view: StockItemListView,
  session: AdminSession,
  success?: string,
  error?: string,
): string =>
  renderAdminPageSpec({
    actions: (
      <>
        {addButton(adminPath("stockItemNew", {}), "stock.item.add.heading")}
        <ActionButton href={adminPath("stockScanner", {})}>
          {t("stock.scanner.open_action")}
        </ActionButton>
        {view.summary === null ? null : (
          <ActionButton
            href={stockFilterHref(
              adminPath("stockLabels", {}),
              view.bar.filters,
            )}
          >
            {t("stock.labels.print_action")}
          </ActionButton>
        )}
      </>
    ),
    flash: { error, success },
    guide: true,
    list: {
      columns: itemColumns,
      empty: catalogParagraph(emptyListKey(view.bar)),
      intro: (
        <>
          <p>{t("stock.item.intro")}</p>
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

export const stockItemNewPage = (choices: StockItemChoices) =>
  defineRecordPages(stockItemRecord, {
    fieldLayout: "sections",
    renderFields: () => itemSections(choices),
  }).newPage;
