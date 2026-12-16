import * as v from "valibot";
import { ATTRIBUTE_OPTION_LINKS } from "#db/attributes.ts";
import { queryAll, type TxScope } from "#db/client.ts";
import {
  type Expr,
  equal,
  equalIf,
  type Operand,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { map, sortedNumbers } from "#fp";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { okResult } from "#shared/result.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";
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

/** The stock row and its option IDs are read by one statement. */
export const readStockSnapshots = async <Kind extends StockTargetKind>(
  kind: Kind,
  id?: number,
) => {
  const table = tables[STOCK_TARGETS[kind].table];
  const rowOf = (row: Node<StockTable<Kind>>) => row as StockRowNode;
  const rows = await queryAll(
    typedSql<
      RowsStatement<DecodedRowOf<StockTable<Kind>> & { optionsJson: string }>
    >(
      from(table)
        .where((row) => equalIf(rowOf(row).id, id))
        .orderBy((row) => [rowOf(row).id])
        .select((row) => ({
          ...row,
          optionsJson: optionIdsJson(kind, rowOf(row).id),
        })),
    ),
  );
  return rows.map(({ optionsJson, ...row }) => ({
    ...row,
    attributeOptionIds: v.parse(OptionIds, parseJsonOrNull(optionsJson)),
  }));
};

/** Attach attribute option IDs to a command row before its write commits.
 *  Skips the read when the row is new or its options were just saved. */
export const stockSnapshotOn = async <Row extends { readonly id: number }>(
  tx: TxScope,
  kind: StockTargetKind,
  row: Row,
  saved?: {
    readonly isCreate: boolean;
    readonly optionIds: readonly number[] | undefined;
  },
): Promise<Row & { attributeOptionIds: number[] }> => {
  if (saved?.optionIds !== undefined) {
    return {
      ...row,
      attributeOptionIds: sortedNumbers([...new Set(saved.optionIds)]),
    };
  }
  if (saved?.isCreate) return { ...row, attributeOptionIds: [] };
  return {
    ...row,
    attributeOptionIds: await ATTRIBUTE_OPTION_LINKS[kind].getIds(row.id, tx),
  };
};

/** Wrap a saved stock row with its resolved attribute options in an `okResult`. */
export const savedSnapshotResultOn =
  (kind: StockTargetKind) =>
  async <Row extends { readonly id: number }>(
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
