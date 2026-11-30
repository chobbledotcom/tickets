/** The reviews table: public customer reviews, sorted newest first.
 *
 *  The URL is unique through a blind index. The write computes the index from
 *  the URL, never accepts it from the caller, and refuses a URL another review
 *  already holds. The table's unique index is the final guard for two writes
 *  that arrive together.
 */

import { hmacHash } from "#crypto/hashing.ts";
import type { BlindIndex } from "#crypto/sealed.ts";
import {
  executeBatch,
  resultRows,
  type TxScope,
  withTransaction,
} from "#db/client.ts";
import { existenceProbe } from "#db/existence.ts";
import type { FillableRead } from "#db/fill-together.ts";
import { defineItemLinkTable, itemLinksOfOwner } from "#db/item-link-table.ts";
import { missingItemLinkTargets } from "#db/item-link-targets.ts";
import { readRows } from "#db/read.ts";
import { newRecordOf, records } from "#db/record-table.ts";
import {
  among,
  desc,
  type Expr,
  equal,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";
import {
  type ItemLinkTarget,
  type ItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { ReviewInput } from "#shared/reviews/rule.ts";
import type { Review } from "#shared/reviews/types.ts";

export type ReviewWriteError = "itemsMissing" | "urlTaken";

const newestFirstOrder = (review: {
  date: Expr<string>;
  id: Expr<number>;
}): SqlStatement[] => [desc(review.date), desc(review.id)];

const newestFirst = from(tables.reviews).orderBy(newestFirstOrder);

/** Every review, newest first. The public page and the admin list share it. */
export const getAllReviews = (): Promise<Review[]> =>
  readRows(newestFirst.everyColumn());

/** One review by id, or null when it is gone. */
export const getReviewById = (id: number) => records.reviews.find(id);

/** The item links of one review. */
export const getItemTargetsForReview = async (
  reviewId: number,
): Promise<ItemLinkTarget[]> => {
  const rows = await readRows(
    itemLinksOfOwner(tables.review_uses, tables.reviews, reviewId).select(
      (use) => ({
        itemId: use.itemId,
        itemType: use.itemType as Expr<ItemLinkType>,
      }),
    ),
  );
  return rows.map((use) => itemLinkTargets.of(use.itemType)(use.itemId));
};

/** The reviews linked to one record, newest first. The public page shows them.
 *  A record with no links gives an empty list. */
export const getReviewsForItem = async (
  itemType: ItemLinkType,
  itemId: number,
): Promise<Review[]> => {
  const links = await readRows(
    from(tables.review_uses)
      .where((use) => [
        equal(use.itemType, itemType),
        equal(use.itemId, itemId),
      ])
      .select((use) => ({ reviewId: use.reviewId })),
  );
  if (links.length === 0) return [];
  return readRows(
    from(tables.reviews)
      .where((review) =>
        among(
          review.id,
          links.map((link) => link.reviewId),
        ),
      )
      .orderBy(newestFirstOrder)
      .everyColumn(),
  );
};

/** The existence probe the public nav and sitemap run without decrypting a
 *  row or reading the table. Cleared on every reviews write. */
const reviewExistence = existenceProbe(
  "reviews",
  sql`SELECT id FROM reviews LIMIT 1`,
);

/** The existence probe as a read the public nav can batch. */
export const reviewsExistenceRead: FillableRead = reviewExistence.read;

/** Does at least one review exist? Drives the public nav and sitemap link. */
export const hasReviews = reviewExistence.exists;

/** The URL index the unique constraint and this module both use. */
const urlIndexFor = (url: string | null): Promise<BlindIndex | null> =>
  url === null ? Promise.resolve(null) : hmacHash(url);

/** The table holds no review with this URL, except the row being updated. */
const urlIsFree = (urlIndex: string | null, excludeId?: number) =>
  valued<boolean>(
    urlIndex === null
      ? sql`1`
      : sql`NOT EXISTS (
      SELECT 1 FROM reviews AS existing
      WHERE existing.url_index = ${urlIndex}
      ${excludeId === undefined ? sql`` : sql`AND existing.id <> ${excludeId}`}
    )`,
  );

/** The review link table's insert, clear, and replace steps. */
export const reviewLinks = defineItemLinkTable(
  tables.review_uses,
  tables.reviews,
);

/** Set one review's links to exactly the given records. Pass an open
 *  transaction so the row write and its links commit together. */
export const setItemsForReview = reviewLinks.replace;

/** Store one row and its links in one transaction. A link that names no stored
 *  record refuses the whole write, so the review keeps its row and its links.
 */
const writeReview = async (
  url: string | null,
  items: readonly ItemLinkTarget[],
  write: (urlIndex: BlindIndex | null, tx: TxScope) => Promise<Review | null>,
): Promise<Result<Review, ReviewWriteError>> => {
  const urlIndex = await urlIndexFor(url);
  const outcome = await withTransaction(async (tx) => {
    if ((await missingItemLinkTargets(tx, items)).length > 0) {
      return "itemsMissing" as const;
    }
    const row = await write(urlIndex, tx);
    if (row === null) return null;
    await reviewLinks.replace(row.id, items, tx);
    return row;
  });
  if (outcome === "itemsMissing") return errorResult(outcome);
  return outcome === null ? errorResult("urlTaken") : okResult(outcome);
};

type ReviewWrite = (
  input: ReviewInput,
) => Promise<Result<Review, ReviewWriteError>>;

type ReviewUpdate = (
  id: number,
  input: ReviewInput,
) => Promise<Result<Review, ReviewWriteError>>;

/** Run one row statement in the write's transaction. */
const writeRow = async (
  statement: Promise<SqlStatement>,
  tx: TxScope,
): Promise<Review | null> => {
  const [row] = resultRows<Review>(await tx.execute(await statement));
  return row ?? null;
};

/** Store one review row and its links from one statement builder. */
const writeReviewRow = (
  input: ReviewInput,
  statement: (urlIndex: BlindIndex | null) => Promise<SqlStatement>,
): Promise<Result<Review, ReviewWriteError>> =>
  writeReview(input.url, input.items, (urlIndex, tx) =>
    writeRow(statement(urlIndex), tx),
  );

/** Add one review. An existing URL answers `urlTaken`. A link to a record that
 *  is gone answers `itemsMissing`. */
export const createReview: ReviewWrite = (input) =>
  writeReviewRow(input, (urlIndex) =>
    records.reviews.insertStatement(
      { ...newRecordOf(tables.reviews)(input), urlIndex },
      { when: urlIsFree(urlIndex) },
    ),
  );

/** Change one review. A URL another review holds answers `urlTaken`. A link to
 *  a record that is gone answers `itemsMissing`. */
export const updateReview: ReviewUpdate = (id, input) =>
  writeReviewRow(input, (urlIndex) =>
    records.reviews.updateStatement(
      id,
      { ...newRecordOf(tables.reviews)(input), urlIndex },
      () => urlIsFree(urlIndex, id),
    ),
  );

/** Remove one review and its item links. */
export const deleteReview = (id: number): Promise<void> =>
  executeBatch([
    reviewLinks.clearStatement(id),
    deleteFrom(tables.reviews).where({ id }),
  ]);
