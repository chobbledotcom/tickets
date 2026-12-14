/** Shared SQL predicates and bounded table-spec runners for stock anomaly scans. */

import {
  type Condition,
  type Expr,
  equal,
  not,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import {
  type TableHandle,
  type TableName,
  type TableWithId,
  tables,
} from "#db/select/tables.ts";
import type { RowsStatement } from "#db/sql.ts";
import type {
  SchemaAnomaly,
  SchemaAnomalyKey,
} from "#shared/schema-atlas/types.ts";

export type IdStatusRow = { readonly id: number; readonly status: string };

export const STOCK_SCAN_BUDGET = 10_000;

export const hasRow = <Name extends TableName>(
  table: TableHandle<Name>,
  test: (row: Node<Name>) => Condition | readonly Condition[],
  alias?: string,
): Expr<boolean> => {
  const base = from(table);
  return (alias === undefined ? base : base.as(alias)).where(test).exists();
};

export const hasRef = <Name extends TableName>(
  table: TableHandle<Name>,
  column: (row: Node<Name>) => Expr<string | number | null>,
  id: Expr<number>,
  alias?: string,
): Expr<boolean> => hasRow(table, (row) => equal(column(row), id), alias);

export const missingIn = (
  table: TableHandle<TableWithId>,
  id: Expr<number>,
): Expr<boolean> => not(hasRef(table, (row) => row.id, id));

export type StockTableSpec<Name extends "stock_items" | "stock_locations"> = {
  readonly key: SchemaAnomalyKey;
  readonly prefix: Name extends "stock_items" ? "stock_item" : "stock_location";
  readonly table: TableHandle<Name>;
  readonly where: (row: Node<Name>) => Condition | readonly Condition[];
  readonly withStatus?: boolean;
};

export type AnyStockTableSpec =
  | StockTableSpec<"stock_items">
  | StockTableSpec<"stock_locations">;

const specSelect = <Name extends "stock_items" | "stock_locations">(
  limit: number,
  spec: StockTableSpec<Name>,
): RowsStatement<IdStatusRow> =>
  from(spec.table)
    .where(spec.where)
    .orderBy((row) => [(row as Node<"stock_items">).id])
    .limit(limit)
    .select((row) => {
      const r = row as Node<"stock_items">;
      return { id: r.id, status: r.status };
    });

export const tableSpecQuery = (
  limit: number,
  spec: AnyStockTableSpec,
): RowsStatement<IdStatusRow> =>
  spec.prefix === "stock_item"
    ? specSelect(limit, spec)
    : specSelect(limit, spec);

export const tableSpecAnomalies = (
  spec: AnyStockTableSpec,
  rows: readonly IdStatusRow[],
): SchemaAnomaly[] =>
  rows.map((row) => ({
    key: spec.key,
    recordId: `${spec.prefix}:${row.id}`,
    ...(spec.withStatus ? { state: row.status } : {}),
  }));

const tableSpecFor =
  <Name extends "stock_items" | "stock_locations">(
    prefix: StockTableSpec<Name>["prefix"],
    table: TableHandle<Name>,
  ) =>
  (
    key: SchemaAnomalyKey,
    where: (row: Node<Name>) => Condition | readonly Condition[],
    withStatus?: boolean,
  ): StockTableSpec<Name> => ({
    key,
    prefix,
    table,
    where,
    ...(withStatus === undefined ? {} : { withStatus }),
  });

export const itemSpec = tableSpecFor("stock_item", tables.stock_items);

export const locationSpec = tableSpecFor(
  "stock_location",
  tables.stock_locations,
);
