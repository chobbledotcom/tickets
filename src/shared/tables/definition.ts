// effects: pure
/**
 * The pure declaration of a typed table: its columns and, for configurable
 * tables, the keys the user may reference in a saved layout.
 *
 * No rendering lives here — `renderTable` (in `#templates/components/table.tsx`)
 * takes a `TableDefinition` and produces the JSX. Configurable layouts stay
 * pure so settings code can parse them without importing any JSX.
 */

import { allUnique } from "#shared/all-unique.ts";
import type { KeyedTableColumn, TableColumn } from "#shared/tables/column.ts";
import type { TableLayoutDefinition } from "#shared/tables/layout.ts";

type TableColumns<TRow, TContext> = readonly TableColumn<TRow, TContext>[];

type KeyedTableColumns<
  TRow,
  TContext,
  TKey extends string,
> = readonly KeyedTableColumn<TRow, TContext, TKey>[];

/** A fixed table's declaration, produced by {@link defineTable}. */
export type TableDefinition<TRow, TContext = undefined> = {
  /** The full column set, in declared order. */
  readonly columns: TableColumns<TRow, TContext>;
};

/** A keyed table's declaration, produced by {@link defineKeyedTable} or
 *  {@link attachTableRenderers}. */
export type KeyedTableDefinition<
  TRow,
  TContext = undefined,
  TKey extends string = string,
> = {
  /** The full keyed column set, in declared order. */
  readonly columns: KeyedTableColumns<TRow, TContext, TKey>;
};

/** A table whose columns are bound to a saved-layout parser. */
type ConfigurableTableDefinition<
  TRow,
  TContext = undefined,
  TKey extends string = string,
> = KeyedTableDefinition<TRow, TContext, TKey> & {
  /** The pure key/default/parser contract shared with non-UI settings code. */
  readonly layout: TableLayoutDefinition<TKey>;
};

const assertNonEmptyColumns = (columns: readonly unknown[]): void => {
  if (columns.length === 0) {
    throw new Error("defineTable: columns cannot be empty");
  }
};

/** Build an ordinary fixed table whose declared order is its only layout. */
export const defineTable = <TRow, TContext = undefined>(
  columns: TableColumns<TRow, TContext>,
): TableDefinition<TRow, TContext> => {
  assertNonEmptyColumns(columns);
  return { columns };
};

/** Build a keyed table whose columns can be reordered, hidden, or filtered by key. */
export const defineKeyedTable = <
  TRow,
  TContext = undefined,
  TKey extends string = string,
>(
  columns: KeyedTableColumns<TRow, TContext, TKey>,
): KeyedTableDefinition<TRow, TContext, TKey> => {
  assertNonEmptyColumns(columns);
  const keys = columns.map((column) => column.key);
  if (!allUnique(keys)) {
    throw new Error("defineTable: column keys must be unique");
  }
  return { columns };
};

/** Attach one exhaustive renderer record to an existing pure layout. */
export const attachTableRenderers = <TRow, TContext, TKey extends string>(
  layout: TableLayoutDefinition<TKey>,
  renderers: Readonly<Record<TKey, TableColumn<TRow, TContext>>>,
): ConfigurableTableDefinition<TRow, TContext, TKey> => {
  const columns = layout.keys.map((key) => {
    const renderer = Object.hasOwn(renderers, key) ? renderers[key] : undefined;
    if (renderer === undefined) {
      throw new Error(`attachTableRenderers: key "${key}" has no renderer`);
    }
    return { ...renderer, key };
  });
  const extraKey = Object.keys(renderers).find(
    (key) => !layout.keys.includes(key as TKey),
  );
  if (extraKey !== undefined) {
    throw new Error(
      `attachTableRenderers: renderer key "${extraKey}" is not in the layout`,
    );
  }
  assertNonEmptyColumns(columns);
  return { columns, layout };
};

/** Look up a column by key, throwing loudly if it is not in the table's set.
 *  Used by the renderer and by tests that exercise a saved layout. */
export const columnOrThrow = <TRow, TContext, TKey extends string>(
  table: KeyedTableDefinition<TRow, TContext, TKey>,
  key: TKey,
): KeyedTableColumn<TRow, TContext, TKey> => {
  const column = table.columns.find((candidate) => candidate.key === key);
  if (column === undefined) {
    throw new Error(
      `Column "${key}" is not in the table's set (have ${table.columns.map((candidate) => candidate.key).join(", ")})`,
    );
  }
  return column;
};
