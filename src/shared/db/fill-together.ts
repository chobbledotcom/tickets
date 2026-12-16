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
import { queryBatch } from "#db/client.ts";
import type { SqlStatement } from "#db/sql.ts";
import { requireValue } from "#shared/required-value.ts";

/** One cached read that can take its answer from a shared batch. */
export type FillableRead = {
  readonly statement: SqlStatement;
  /** Put this answer into the read's request cache. */
  readonly fill: (result: ResultSet) => Promise<void> | void;
};

/** Answer every read in one round trip, then fill each one's cache. */
export const fillTogether = async (
  reads: readonly FillableRead[],
): Promise<void> => {
  if (reads.length === 0) return;
  const results = await queryBatch(reads.map(({ statement }) => statement));
  await Promise.all(
    reads.map((read, index) => {
      // single-assignment-ignore: populates request cache via fillable read callback
      return read.fill(
        requireValue(results[index], `Batched read ${index} went unanswered`),
      );
    }),
  );
};
