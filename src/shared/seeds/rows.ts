// effects: pure
/** Read the rows that a list of indexes names. */

/** The rows at these indexes, in the order the indexes name them. An index
 *  that names no row is left out. */
export const rowsAt = <Row>(
  indexes: readonly number[],
  rows: readonly Row[],
): Row[] =>
  indexes.flatMap((index) => {
    const row = rows[index];
    return row === undefined ? [] : [row];
  });
