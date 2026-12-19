import * as v from "valibot";
import { queryAll, resultRows, type TxScope } from "#db/client.ts";
import {
  type Expr,
  equal,
  equalIf,
  literal,
  type Operand,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { liveHoldRows } from "#db/stock/hold-reads.ts";
import { map, sortedNumbers } from "#fp";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { firstOf } from "#shared/required-value.ts";
import { okResult } from "#shared/result.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

type StockTable<Kind extends StockTargetKind> =
  (typeof STOCK_TARGETS)[Kind]["table"];

type StockRowNode = Node<StockTable<StockTargetKind>>;

const OptionIds = v.array(integerAtLeast(1));

/** Extract ordered option IDs from picked `attribute_option_links` rows. */
export const optionIdsOf = map(
  (row: { readonly optionId: number }) => row.optionId,
);

/** Selected attribute option links for one stock record, sorted by option id. */
export const attributeOptionLinksQuery = (
  kind: StockTargetKind,
  recordId: Operand<number>,
) =>
  from(tables.attribute_option_links)
    .where((link) => [
      equal(link.entityType, kind),
      equal(link.entityId, recordId),
    ])
    .sortedBy("optionId");

const optionIdsJson = (kind: StockTargetKind, recordId: Expr<number>) =>
  valued<string>(
    sql`(SELECT json_group_array(chosen.option_id) FROM (${attributeOptionLinksQuery(
      kind,
      recordId,
    )
      .as("link")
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
export const readStockSnapshots = async <Kind extends StockTargetKind>(
  kind: Kind,
  id?: number,
) => {
  const table = tables[STOCK_TARGETS[kind].table];
  const rowOf = (row: Node<StockTable<Kind>>) => row as StockRowNode;
  const rows = await queryAll(
    typedSql<RowsStatement<SnapshotRow<Kind>>>(
      from(table)
        .where((row) => equalIf(rowOf(row).id, id))
        .orderBy((row) => [rowOf(row).id])
        .select((row) => ({
          ...row,
          ...snapshotFields(kind, rowOf(row).id),
        })),
    ),
  );
  return rows.map((stored) => {
    const { held, optionsJson, ...row } = stored;
    return snapshot(row, stored);
  });
};

const readSnapshotFieldsOn = async (
  tx: TxScope,
  kind: StockTargetKind,
  id: number,
) => {
  const query = from(tables[STOCK_TARGETS[kind].table])
    .where({ id })
    .select((stored) => snapshotFields(kind, stored.id));
  const [fields] = firstOf(
    resultRows(await tx.execute(query)),
    `Missing ${kind} ${id}`,
  );
  return fields;
};

const readHeldOn = async (
  tx: TxScope,
  kind: StockTargetKind,
  id: number,
): Promise<boolean | 0> => (await readSnapshotFieldsOn(tx, kind, id)).held;

/** Read availability and options before the command commits, skipping the
 *  option read when the save already sent the selected option ids. */
export const stockSnapshotOn = async <
  Row extends { readonly id: number; readonly status: string },
>(
  tx: TxScope,
  kind: StockTargetKind,
  row: Row,
  saved?: {
    readonly isCreate: boolean;
    readonly optionIds: readonly number[] | undefined;
  },
): Promise<Row & { attributeOptionIds: number[] }> => {
  if (
    saved !== undefined &&
    (saved.optionIds !== undefined || saved.isCreate)
  ) {
    const optionIds =
      saved.optionIds === undefined
        ? []
        : sortedNumbers([...new Set(saved.optionIds)]);
    return {
      ...row,
      attributeOptionIds: optionIds,
      status: effectiveStockStatus(
        row.status,
        Boolean(await readHeldOn(tx, kind, row.id)),
      ),
    };
  }
  const fields = await readSnapshotFieldsOn(tx, kind, row.id);
  return snapshot(row, { ...fields, status: row.status });
};

/** Wrap a saved stock row with its resolved attribute options in an `okResult`. */
export const savedSnapshotResultOn =
  (kind: StockTargetKind) =>
  async <Row extends { readonly id: number; readonly status: string }>(
    tx: TxScope,
    row: Row,
    id: number | null,
    input: { readonly attributeOptionIds?: readonly number[] | undefined },
  ) =>
    okResult(
      await stockSnapshotOn(tx, kind, row, {
        isCreate: id === null,
        optionIds: input.attributeOptionIds,
      }),
    );
