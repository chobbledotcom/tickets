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

/** Attributes a column's cell can attach to its <td>: the values a caller
 *  may need (data-* attributes for JS hooks, simple class overrides). The
 *  `class` key overlaps with the column-level `class` kind, so the renderer
 *  merges both into one class string. */
export type TableAttrs = Record<string, string | number | boolean | undefined>;

/** One column in a fixed table: its header, cell renderer, optional
 *  column-kind class, optional per-cell attributes, and the optional pieces
 *  that drive configurable layouts (rawValue) and the guide reference
 *  table (label + description). */
export type TableColumn<TRow, TContext = undefined> = {
  /** The <th> content, or a function that reads translated copy at render time. */
  readonly header: TableHeader;
  /** Render the <td> inner content for one row. The context is the per-table
   *  `TContext` (default `undefined`); an ordinary column with no context can
   *  ignore every parameter after `row`. */
  readonly cell: (
    row: TRow,
    ctx: TContext,
    index: number,
    rows: readonly TRow[],
  ) => Child;
  /** A column-kind class (e.g. `"amount"`, `"quantity"`, `"reorder"`,
   *  `"actions"`) applied to both this column's <th> and every <td> in it.
   *  Use for the codified width/alignment kinds mirrored in
   *  `$column-kinds` in `_tables.scss`. */
  readonly class?: ColumnKind;
  /** A free-form class applied to every <td> in this column (e.g.
   *  `"cell-description"` for the listing description's truncation,
   *  `"actions-col"` for the attendee status cell). Note this does NOT set
   *  the <th>; use `headerClassName` for that. */
  readonly className?: string;
  /** A free-form class applied to this column's <th> only. Use when the
   *  header and body cells need different classes (e.g. the attendee status
   *  column's empty header but action-classed body cells). */
  readonly headerClassName?: string;
  /** Per-cell attributes (e.g. `{"data-id": row.id}`). Useful for tables
   *  whose rows carry data attributes consumed by client-side JS hooks
   *  (the duplicate-preview table). The `class` key, if set here, merges
   *  with `class` and `className` for that one cell. */
  readonly cellAttrs?: (row: TRow, ctx: TContext) => TableAttrs;
  /** Render each body cell as a semantic row header. */
  readonly rowHeader?: boolean;
  /** Return the raw, Liquid-friendly value for this column. When the user
   *  applies a Liquid filter (e.g. `{{created | date: "%B"}}`), the filter
   *  runs against this value instead of the cell renderer's output. */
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
