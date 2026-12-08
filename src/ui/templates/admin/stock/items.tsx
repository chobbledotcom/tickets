/**
 * Admin stock item page templates: the list, the create page, the Edit tab,
 * and the delete page.
 */

import type { StockItem, StockItemListRow } from "#db/stock/items.ts";
import { t } from "#i18n";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import type { ChoiceField, Field } from "#shared/forms/field.ts";
import { entityToFieldValues, type FieldValues } from "#shared/forms/values.ts";
import { stockItemRecord } from "#shared/records/stock-items.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  type AdminListPage,
  catalogParagraph,
  defineRecordPages,
  editNameColumn,
} from "#templates/admin/resource-pages.tsx";
import {
  revisionEditPanel,
  sectionedFields,
  sectionOf,
} from "#templates/admin/stock/shared.tsx";
import { idOptions } from "#templates/components/select-field.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getStockItemForm = fieldsForm(STOCK_SYSTEM.fields.item);

/** The records that an item names by id: each listing by its name, and each
 *  location by its path. */
export type StockItemChoices = {
  readonly listings: readonly { id: number; name: string }[];
  readonly locations: readonly { id: number; path: string }[];
};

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
      ...(field.required === undefined ? {} : { required: field.required }),
      options: [
        { label: t(idBox.blank), value: "" },
        ...idBox.choices(choices),
      ],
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
  translatedTableColumn("stock.item.kind", (item) =>
    t(`stock.item_kind.${item.itemKind}`),
  ),
  translatedTableColumn("stock.item.quantity", (item) => item.quantity),
  translatedTableColumn("stock.item.location", (item) => item.locationPath),
  translatedTableColumn(
    "stock.item.listing",
    (item) => item.listingName ?? "—",
  ),
];

/** The Edit tab of the page of an item. */
export const StockItemEditPanel = ({
  choices,
  item,
  error,
  values,
}: {
  choices: StockItemChoices;
  item: StockItem;
} & SubmittedValueProps): JSX.Element =>
  revisionEditPanel("stockItemEdit")(
    item,
    error,
    values,
    itemSections(
      choices,
      values ?? entityToFieldValues(item, getStockItemForm().fields, {}),
    ),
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
