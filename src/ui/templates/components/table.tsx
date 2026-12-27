// effects: pure
/**
 * Render typed table definitions through the shared scrolling table shell.
 * The renderer resolves requested and hidden columns, passes table context to
 * each cell and attaches cell and row attributes.
 *
 * Unknown requested keys fail at the table definition boundary. Cell renderers
 * return JSX children, so text is escaped unless the caller supplies `Raw`.
 */

import { filter, map } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import type {
  KeyedTableColumn,
  ReorderColumnOptions,
  TableAttrs,
  TableColumn,
} from "#shared/tables/column.ts";
import {
  columnOrThrow,
  defineTable,
  type KeyedTableDefinition,
  type TableDefinition,
} from "#shared/tables/definition.ts";
import type { TableLayoutSelection } from "#shared/tables/layout.ts";
import {
  neighbourAnchors,
  ReorderArrows,
} from "#templates/components/reorder.tsx";
import { colClass } from "#templates/components/table-columns.ts";
import { renderFilteredValue } from "#templates/components/table-filters.ts";

type TableRenderShell<TRow, TContext> = {
  /** Empty-state body rendered in a single `<td colspan>` when rows is
   *  empty. When omitted, an empty rows array renders no body at all. */
  readonly empty?: Child | undefined;
  readonly foot?: Child | undefined;
  /** Extra class on the table-scroll wrapper. */
  readonly scrollClass?: string | undefined;
  readonly tableClass?: string | undefined;
  /** Attributes on the <tbody> element. */
  readonly bodyAttrs?: Record<string, string> | undefined;
  /** Attributes attached to each rendered data row. */
  readonly rowAttrs?:
    | ((row: TRow, context: TContext) => TableAttrs)
    | undefined;
};

type TableRenderFrame<TRow, TContext> = TableRenderShell<TRow, TContext> & {
  /** Add the standard reorder column when the site is writable. */
  readonly reorder?: ReorderColumnOptions<TRow> | undefined;
};

/** The table-context options a caller supplies: optional-undefined when the
 *  table's context type is undefined, required otherwise. Shared with the
 *  admin page spec's list part, which passes the context straight through. */
export type TableContextOptions<TContext> = [TContext] extends [undefined]
  ? { readonly context?: undefined }
  : { readonly context: TContext };

/** Per-render options for fixed tables. */
type TableRenderOptions<TRow, TContext> = TableRenderFrame<TRow, TContext> &
  TableContextOptions<TContext>;

/** Per-render keyed table options: columns, filters, context, and framing. */
type KeyedTableRenderOptions<
  TRow,
  TContext,
  TKey extends string,
> = TableRenderOptions<TRow, TContext> &
  TableLayoutSelection<TKey> & {
    /** Column keys that must NOT render even when listed in `columnKeys`.
     *  The attendee table uses this to hide columns whose data is entirely
     *  absent in the visible rows (for example email when no attendee has one). */
    readonly hiddenKeys?: ReadonlySet<TKey> | undefined;
  };

type AnyTableDefinition<TRow, TContext, TKey extends string> =
  | TableDefinition<TRow, TContext>
  | KeyedTableDefinition<TRow, TContext, TKey>;

type RenderOptionArgs<TContext, TOptions> = [TContext] extends [undefined]
  ? [options?: TOptions]
  : [options: TOptions];

const columnClasses = (
  column: Pick<TableColumn<never, never>, "align" | "class">,
  ...names: readonly (string | number | boolean | undefined)[]
): string =>
  [
    column.class === undefined ? undefined : colClass(column.class),
    column.align === undefined ? undefined : `col-align-${column.align}`,
    ...names,
  ]
    .filter((name): name is string => typeof name === "string" && name !== "")
    .join(" ");

type TranslatedColumnText = {
  description: () => string;
  header: () => Child;
  label: () => string;
};

type TableColumnText = (
  key: string,
  headerKey?: string,
) => TranslatedColumnText;

/** Bind one table's translation prefix to its column metadata. */
export const tableColumnText =
  (prefix: string): TableColumnText =>
  (key, headerKey) => {
    const label = (): string => t(`${prefix}.${key}.label`);
    return {
      description: (): string => t(`${prefix}.${key}.description`),
      header:
        headerKey === undefined
          ? label
          : (): string => t(`${prefix}.${key}.${headerKey}`),
      label,
    };
  };

const resolveColumnText = (text: Child | (() => Child)): Child =>
  typeof text === "function" ? text() : text;

const resolveGuideText = (
  text: string | (() => string) | undefined,
): string | undefined => (typeof text === "function" ? text() : text);

/** Split `cellAttrs` into the cell-level class (merged with the column kind's
 *  class) and the remaining attributes. */
