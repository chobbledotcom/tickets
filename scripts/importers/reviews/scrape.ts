import { type ApifyRunOptions, apifyRun } from "#scripts/importers/apify.ts";
import type {
  Provider,
  ReviewOptions,
} from "#scripts/importers/reviews/flags.ts";
import {
  facebookPermalink,
  googlePermalink,
} from "#scripts/importers/reviews/urls.ts";
import { parseDateString } from "#shared/validation/date-string.ts";
import { isRating } from "#shared/validation/rating.ts";

const actors = {
  facebook: "dX3d80hsNMilEwjXG",
  google: "nwua9Gu5YrADL7ZDj",
} as const;

export const reviewSourceNames: Readonly<Record<Provider, string>> = {
  facebook: "Facebook reviews",
  google: "Google reviews",
};

export type ReviewFields = {
  readonly date: string;
  readonly name: string;
  readonly rating: number | null;
  readonly text: string;
  readonly url: string | null;
};

export type ScrapedReview = {
  readonly externalId: string;
  readonly fields: ReviewFields;
  readonly row: number;
};

type SkippedReview = {
  readonly externalId: string | null;
  readonly reason: string;
  readonly row: number;
};

export type DatasetReview = ScrapedReview | SkippedReview;

type ActorRow = Readonly<Record<string, unknown>>;

const asRow = (value: unknown): ActorRow =>
  typeof value === "object" && value !== null ? (value as ActorRow) : {};

const readText = (value: unknown): string | null =>
  typeof value === "string" ? value.trim() || null : null;

const readId = (value: unknown): string | null => {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  const id = readText(value);
  return id !== null && /^[A-Za-z0-9_@.:|=+/-]+$/.test(id) ? id : null;
};

const readRating = (value: unknown): number | null =>
  typeof value === "number" && isRating(value) ? value : null;

const readDate = (value: unknown): string | null => {
  const text = readText(value);
  if (text === null) return null;
  if (
    text.length !== 10 &&
    (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ||
      !Number.isFinite(Date.parse(text)))
  ) {
    return null;
  }
  return parseDateString(text.slice(0, 10));
};

type RawReview = {
  readonly externalId: string | null;
  readonly date: unknown;
  readonly name: string | null;
  readonly rating: number | null;
  readonly text: string | null;
  readonly url: string | null;
};

const firstValue = <T>(
  parse: (value: unknown) => T | null,
  first: unknown,
  second: unknown,
): T | null => parse(first) ?? parse(second);

const googleFields = (row: ActorRow): RawReview => ({
  date: row.publishedAtDate,
  externalId: readId(row.reviewId),
  name: firstValue(readText, row.name, row.authorName),
  rating: firstValue(readRating, row.stars, row.rating),
  text: firstValue(readText, row.text, row.reviewText),
  url: googlePermalink(readText(row.reviewUrl)),
});

// Reviews render as Markdown. Escape ASCII punctuation so provider text
// cannot introduce formatting, linked images, or automatically linked URLs.
const literalProse = (text: string): string =>
  text.replace(
    /^[ \t]+|[ \t]+$|[\u0021-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u007e]/gm,
    (part) =>
      part.startsWith(" ") || part.startsWith("\t") ? "" : `\\${part}`,
  );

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

/** Run the provider's actor, then read no more than the requested review count. */
export const scrapeReviews = async (
  options: ReviewOptions,
  deps: ApifyRunOptions,
): Promise<DatasetReview[]> => {
  const { collectionUrl, maxReviews, provider } = options;
  const items = await apifyRun(
    {
      ...deps,
      limits: { chargeUsd: 5, datasetRows: maxReviews, timeoutSeconds: 900 },
    },
    actors[provider],
    {
      maxReviews,
      startUrls: [{ url: collectionUrl }],
      ...(provider === "google" && {
        language: "en",
        reviewsSort: "newest",
        scrapeReviewsPersonalData: true,
      }),
    },
  );
  assertNoActorError(items);
  const rows = provider === "google" ? items.flatMap(googleRows) : items;
  const readFields = provider === "google" ? googleFields : facebookFields;
  return rows
    .slice(0, maxReviews)
    .map((item, index) => toReview(readFields(asRow(item)), index));
};
