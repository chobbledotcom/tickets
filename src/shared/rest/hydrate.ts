// effects: pure
/** Hydrate a batch of rows from one batched lookup. */

/** One extras value for each row, keyed by row id. The lookup runs once for
 *  the whole batch, never once per row. A row the lookup does not name still
 *  gets its entry: the extras builder reads an absent value. */
export const hydrateById = async <Row extends { id: number }, Value, Extras>(
  rows: readonly Row[],
  load: (ids: number[]) => Promise<ReadonlyMap<number, Value>>,
  extrasOf: (row: Row, value: Value | undefined) => Extras,
): Promise<Map<number, Extras>> => {
  const values = await load(rows.map((row) => row.id));
  return new Map(
    rows.map((row) => [row.id, extrasOf(row, values.get(row.id))]),
  );
};
