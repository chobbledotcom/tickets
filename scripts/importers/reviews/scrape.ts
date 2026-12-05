import { type ApifyRunOptions, apifyRun } from "#scripts/importers/apify.ts";
import {
  type ActorRow,
  asRow,
  type DatasetReview,
  firstValue,
  literalProse,
  readDate,
  readId,
  readRating,
  readText,
} from "#scripts/importers/reviews/dataset.ts";
import type {
  Provider,
  ReviewOptions,
} from "#scripts/importers/reviews/flags.ts";
import {
  facebookPermalink,
  googlePermalink,
} from "#scripts/importers/reviews/urls.ts";

const actors = {
  facebook: "dX3d80hsNMilEwjXG",
  google: "nwua9Gu5YrADL7ZDj",
} as const;

type SharedProvider = keyof typeof actors;

const sharedProvider = (provider: Provider): SharedProvider => {
  if (provider === "etsy") {
    throw new Error("The Etsy reviews use their own scraper.");
  }
  return provider;
};

type RawReview = {
  readonly externalId: string | null;
  readonly date: unknown;
  readonly name: string | null;
  readonly rating: number | null;
  readonly text: string | null;
  readonly url: string | null;
};

const googleFields = (row: ActorRow): RawReview => ({
  date: row.publishedAtDate,
  externalId: readId(row.reviewId),
  name: firstValue(readText, row.name, row.authorName),
  rating: firstValue(readRating, row.stars, row.rating),
  text: firstValue(readText, row.text, row.reviewText),
  url: googlePermalink(readText(row.reviewUrl)),
});

const facebookFields = (row: ActorRow): RawReview => {
  const permalinks = [row.url, row.permalink, row.permalinkUrl].map((value) =>
    facebookPermalink(readText(value)),
  );
  const permalink =
    permalinks.find((link) => link !== null && link.url !== null) ??
    permalinks.find((link) => link !== null);
  return {
    date: row.date,
    externalId:
      permalink?.id ??
      readId(row.recommendationId) ??
      readId(row.reviewId) ??
      readId(row.postId) ??
      readId(row.pfbid),
    name: readText(asRow(row.user).name),
    rating: firstValue(readRating, row.rating, row.stars),
    text: readText(row.text),
    url: permalink?.url ?? null,
  };
};

const toReview = (raw: RawReview, index: number): DatasetReview => {
  const row = index + 1;
  const { externalId, name, rating, text, url } = raw;
  if (text === null) return { externalId, reason: "No review text.", row };
  if (externalId === null)
    return { externalId, reason: "No reliable review ID.", row };
  const date = readDate(raw.date);
  if (date === null || name === null) {
    return {
      externalId,
      reason: "No valid review date or reviewer name.",
      row,
    };
  }
  return {
    externalId,
    fields: { date, name, rating, text: literalProse(text), url },
    items: [],
    row,
  };
};

const googleRows = (item: unknown): unknown[] => {
  const row = asRow(item);
  if (Array.isArray(row.reviews)) return row.reviews;
  // The actor can also return one review per item.
  return "reviewId" in row || "text" in row || "reviewText" in row
    ? [item]
    : [];
};

const assertNoActorError = (items: readonly unknown[]): void => {
  const error = items
    .map((item) => readText(asRow(item).error))
    .find((text) => text !== null);
  if (error !== undefined)
    throw new Error(`The review actor reported: ${error.slice(0, 300)}`);
};

/** Run a Google or Facebook actor, then read no more than the requested
 *  review count. */
export const scrapeReviews = async (
  options: ReviewOptions,
  deps: ApifyRunOptions,
): Promise<DatasetReview[]> => {
  const { collectionUrl, maxReviews, provider } = options;
  const actor = sharedProvider(provider);
  const items = await apifyRun(
    {
      ...deps,
      limits: { chargeUsd: 5, datasetRows: maxReviews, timeoutSeconds: 900 },
    },
    actors[actor],
    {
      maxReviews,
      startUrls: [{ url: collectionUrl }],
      ...(actor === "google" && {
        language: "en",
        reviewsSort: "newest",
        scrapeReviewsPersonalData: true,
      }),
    },
  );
  assertNoActorError(items);
  const rows = actor === "google" ? items.flatMap(googleRows) : items;
  const readFields = actor === "google" ? googleFields : facebookFields;
  return rows
    .slice(0, maxReviews)
    .map((item, index) => toReview(readFields(asRow(item)), index));
};
