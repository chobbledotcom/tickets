import * as v from "valibot";
import { ATTRIBUTE_OPTION_LINKS } from "#db/attributes.ts";
import { queryAll, type TxScope } from "#db/client.ts";
import { type Expr, equal, equalIf, valued } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { siteFeatures } from "#shared/site-features.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";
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

/** The stock row and its option IDs are read by one statement. */
export const readStockSnapshots = async <Kind extends StockTargetKind>(
  kind: Kind,
  id?: number,
) => {
  const table = tables[STOCK_TARGETS[kind].table];
  const rowOf = (row: Node<StockTable<Kind>>) => row as StockRowNode;
  const baseQuery = from(table)
    .where((row) => equalIf(rowOf(row).id, id))
    .orderBy((row) => [rowOf(row).id]);
  if (!siteFeatures().attributes) {
    const rows = await queryAll(
      typedSql<RowsStatement<DecodedRowOf<StockTable<Kind>>>>(
        baseQuery.everyColumn(),
      ),
    );
    return rows.map((row) => ({ ...row, attributeOptionIds: [] as number[] }));
  }
  const rows = await queryAll(
    typedSql<
      RowsStatement<DecodedRowOf<StockTable<Kind>> & { optionsJson: string }>
    >(
      baseQuery.select((row) => ({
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

/** Attach the option IDs to the answer of a command before its write commits. */
export const stockSnapshotOn = async <Row extends { readonly id: number }>(
  tx: TxScope,
  kind: StockTargetKind,
  row: Row,
) => ({
  ...row,
  attributeOptionIds: siteFeatures().attributes
    ? await ATTRIBUTE_OPTION_LINKS[kind].getIds(row.id, tx)
    : [],
});
