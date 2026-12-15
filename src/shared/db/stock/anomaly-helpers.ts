/** Shared SQL predicates and bounded table-spec runners for stock anomaly scans. */

import { type Condition, type Expr, not } from "#db/select/expression.ts";
import { from, fromWhereEqual } from "#db/select/query.ts";
import type { Node, Query } from "#db/select/shape.ts";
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
): Expr<boolean> => from(table).where(test).exists();

export const missingIn = (
  table: TableHandle<TableWithId>,
  id: Expr<number | null>,
): Expr<boolean> => not(fromWhereEqual(table, (row) => row.id)(id).exists());

export type StockTableSpec = {
  readonly key: SchemaAnomalyKey;
  readonly prefix: "stock_allocation" | "stock_item" | "stock_location";
  readonly query: (limit: number) => RowsStatement<IdStatusRow>;
  readonly withStatus?: boolean;
};

export const tableSpecAnomalies = (
  spec: StockTableSpec,
  rows: readonly IdStatusRow[],
): SchemaAnomaly[] =>
  rows.map((row) => ({
    key: spec.key,
    recordId: `${spec.prefix}:${row.id}`,
    ...(spec.withStatus ? { state: row.status } : {}),
  }));

const tableSpecFor =
  <Row extends { readonly id: Expr<number>; readonly status: Expr<string> }>(
    prefix: StockTableSpec["prefix"],
    base: Query<Row>,
  ) =>
  (
    key: SchemaAnomalyKey,
    where: (row: Row) => Condition | readonly Condition[],
    withStatus?: boolean,
  ): StockTableSpec => ({
    key,
    prefix,
    query: (limit) =>
      base
        .where(where)
        .orderBy((row) => [row.id])
        .limit(limit)
        .select((row) => ({ id: row.id, status: row.status })),
    ...(withStatus === undefined ? {} : { withStatus }),
  });

export const allocationSpec = tableSpecFor(
  "stock_allocation",
  from(tables.stock_allocations),
);
export const itemSpec = tableSpecFor("stock_item", from(tables.stock_items));
export const locationSpec = tableSpecFor(
  "stock_location",
  from(tables.stock_locations),
);
