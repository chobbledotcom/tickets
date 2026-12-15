// effects: pure
import { t } from "#i18n";
import { formatCurrency } from "#shared/currency.ts";
import { datetimeDayLabel } from "#shared/date-labels.ts";
import { formatDatetimeShort } from "#shared/dates.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import type { ColumnKind } from "#templates/components/table-columns.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

/** Read one translated table heading in the active request. */
export const translatedTableHeader =
  (key: string): (() => string) =>
  () =>
    t(key);

/** Build a fixed table column whose header is translated when rendered.
 *  `extras` carries the optional column properties a plain heading does not
 *  need: the column kind `class`, free-form class names, and per-cell
 *  attributes. A column with those still has one declaration. */
export const translatedTableColumn = <TRow, TContext = undefined>(
  headerKey: string,
  cell: TableColumn<TRow, TContext>["cell"],
  extras: Omit<TableColumn<TRow, TContext>, "cell" | "header"> = {},
): TableColumn<TRow, TContext> => ({
  ...extras,
  cell,
  header: translatedTableHeader(headerKey),
});

type KindColumnBuilder = <Row, TContext = undefined>(
  headerKey: string,
  cell: TableColumn<Row, TContext>["cell"],
) => TableColumn<Row, TContext>;

/** Makes a fixed table column that carries one codified {@link ColumnKind}. */
const columnOfKind =
  (kind: ColumnKind): KindColumnBuilder =>
  (headerKey, cell) =>
    translatedTableColumn(headerKey, cell, { class: kind });

export const quantityColumn = columnOfKind("quantity");
export const statusColumn = columnOfKind("status");
export const invoiceColumn = columnOfKind("invoice");

/** Makes a fixed table column that reads a value and renders it through `format`. */
const mappedColumn =
  <Input>(format: (value: Input) => string, kind?: ColumnKind) =>
  <Row, TContext = undefined>(
    headerKey: string,
    read: (row: Row) => Input,
  ): TableColumn<Row, TContext> =>
    translatedTableColumn<Row, TContext>(
      headerKey,
      (row) => format(read(row)),
      kind === undefined ? {} : { class: kind },
    );

/** Build translated table columns that each read one string or number field. */
export const propertyColumns = <Key extends string>(
  entries: readonly (readonly [string, Key])[],
): TableColumn<Readonly<Record<Key, number | string>>>[] =>
  entries.map(([headerKey, key]) =>
    translatedTableColumn(headerKey, (row) => row[key]),
  );

/** A column that shows the catalog word for one field of a row. `stem` is the
 *  catalog key before the word. */
export const wordColumn = <Key extends string>(
  label: string,
  stem: string,
  key: Key,
): TableColumn<Readonly<Record<Key, string>>> => {
  const word = catalogLabel(stem);
  return translatedTableColumn(label, (row) => word(row[key]));
};

/** A fixed table column that shows the day of one ISO datetime. */
export const dateLabelColumn = mappedColumn(datetimeDayLabel);

/** A fixed table column that shows one ISO datetime in the site timezone. */
export const datetimeColumn = mappedColumn(formatDatetimeShort);

/** A fixed table column that formats one minor-unit currency amount. */
export const currencyColumn = mappedColumn(formatCurrency, "amount");

/** A fixed table column that names one value through its copy key, such as a
 *  status read from an exhaustive label record. */
export const labelColumn = <Row, Value extends string>(
  headerKey: string,
  labelKeys: Readonly<Record<Value, string>>,
  value: (row: Row) => Value,
): TableColumn<Row> =>
  translatedTableColumn<Row>(headerKey, (row) => t(labelKeys[value(row)]));
