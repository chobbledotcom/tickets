/** One round trip per set of independent reads. Each read owns its cache. */

import type { ResultSet } from "@libsql/client";
import { queryAll, queryBatch, resultRows } from "#db/client.ts";
import type { Read, RowsStatement, SqlStatement } from "#db/sql.ts";
import { identity, mapParallel } from "#fp";
import { stateCell } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";

/** One cached read that can take its answer from a shared batch. */
export type FillableRead = {
  readonly statement: SqlStatement;
  readonly run: () => Promise<void>;
  /** Put this answer into the read's request cache. */
  readonly prime: (result: ResultSet) => void;
};

/** Keep the row type of a read when it joins a batch. */
export const fillRows = <Row>(
  statement: Read<Row>,
  prime: (rows: Row[]) => void,
): FillableRead => ({
  prime: (result) => prime(resultRows<Row>(result)),
  run: async () => prime(await queryAll<Row>(statement)),
  statement,
});

/** Apply the projection after the whole batch has its answers. */
export const projectPageRows = <Row, Value>(
  statement: RowsStatement<Row> | null,
  project: (rows: Row[]) => Value,
) => {
  const rows = stateCell<Row[] | null>(statement ? null : []);
  return {
    reads: statement ? [fillRows<Row>(statement, rows.write)] : [],
    rows: () => project(requireValue(rows.get(), "Page read went unanswered")),
  };
};

/** Omit the statement for a hidden section. */
export const pageRows = <Row>(statement: RowsStatement<Row> | null) =>
  projectPageRows(statement, identity<Row[]>);

/** Each part owns its statements and the value it supplies to the page.
 * Independent work such as a cached category lookup can run beside the batch. */
export type PagePart<Value> = {
  reads: readonly FillableRead[];
  alongside?: Promise<unknown> | undefined;
  rows: () => Value | Promise<Value>;
};

type PageValues<Parts extends Record<string, PagePart<unknown>>> = {
  [Name in keyof Parts]: Awaited<ReturnType<Parts[Name]["rows"]>>;
};

const pageValue = async ([name, part]: [string, PagePart<unknown>]) =>
  [name, await part.rows()] as const;

/** One stage per set of known inputs. Finish the batch before any part
 * consumes its rows. Each result keeps its input name and type. */
export const readPage = async <Parts extends Record<string, PagePart<unknown>>>(
  parts: Parts,
  prime: readonly FillableRead[] = [],
): Promise<PageValues<Parts>> => {
  const entries = Object.entries(parts);
  const reads = entries.flatMap(([, part]) => part.reads);
  await Promise.all([
    fillTogether(prime.length ? [...prime, ...reads] : reads),
    ...entries.map(([, part]) => part.alongside),
  ]);
  const values = await mapParallel(pageValue)(entries);
  return Object.fromEntries(values) as PageValues<Parts>;
};

/** Answer every read in one round trip, then prime each one's cache. */
const fillTogether = async (reads: readonly FillableRead[]): Promise<void> => {
  const [first] = reads;
  if (!first) return;
  if (reads.length === 1) return first.run();
  const results = await queryBatch(reads.map(({ statement }) => statement));
  for (const [index, read] of reads.entries()) {
    read.prime(
      requireValue(results[index], `Batched read ${index} went unanswered`),
    );
  }
};
