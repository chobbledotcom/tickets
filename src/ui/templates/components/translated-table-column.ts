// effects: pure
import { t } from "#i18n";
import { datetimeDayLabel } from "#shared/date-labels.ts";
import { formatDatetimeShort } from "#shared/dates.ts";
import type { TableColumn } from "#shared/tables/column.ts";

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

/** A fixed table column whose cell is one formatted value. */
export const formattedColumn = <Row, TContext = undefined>(
  headerKey: string,
  format: (row: Row) => string,
  extras: Omit<TableColumn<Row, TContext>, "cell" | "header"> = {},
): TableColumn<Row, TContext> =>
  translatedTableColumn<Row, TContext>(headerKey, format, extras);

/** Makes a fixed table column that shows one ISO datetime through `format`. */
const datetimeColumnOf =
  (format: (datetime: string) => string) =>
  <Row, TContext = undefined>(
    headerKey: string,
    datetime: (row: Row) => string,
  ): TableColumn<Row, TContext> =>
    translatedTableColumn<Row, TContext>(headerKey, (row) =>
      format(datetime(row)),
    );

/** A fixed table column that shows the day of one ISO datetime. */
export const dateLabelColumn = datetimeColumnOf(datetimeDayLabel);

/** A fixed table column that shows one ISO datetime in the site timezone. */
export const datetimeColumn = datetimeColumnOf(formatDatetimeShort);

/** A fixed table column that names one value through its copy key, such as a
 *  status read from an exhaustive label record. */
export const labelColumn = <Row, Value extends string>(
  headerKey: string,
  labelKeys: Readonly<Record<Value, string>>,
  value: (row: Row) => Value,
): TableColumn<Row> =>
  translatedTableColumn<Row>(headerKey, (row) => t(labelKeys[value(row)]));
