// effects: pure
/**
 * Typed table columns: the one declaration every rectangular admin table
 * renders from.
 *
 * Fixed tables declare plain {@link TableColumn}s in display order.
 * Configurable tables add a stable `key` via {@link KeyedTableColumn}, which
 * names the column in saved layout templates (`{{key}}`) and in the guide
 * reference table.
 *
 * JSX escapes a cell's text. An explicit `Raw` node carries trusted markup.
 */

import type { Child } from "#jsx/jsx-runtime.ts";
import type { ColumnKind } from "#templates/components/table-columns.ts";

type TableHeader = Child | (() => Child);

export type ColumnAlign = "left" | "center" | "right";

/** Per-cell `<td>` attributes (such as `data-*` hooks or class overrides). The
 *  renderer merges the `class` key with column-level classes into one class
 *  string. */
export type TableAttrs = Record<string, string | number | boolean | undefined>;

export type TableColumn<TRow, TContext = undefined> = {
  /** The <th> content, or a function that reads translated copy at render time. */
  readonly header: TableHeader;
  /** Optional hover tooltip on `<th>`, either text or translated at render time. */
  readonly headerTitle?: string | (() => string);
  /** Text alignment applied to both `<th>` and every `<td>`. */
  readonly align?: ColumnAlign;
  readonly cell: (
    row: TRow,
    ctx: TContext,
    index: number,
    rows: readonly TRow[],
  ) => Child;
  /** A column-kind class (for example `"amount"`, `"quantity"`, `"reorder"`,
   *  `"actions"`) applied to both `<th>` and every `<td>`. Use for width and
   *  alignment kinds mirrored in `$column-kinds` in `_tables.scss`. */
  readonly class?: ColumnKind;
  /** A free-form class applied to every `<td>` in this column (for example
   *  `"cell-description"` or `"actions-col"`). This does NOT set the `<th>`.
   *  Use `headerClassName` for that. */
  readonly className?: string;
  readonly headerClassName?: string;
  /** Per-cell attributes (for example `{"data-id": row.id}`). Useful for tables
   *  with data attributes read by client JS hooks. The `class` key merges with
   *  `class` and `className` for that cell. */
  readonly cellAttrs?: (row: TRow, ctx: TContext) => TableAttrs;
  /** Render each body cell as a semantic row header. */
  readonly rowHeader?: boolean;
  /** Return the raw, Liquid-friendly value for this column. Liquid filters
   *  (for example `{{created | date: "%B"}}`) run against this value instead
   *  of the cell renderer output. */
  readonly rawValue?: (row: TRow, ctx: TContext) => unknown;
  /** Short label for the column-reference table shown in the guide. A function
   *  reads translated copy only when the guide is rendered. */
  readonly label?: string | (() => string);
  /** Description for the guide, either ready text or translated at render time. */
  readonly description?: string | (() => string);
};

/** One column in a keyed or configurable table, carrying its stable layout key. */
export type KeyedTableColumn<
  TRow,
  TContext = undefined,
  TKey extends string = string,
> = TableColumn<TRow, TContext> & {
  /** Stable identifier for this column. The same key appears in configurable
   *  layout templates (`{{key}}`) and in the guide reference table. */
  readonly key: TKey;
};

/** The reorder column of one ordered list, from its declaration. `path` is
 *  the row's own path, which its two move routes hang off. `anchor` is the
 *  key the move routes name the row by. */
export type ReorderColumnOptions<TRow> = {
  readonly anchor: (row: TRow) => string;
  readonly path: (row: TRow) => string;
};
