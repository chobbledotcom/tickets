// effects: pure
import { range } from "#fp";
import { collectItemsAsync } from "#shared/fp-cells.ts";

/** One page of a paged read: its rows, and whether more pages follow. */
export interface PagedRows<Row> {
  hasNext: boolean;
  rows: Row[];
}

/**
 * Read every row from a paged reader, one page at a time, until a page says
 * nothing follows. `maxPages` is the walk's hard stop. A reader still
 * reporting more pages past it has a page cursor that stopped advancing.
 * This throws rather than reading forever.
 */
export const readAllPages = async <Row>(
  maxPages: number,
  readPage: (page: number) => Promise<PagedRows<Row>>,
): Promise<Row[]> => {
  const { items } = await collectItemsAsync<Row, void>(async (emit) => {
    for (const page of range(0, maxPages)) {
      const result = await readPage(page);
      for (const row of result.rows) emit(row);
      if (!result.hasNext) return;
    }
    throw new Error(
      `Paged read still reported more rows after ${maxPages} pages`,
    );
  });
  return items;
};
