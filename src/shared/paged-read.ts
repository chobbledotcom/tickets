// effects: pure
import { collectPages } from "#fp";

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
export const readAllPages = <Row>(
  maxPages: number,
  readPage: (page: number) => Promise<PagedRows<Row>>,
): Promise<Row[]> =>
  collectPages<number, Row>(0, async (page) => {
    if (page >= maxPages) {
      throw new Error(
        `Paged read still reported more rows after ${maxPages} pages`,
      );
    }
    const result = await readPage(page);
    return {
      items: result.rows,
      next: result.hasNext ? page + 1 : null,
    };
  });
