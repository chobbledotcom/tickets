/**
 * Admin stock item page templates: the list, the create page, the Edit tab
 * with its status buttons and history, and the delete page.
 */

import type { StockItemKitMember } from "#db/stock/accessories.ts";
import type {
  StockItem,
  StockItemListRow,
  StockMovement,
  stockItemChoices,
} from "#db/stock/items.ts";
import { t } from "#i18n";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import type { ChoiceField, Field } from "#shared/forms/field.ts";
import { entityToFieldValues, type FieldValues } from "#shared/forms/values.ts";
import { stockItemRecord } from "#shared/records/stock-items.ts";
import type { MovementPlace } from "#shared/stock/items.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  type AdminListPage,
  catalogParagraph,
  defineRecordPages,
  editNameColumn,
} from "#templates/admin/resource-pages.tsx";
import {
  type AttachableKitItem,
  StockItemKitPanel,
} from "#templates/admin/stock/accessories.tsx";
import {
  revisionEditPanel,
  StatusPanel,
  sectionedFields,
  sectionOf,
  wordColumn,
} from "#templates/admin/stock/shared.tsx";
import { idOptions } from "#templates/components/select-field.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  datetimeColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getStockItemForm = fieldsForm(STOCK_SYSTEM.fields.item);

/** The records that an item names by id: each listing by its name, and each
 *  location by its path. */
export type StockItemChoices = Awaited<ReturnType<typeof stockItemChoices>>;

type ReferenceField = Extract<
  (typeof STOCK_SYSTEM.fields.item)[number]["key"],
  `${string}Id`
>;

type ReferenceBox = {
  readonly blank: string;
  readonly choices: (choices: StockItemChoices) => readonly {
    label: string;
    value: string;
  }[];
};
/* jscpd:ignore-start -- static data, not code */
/** The boxes that hold the id of another record. Each one draws a list of
 *  names. `blank` is the catalog key of the choice that names no record. */
const ID_BOXES: Readonly<Partial<Record<string, ReferenceBox>>> = {
  listingId: {
    blank: "stock.item.no_listing",
    choices: ({ listings }) => idOptions(listings, (listing) => listing.name),
  },
  locationId: {
    blank: "stock.item.choose_location",
    choices: ({ locations }) =>
      idOptions(locations, (location) => location.path),
  },
} satisfies Record<ReferenceField, ReferenceBox>;
/* jscpd:ignore-end */

/** The box of one field. A box that holds the id of another record becomes
 *  a list of the names of those records. */
const boxWithChoices =
  (choices: StockItemChoices) =>
  (field: Field): Field => {
    const idBox = ID_BOXES[field.name];
    if (idBox === undefined) return field;
    const list: ChoiceField<"select"> = {
      ...(field.hint === undefined ? {} : { hint: field.hint }),
      label: field.label,
      name: field.name,
      options: [
        { label: t(idBox.blank), value: "" },
        ...idBox.choices(choices),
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

/** The columns of the list. A row names its location by the path, and its
 *  listing by the name. */
const itemColumns: TableColumn<StockItemListRow>[] = [
  translatedTableColumn("stock.item.sku", (item) => item.sku),
  editNameColumn("stockItem"),
  wordColumn("stock.item.kind", "stock.item_kind", "itemKind"),
  translatedTableColumn("stock.item.quantity", (item) => item.quantity),
  wordColumn("stock.item.status", "stock.item_status", "status"),
  translatedTableColumn("stock.item.location", (item) => item.locationPath),
  translatedTableColumn(
    "stock.item.listing",
    (item) => item.listingName ?? "—",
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

/** The Edit tab of the page of an item, with the status, its kit links, and
 *  the history below the form. */
export const StockItemEditPanel = ({
  accessories,
  attachableChoices,
  choices,
  item,
  movements,
  parents,
  error,
  values,
}: {
  accessories: readonly StockItemKitMember[];
  attachableChoices: readonly AttachableKitItem[];
  choices: StockItemChoices;
  item: StockItem;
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
    <StockItemKitPanel
      accessories={accessories}
      attachableChoices={attachableChoices}
      item={item}
      parents={parents}
    />
    <h2>{t("stock.movement.heading")}</h2>
    {renderTable(movementTable, movements)}
  </>
);

export const stockItemListPage: AdminListPage<StockItemListRow> = (...args) =>
  defineRecordPages(stockItemRecord, {
    list: {
      add: "stock.item.add.heading",
      columns: itemColumns,
      empty: catalogParagraph("stock.item.none"),
      guide: true,
      intro: catalogParagraph("stock.item.intro"),
    },
  }).listPage(...args);

export const stockItemNewPage = (choices: StockItemChoices) =>
  defineRecordPages(stockItemRecord, {
    fieldLayout: "sections",
    renderFields: () => itemSections(choices),
  }).newPage;