const splitCellAttrs = (
  attrs: TableAttrs | undefined,
): { class: string | number | boolean | undefined; rest: TableAttrs } => {
  if (attrs === undefined) return { class: undefined, rest: {} };
  const { class: customClass, ...rest } = attrs;
  return { class: customClass, rest };
};

type CellFilter = {
  readonly expression: string;
  readonly key: string;
};

type RenderedColumn<TRow, TContext> = {
  readonly column: TableColumn<TRow, TContext>;
  readonly filter?: CellFilter | undefined;
};

const TableCell = <TRow, TContext>({
  column,
  row,
  ctx,
  index,
  rows,
  filter,
}: {
  column: TableColumn<TRow, TContext>;
  row: TRow;
  ctx: TContext;
  index: number;
  rows: readonly TRow[];
  filter: CellFilter | undefined;
}): JSX.Element => {
  const attrs = splitCellAttrs(column.cellAttrs?.(row, ctx));
  const className = columnClasses(column, column.className, attrs.class);
  const content =
    filter !== undefined && column.rawValue !== undefined
      ? renderFilteredValue(
          filter.expression,
          column.rawValue(row, ctx),
          filter.key,
        )
      : column.cell(row, ctx, index, rows);
  const cellAttrs =
    className === "" ? attrs.rest : { class: className, ...attrs.rest };
  return column.rowHeader ? (
    <th {...cellAttrs} scope="row">
      {content}
    </th>
  ) : (
    <td {...cellAttrs}>{content}</td>
  );
};

const headerCell = <TRow, TContext>(
  column: TableColumn<TRow, TContext>,
): JSX.Element => {
  const header = resolveColumnText(column.header);
  const title = resolveGuideText(column.headerTitle);
  const className = columnClasses(column, column.headerClassName);
  return (
    <th
      {...(className === "" ? {} : { class: className })}
      {...(title === undefined ? {} : { title })}
    >
      {header}
    </th>
  );
};

/** Build the column list to actually render: from `columnKeys` (or the
 *  table's default), minus any hidden keys, with any saved filters attached. */
const resolveColumns = <TRow, TContext, TKey extends string>(
  table: AnyTableDefinition<TRow, TContext, TKey>,
  options: KeyedTableRenderOptions<TRow, TContext, TKey> | undefined,
): readonly RenderedColumn<TRow, TContext>[] => {
  const columnKeys = options?.columnKeys;
  const hiddenKeys = options?.hiddenKeys;
  const filters = options?.filters;
  if (
    columnKeys === undefined &&
    hiddenKeys === undefined &&
    filters === undefined
  ) {
    return map((column: TableColumn<TRow, TContext>) => ({ column }))(
      table.columns,
    );
  }
  const keyedTable = table as KeyedTableDefinition<TRow, TContext, TKey>;
  const selected =
    columnKeys === undefined
      ? keyedTable.columns
      : map((key: TKey) => columnOrThrow(keyedTable, key))(columnKeys);
  const visible =
    hiddenKeys === undefined
      ? selected
      : filter(
          (column: KeyedTableColumn<TRow, TContext, TKey>) =>
            !hiddenKeys.has(column.key),
        )(selected);
  return map((column: KeyedTableColumn<TRow, TContext, TKey>) => {
    const expression = filters?.get(column.key);
    return {
      column,
      filter:
        expression === undefined ? undefined : { expression, key: column.key },
    };
  })(visible);
};

/** Render the table from a resolved column list, rows, and framing options. */
const renderColumns = <TRow, TContext>(
  rows: readonly TRow[],
  dataColumns: readonly RenderedColumn<TRow, TContext>[],
  ctx: TContext,
  options: TableRenderFrame<TRow, TContext>,
): JSX.Element => {
  const reorder =
    options.reorder === undefined || isReadOnly()
      ? undefined
      : reorderColumn<TRow, TContext>(options.reorder);
  const renderedColumns =
    reorder === undefined
      ? dataColumns
      : [{ column: reorder, filter: undefined }, ...dataColumns];
  const body: Child =
    rows.length === 0 && options.empty !== undefined ? (
      <tr>
        <td colspan={renderedColumns.length}>{options.empty}</td>
      </tr>
    ) : (
      rows.map((row, index) => (
        <tr {...(options.rowAttrs?.(row, ctx) ?? {})}>
          {renderedColumns.map(({ column, filter }) => (
            <TableCell
              column={column}
              ctx={ctx}
              filter={filter}
              index={index}
              row={row}
              rows={rows}
            />
          ))}
        </tr>
      ))
    );

  return (
    <div
      class={
        options.scrollClass === undefined
          ? "table-scroll"
          : `table-scroll ${options.scrollClass}`
      }
    >
      <table class={options.tableClass}>
        <thead>
          <tr>{renderedColumns.map(({ column }) => headerCell(column))}</tr>
        </thead>
        <tbody
          {...(reorder === undefined ? {} : { "data-sortable": "" })}
          {...(options.bodyAttrs ?? {})}
        >
          {body}
        </tbody>
        {options.foot !== undefined && <tfoot>{options.foot}</tfoot>}
      </table>
    </div>
  );
};

