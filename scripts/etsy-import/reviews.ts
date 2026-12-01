/** The Apify boundary of the Etsy review scraper.
 *
 *  The actor returns one row per review for a shop. Its `_type` rows are run
 *  information, not reviews, so they are dropped here.
 */

import * as v from "valibot";
import { actorIdOf } from "#scripts/etsy-import/actor-id.ts";
import { apifyPost, datasetSchema } from "#scripts/etsy-import/apify.ts";

/** The Apify actor that reads shop reviews. */
export const REVIEW_ACTOR = "themineworks~etsy-reviews-scraper";

export type ScrapeReviewOptions = {
  readonly fetch: typeof fetch;
  readonly maxReviews: number;
  readonly shop: string;
  readonly token: string;
};

export type EtsyReview = {
  readonly listingId: string | null;
  readonly listingTitle: string | null;
  readonly rating: number | null;
  readonly reviewerName: string | null;
  readonly reviewedAt: string | null;
  readonly reviewId: string;
  readonly text: string | null;
};

const ReviewRowSchema = v.looseObject({
  _type: v.optional(v.string()),
  listing_id: v.optional(v.nullable(v.union([v.string(), v.number()]))),
  listing_title: v.optional(v.nullable(v.string())),
  rating: v.optional(v.nullable(v.number())),
  review_id: v.union([v.string(), v.number()]),
  reviewed_at: v.optional(v.nullable(v.string())),
  reviewer_name: v.optional(v.nullable(v.string())),
  text: v.optional(v.nullable(v.string())),
});

const textOf = (value: string | null | undefined): string | null =>
  value === undefined || value === null || value.trim() === ""
    ? null
    : value.trim();

const reviewOf = (row: v.InferOutput<typeof ReviewRowSchema>): EtsyReview => ({
  listingId:
    row.listing_id === undefined || row.listing_id === null
      ? null
      : actorIdOf(row.listing_id),
  listingTitle: textOf(row.listing_title),
  rating:
    row.rating !== undefined &&
    row.rating !== null &&
    Number.isFinite(row.rating)
      ? row.rating
      : null,
  reviewedAt: textOf(row.reviewed_at),
  reviewerName: textOf(row.reviewer_name),
  reviewId: actorIdOf(row.review_id),
  text: textOf(row.text),
});

/** Read one shop's reviews, newest first. */
export const scrapeEtsyReviews = async (
  options: ScrapeReviewOptions,
): Promise<EtsyReview[]> => {
  const raw = await apifyPost(
    options.fetch,
    `/acts/${REVIEW_ACTOR}/run-sync-get-dataset-items?format=json`,
    options.token,
    {
      maxReviews: options.maxReviews,
      shops: [options.shop],
      sort: "most_recent",
    },
  );
  const rawRows = v.safeParse(
    v.array(v.looseObject({ _type: v.optional(v.string()) })),
    raw,
  );
  if (!rawRows.success) {
    throw new Error("The review actor did not return a list of reviews.");
  }
  const parsed = v.safeParse(
    datasetSchema(ReviewRowSchema),
    rawRows.output.filter((row) => row._type !== "info"),
  );
  if (!parsed.success) {
    throw new Error(
      `The review actor returned an invalid review: ${v.summarize(parsed.issues)}`,
    );
  }
  return parsed.output.map(reviewOf);
};
