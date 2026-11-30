/** The reviews table: public customer reviews, sorted newest first.
 *
 *  The URL is unique through a blind index. The write computes the index from
 *  the URL, never accepts it from the caller, and refuses a URL another review
 *  already holds. The table's unique index is the final guard for two writes
 *  that arrive together.
 */

import { hmacHash } from "#crypto/hashing.ts";
import {
  indexedWrites,
  unclaimedIndexCondition,
} from "#db/blind-index-writes.ts";
import { existenceProbe } from "#db/existence.ts";
import type { FillableRead } from "#db/fill-together.ts";
import { readRows } from "#db/read.ts";
import { records } from "#db/record-table.ts";
import { desc } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import type { Result } from "#shared/result.ts";
import type { ReviewInput } from "#shared/reviews/rule.ts";
import type { Review } from "#shared/reviews/types.ts";

export type ReviewWriteError = "urlTaken";

const newestFirst = from(tables.reviews).orderBy((review) => [
  desc(review.date),
  desc(review.id),
]);

/** Every review, newest first. The public page and the admin list share it. */
export const getAllReviews = (): Promise<Review[]> =>
  readRows(newestFirst.everyColumn());

/** One review by id, or null when it is gone. */
export const getReviewById = (id: number) => records.reviews.find(id);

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

/** The writes of a review. A review without a URL has no URL index. */
const reviewWrites = indexedWrites({
  columns: (input: ReviewInput) => input,
  index: {
    field: "urlIndex",
    of: (input: ReviewInput) =>
      input.url === null ? Promise.resolve(null) : hmacHash(input.url),
    taken: "urlTaken",
    unclaimed: (urlIndex, id) =>
      unclaimedIndexCondition("url_index", urlIndex, [
        { ...(id === undefined ? {} : { excludeId: id }), table: "reviews" },
      ]),
  },
  table: tables.reviews,
});

/** Add one review. An existing URL answers `urlTaken`. */
export const createReview = (
  input: ReviewInput,
): Promise<Result<Review, ReviewWriteError>> => reviewWrites.create(input);

/** Change one review. A URL another review holds answers `urlTaken`, and a
 *  review that is gone answers `notFound`. */
export const updateReview = (
  id: number,
  input: ReviewInput,
): Promise<Result<Review, ReviewWriteError | "notFound">> =>
  reviewWrites.update(id, input);

/** Remove one review. */
export const deleteReview = (id: number): Promise<void> =>
  records.reviews.delete(id);