/** Render the table from its definition + rows + options. Returns the full
 *  `<div class="table-scroll"><table>…</table></div>` shell. */
export function renderTable<TRow, TKey extends string, TContext = undefined>(
  table: KeyedTableDefinition<TRow, TContext, TKey>,
  rows: readonly TRow[],
  ...optionArgs: RenderOptionArgs<
    TContext,
    KeyedTableRenderOptions<TRow, TContext, TKey>
  >
): JSX.Element;
export function renderTable<TRow, TContext = undefined>(
  table: TableDefinition<TRow, TContext>,
  rows: readonly TRow[],
  ...optionArgs: RenderOptionArgs<TContext, TableRenderOptions<TRow, TContext>>
): JSX.Element;
export function renderTable<TRow, TKey extends string, TContext = undefined>(
  table: AnyTableDefinition<TRow, TContext, TKey>,
  rows: readonly TRow[],
  ...optionArgs: [options?: KeyedTableRenderOptions<TRow, TContext, TKey>]
): JSX.Element {
  const options = optionArgs[0];
  const columns = resolveColumns(table, options);
  return renderColumns(
    rows,
    columns,
    (options?.context ?? undefined) as TContext,
    options ?? {},
  );
}

/** Repeat text headings beside their values when the row stacks on a phone. */
export const renderStackedTable = <Row,>(
  table: TableDefinition<Row>,
  rows: readonly Row[],
): JSX.Element => {
  const columns = table.columns.map((column) => {
    const header = resolveColumnText(column.header);
    return {
      ...column,
      cellAttrs: (row: Row) => ({
        ...column.cellAttrs?.(row, undefined),
        "data-label": String(header),
      }),
      header,
    };
  });
  return renderTable({ columns }, rows, { tableClass: "stacked-table" });
};

/** Render a list part's table: the definition built from its columns, with
 *  the part's reorder controls and table context. Beside renderTable so the
 *  public signature's context guard stays in one module. */
export const renderListPartTable = <TItem, TContext = undefined>(
  columns: readonly TableColumn<TItem, TContext>[],
  items: TItem[],
  reorder: ReorderColumnOptions<TItem> | undefined,
  context: TContext | undefined,
): JSX.Element => {
  const table = defineTable(columns);
  const resolved = resolveColumns(table, undefined);
  return renderColumns(items, resolved, (context ?? undefined) as TContext, {
    ...(reorder !== undefined ? { reorder } : {}),
  });
};

/** The standard reorder column: the drag handle and the arrows, prepended to
 *  a table's columns when the operator can re-order rows. Hidden entirely in
 *  read-only mode, because the target route refuses reorder posts. */
const reorderColumn = <TRow, TContext = undefined>(
  options: ReorderColumnOptions<TRow>,
): TableColumn<TRow, TContext> => ({
  cell: (row, _ctx, index, rows) => (
    <ReorderArrows
      {...neighbourAnchors(rows, index, options.anchor)}
      anchor={options.anchor(row)}
      path={options.path(row)}
    />
  ),
  class: "reorder",
  header: () => "",
});

/** Convenience: render the column-reference table shown in the admin guide.
 *  The same `<div class="table-scroll"><table>` shell as every other table,
 *  with one row per column showing its `{{key}}` tag, label, and description. */
type ColumnReferenceSource = {
  readonly columns: readonly Pick<
    KeyedTableColumn<never, never>,
    "description" | "key" | "label"
  >[];
};

type ColumnReferenceRow = {
  readonly description: string;
  readonly key: string;
  readonly label: string;
};

const columnReferenceTable = defineTable<ColumnReferenceRow>([
  {
    cell: (row) => <code>{`{{${row.key}}}`}</code>,
    header: () => t("guide.table_reference.tag"),
  },
  {
    cell: (row) => row.label,
    header: () => t("guide.table_reference.label"),
  },
  {
    cell: (row) => row.description,
    header: () => t("guide.table_reference.description"),
  },
]);

export const renderColumnReference = (
  table: ColumnReferenceSource,
): JSX.Element => {
  const rows = table.columns.flatMap((column) => {
    const label = resolveGuideText(column.label);
    const description = resolveGuideText(column.description);
    return label === undefined || description === undefined
      ? []
      : [{ description, key: column.key, label }];
  });
  return renderTable(columnReferenceTable, rows);
};
