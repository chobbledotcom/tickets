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
import {
  executeBatch,
  queryAllPrimary,
  resultRows,
  type TxScope,
  withTransaction,
} from "#db/client.ts";
import { existenceProbe } from "#db/existence.ts";
import {
  ExternalIdTaken,
  linkNewRecord,
} from "#db/external-sources/new-record-link.ts";
import {
  clearExternalLinksStatement,
  externalLinkTargets,
} from "#db/external-sources/target.ts";
import type { FillableRead } from "#db/fill-together.ts";
import { defineItemLinkTable, itemLinksOfOwner } from "#db/item-link-table.ts";
import { missingItemLinkTargets } from "#db/item-link-targets.ts";
import { readRows } from "#db/read.ts";
import { records } from "#db/record-table.ts";
import { among, desc, type Expr, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";
import { groupToMap } from "#fp";
import {
  type ItemLinkTarget,
  type ItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import { errorResult, type Result } from "#shared/result.ts";
import type { ReviewInput } from "#shared/reviews/rule.ts";
import type { Review } from "#shared/reviews/types.ts";

export type ReviewWriteError =
  | "externalIdTaken"
  | "externalSourceMissing"
  | "itemsMissing"
  | "urlTaken";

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

/** The item links of many reviews, keyed by review id. A review with no links
 *  is absent from the map. */
type ReviewLinkRow = {
  itemId: number;
  itemType: ItemLinkType;
  reviewId: number;
};

const getItemTargetsForReviewsWith =
  (read: typeof readRows) =>
  async (
    reviewIds: readonly number[],
  ): Promise<ReadonlyMap<number, readonly ItemLinkTarget[]>> => {
    if (reviewIds.length === 0) return new Map();
    const rows: ReviewLinkRow[] = await read(
      itemLinksOfOwner(tables.review_uses, tables.reviews, reviewIds).select(
        (use) => ({
          itemId: use.itemId,
          itemType: use.itemType as Expr<ItemLinkType>,
          reviewId: use.reviewId,
        }),
      ),
    );
    return groupToMap(
      (row: ReviewLinkRow) => row.reviewId,
      (row: ReviewLinkRow) => itemLinkTargets.of(row.itemType)(row.itemId),
    )(rows);
  };

export const getItemTargetsForReviews = getItemTargetsForReviewsWith(readRows);

/** Read a successful write's links without relying on replica freshness. */
export const getItemTargetsForReviewsOnPrimary =
  getItemTargetsForReviewsWith(queryAllPrimary);

/** The item links of one review. */
export const getItemTargetsForReview = async (
  reviewId: number,
): Promise<readonly ItemLinkTarget[]> =>
  (await getItemTargetsForReviews([reviewId])).get(reviewId) ?? [];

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

/** The review link table's insert, clear, and replace steps. */
export const reviewLinks = defineItemLinkTable(
  tables.review_uses,
  tables.reviews,
);

/** Set one review's links to exactly the given records. Pass an open
 *  transaction so the row write and its links commit together. */
export const setItemsForReview = reviewLinks.replace;

/** The indexed writes of a review. A review without a URL has no URL index. */
const indexedReviewWrites = indexedWrites({
  columns: ({ externalLink: _externalLink, items: _items, ...values }) =>
    values,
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

/** Run one indexed write and replace links only when supplied. */
const withReviewLinks = async <Refusal extends string>(
  items: ReviewInput["items"],
  write: (tx: TxScope) => Promise<Result<Review, Refusal>>,
): Promise<Result<Review, Refusal | "itemsMissing">> =>
  withTransaction(async (tx) => {
    if (
      items !== null &&
      (await missingItemLinkTargets(tx, items)).length > 0
    ) {
      return errorResult("itemsMissing");
    }
    const saved = await write(tx);
    if (!saved.ok) return saved;
    if (items !== null) await reviewLinks.replace(saved.value.id, items, tx);
    return saved;
  });

const createReview = async (
  input: ReviewInput,
): Promise<Result<Review, ReviewWriteError>> => {
  const { externalLink } = input;
  try {
    return await withReviewLinks(
      input.items,
      async (tx): Promise<Result<Review, ReviewWriteError>> => {
        if (externalLink !== undefined) {
          const source = from(tables.external_sources)
            .where({ id: externalLink.sourceId })
            .probe();
          if (resultRows(await tx.execute(source)).length === 0) {
            return errorResult("externalSourceMissing");
          }
        }
        const saved = await indexedReviewWrites.create(input, undefined, tx);
        if (saved.ok && externalLink !== undefined) {
          await linkNewRecord(
            tx,
            externalLink.sourceId,
            externalLink.externalId,
            externalLinkTargets.of("review")(saved.value.id),
          );
        }
        return saved;
      },
    );
  } catch (error) {
    if (error instanceof ExternalIdTaken) return errorResult("externalIdTaken");
    throw error;
  }
};

export const reviewWrites = {
  create: createReview,
  update: (
    id: number,
    input: ReviewInput,
  ): Promise<Result<Review, ReviewWriteError | "notFound">> =>
    withReviewLinks(input.items, (tx) =>
      indexedReviewWrites.update(id, input, tx),
    ),
};

/** Remove the review with its attached records and external IDs. */
export const deleteReview = (id: number): Promise<void> =>
  executeBatch([
    reviewLinks.clearStatement(id),
    clearExternalLinksStatement(externalLinkTargets.of("review")(id)),
    deleteFrom(tables.reviews).where({ id }),
  ]);
