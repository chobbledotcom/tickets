/**
 * Several small cached reads, answered in one round trip.
 *
 * A page that needs three small tables — news, site pages, and page items —
 * otherwise waits for three answers in sequence. Each read still owns its
 * request cache, so other callers in the request read from it as before. This
 * only changes where that cache's first answer comes from.
 *
 * Ask once, early, for the set a page is about to need: filling a cache that is
 * already full just throws the batch's work away.
 */

import type { ResultSet } from "@libsql/client";
import { queryBatch, resultRows } from "#db/client.ts";
import type { Read, SqlStatement } from "#db/sql.ts";
import { requireValue } from "#shared/required-value.ts";

/** One cached read that can take its answer from a shared batch. */
export type FillableRead = {
  readonly statement: SqlStatement;
  /** Put this answer into the read's request cache. */
  readonly prime: (result: ResultSet) => Promise<void> | void;
};

/** Keep the row type of a read when it joins a batch. */
export const fillRows = <Row>(
  statement: Read<Row>,
  prime: (rows: Row[]) => void,
): FillableRead => ({
  prime: (result) => prime(resultRows<Row>(result)),
  statement,
});

/** Answer every read in one round trip, then prime each one's cache. */
export const fillTogether = async (
  reads: readonly FillableRead[],
): Promise<void> => {
  if (reads.length === 0) return;
  const results = await queryBatch(reads.map(({ statement }) => statement));
  await Promise.all(
    reads.map((read, index) =>
      read.prime(
        requireValue(results[index], `Batched read ${index} went unanswered`),
      ),
    ),
  );
};
