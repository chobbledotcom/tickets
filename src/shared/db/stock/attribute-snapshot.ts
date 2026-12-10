import * as v from "valibot";
import { ATTRIBUTE_OPTION_LINKS } from "#db/attributes.ts";
import { queryAll, type TxScope } from "#db/client.ts";
import { everyColumnPicked } from "#db/picked-columns.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { sql, sqlName } from "#db/sql.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";

type StockTable<Kind extends StockTargetKind> =
  (typeof STOCK_TARGETS)[Kind]["table"];

const OptionIds = v.array(v.number());

/** The stock row and its option IDs are read by one statement. */
export const readStockSnapshots = async <Kind extends StockTargetKind>(
  kind: Kind,
  id?: number,
) => {
  const table = tables[STOCK_TARGETS[kind].table];
  const columns = everyColumnPicked(table, "stockRecord");
  const condition = id === undefined ? sql`1 = 1` : sql`stockRecord.id = ${id}`;
  const rows = await queryAll<
    DecodedRowOf<StockTable<Kind>> & { optionsJson: string }
  >(
    columns.decoded(sql`SELECT ${columns.list}, (
        SELECT json_group_array(chosen.option_id)
          FROM (
            SELECT link.option_id FROM attribute_option_links AS link
             WHERE link.entity_type = ${kind} AND link.entity_id = stockRecord.id
             ORDER BY link.option_id
          ) AS chosen
      ) AS optionsJson
      FROM ${sqlName(table.name)} AS stockRecord
      WHERE ${condition}
      ORDER BY stockRecord.id`),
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
  attributeOptionIds: await ATTRIBUTE_OPTION_LINKS[kind].getIds(row.id, tx),
});
