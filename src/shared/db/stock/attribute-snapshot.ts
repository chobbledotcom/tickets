import * as v from "valibot";
import { resultRows, type TxScope } from "#db/client.ts";
import { projectPageRows, readPart } from "#db/fill-together.ts";
import {
  type Expr,
  equal,
  equalIf,
  literal,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { liveHoldRows } from "#db/stock/hold-reads.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { firstOf } from "#shared/required-value.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

type StockTable<Kind extends StockTargetKind> =
  (typeof STOCK_TARGETS)[Kind]["table"];

type StockRowNode = Node<StockTable<StockTargetKind>>;

const OptionIds = v.array(integerAtLeast(1));

const optionIdsJson = (kind: StockTargetKind, recordId: Expr<number>) =>
  valued<string>(
    sql`(SELECT json_group_array(chosen.option_id) FROM (${from(
      tables.attribute_option_links,
    )
      .as("link")
      .where((link) => [
        equal(link.entityType, kind),
        equal(link.entityId, recordId),
      ])
      .sortedBy("optionId")
      .select((link) => ({ option_id: link.optionId }))}) AS chosen)`,
  );

/** A location and an item can have the same id. Only items have holds. */
export const stockHeld = (kind: StockTargetKind, id: Expr<number>) =>
  kind === "stock_item"
    ? liveHoldRows(todayDateInTz(settingsRead.timezone))
        .where({ stockItemId: id })
        .exists()
    : literal(0);

const snapshotFields = (kind: StockTargetKind, id: Expr<number>) => ({
  held: stockHeld(kind, id),
  optionsJson: optionIdsJson(kind, id),
});

type SnapshotFields = {
  readonly status: string;
  readonly held: boolean | 0;
  readonly optionsJson: string;
};
type SnapshotRow<Kind extends StockTargetKind> = DecodedRowOf<
  StockTable<Kind>
> &
  SnapshotFields;

const snapshot = <Row>(
  row: Row,
  { status, held, optionsJson }: SnapshotFields,
) => ({
  ...row,
  attributeOptionIds: v.parse(OptionIds, parseJsonOrNull(optionsJson)),
  status: effectiveStockStatus(status, Boolean(held)),
});

/** Read the stock row, availability and options in one statement. */
export const stockSnapshotsPart = <Kind extends StockTargetKind>(
  kind: Kind,
  id?: number,
) => {
  const table = tables[STOCK_TARGETS[kind].table];
  const rowOf = (row: Node<StockTable<Kind>>) => row as StockRowNode;
  return projectPageRows(
    typedSql<RowsStatement<SnapshotRow<Kind>>>(
      from(table)
        .where((row) => equalIf(rowOf(row).id, id))
        .orderBy((row) => [rowOf(row).id])
        .select((row) => ({
          ...row,
          ...snapshotFields(kind, rowOf(row).id),
        })),
    ),
    (rows) =>
      rows.map((stored) => {
        const { held, optionsJson, ...row } = stored;
        return snapshot(row, stored);
      }),
  );
};

/** Read the stock row, availability and options in one statement. */
export const readStockSnapshots = <Kind extends StockTargetKind>(
  kind: Kind,
  id?: number,
) => readPart(stockSnapshotsPart(kind, id));

/** Read availability and options before the command commits. */
export const stockSnapshotOn = async <
  Row extends { readonly id: number; readonly status: string },
>(
  tx: TxScope,
  kind: StockTargetKind,
  row: Row,
) => {
  const query = from(tables[STOCK_TARGETS[kind].table])
    .where({ id: row.id })
    .select((stored) => snapshotFields(kind, stored.id));
  const [fields] = firstOf(
    resultRows(await tx.execute(query)),
    `Missing ${kind} ${row.id}`,
  );
  return snapshot(row, { ...fields, status: row.status });
};
