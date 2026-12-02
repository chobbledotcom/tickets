/** The Etsy review scrape, the links a review gets, and the review import.
 *
 *  The actor returns one row per review for a shop. Its `_type` rows are run
 *  information, not reviews, so they are dropped here. A review links to the
 *  reviewed listing, the groups that contain it, and any page or news post
 *  whose name appears in the review text.
 */

import * as v from "valibot";
import { apifyRunSync } from "#scripts/importers/etsy/apify.ts";
import type { ReviewOptions } from "#scripts/importers/etsy/flags.ts";
import { printReport } from "#scripts/importers/etsy/report.ts";
import {
  type CommandDeps,
  createRecordId,
  etsyListingLinks,
  listingGroups,
} from "#scripts/importers/etsy/site.ts";
import {
  type AdminApiTransport,
  adminApiList,
} from "#shared/admin-api-client.ts";
import { wireItemTargets } from "#shared/admin-api-item-links.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  type ItemLinkOption,
  type ItemLinkTarget,
  isSiteContentItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";
import { OptionalNullableStringSchema } from "#shared/validation/string.ts";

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
  listing_title: OptionalNullableStringSchema,
  rating: v.optional(v.nullable(v.number())),
  review_id: v.union([v.string(), v.number()]),
  reviewed_at: OptionalNullableStringSchema,
  reviewer_name: OptionalNullableStringSchema,
  text: OptionalNullableStringSchema,
});

const textOf = (value: string | null | undefined): string | null =>
  value === undefined || value === null || value.trim() === ""
    ? null
    : value.trim();

const reviewOf = (row: v.InferOutput<typeof ReviewRowSchema>): EtsyReview => ({
  listingId:
    row.listing_id === undefined || row.listing_id === null
      ? null
      : String(row.listing_id),
  listingTitle: textOf(row.listing_title),
  rating:
    row.rating !== undefined &&
    row.rating !== null &&
    Number.isFinite(row.rating)
      ? row.rating
      : null,
  reviewedAt: textOf(row.reviewed_at),
  reviewerName: textOf(row.reviewer_name),
  reviewId: String(row.review_id),
  text: textOf(row.text),
});

const REFUSAL = "The review actor did not return a list of reviews.";

/** Read one shop's reviews, newest first. */
export const scrapeEtsyReviews = async (
  options: ScrapeReviewOptions,
): Promise<EtsyReview[]> => {
  const raw = await apifyRunSync(
    options,
    REVIEW_ACTOR,
    {
      maxReviews: options.maxReviews,
      shops: [options.shop],
      sort: "most_recent",
    },
    REFUSAL,
  );
  const parsed = parseOrThrow(
    v.array(ReviewRowSchema),
    raw,
    (issues) =>
      new Error(
        `The review actor returned an invalid review: ${v.summarize(issues)}`,
      ),
  );
  return parsed.filter((row) => row._type !== "info").map(reviewOf);
};

export type ReviewLinkFacts = {
  readonly groupIds: readonly number[];
  readonly listingId: number | null;
  readonly options: readonly ItemLinkOption[];
  readonly text: string;
};

const words = (text: string): string =>
  text.toLowerCase().replace(/\s+/g, " ").trim();

/** The page and news options whose names the text names. A name shorter than
 *  four letters is too common to use as a match. */
const namedContent = (
  options: readonly ItemLinkOption[],
  text: string,
): ItemLinkTarget[] => {
  const haystack = words(text);
  return options
    .filter(
      (option) =>
        isSiteContentItemLinkType(option.type) &&
        option.label.trim().length >= 4 &&
        haystack.includes(words(option.label)),
    )
    .map((option) => itemLinkTargets.of(option.type)(option.id));
};

/** The targets for one review, with one entry for each kind and id. */
export const reviewLinkTargets = ({
  groupIds,
  listingId,
  options,
  text,
}: ReviewLinkFacts): ItemLinkTarget[] => {
  const targets = [
    ...(listingId === null ? [] : [itemLinkTargets.of("listing")(listingId)]),
    ...groupIds.map(itemLinkTargets.of("group")),
    ...namedContent(options, text),
  ];
  return itemLinkTargets.unique(targets);
};

const shopName = (shop: string): string => {
  const parts = new URL(shop).pathname.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "shop";
};

const reviewUrl = (shop: string, reviewId: string): string =>
  `https://www.etsy.com/shop/${encodeURIComponent(shopName(shop))}/reviews#review-${encodeURIComponent(reviewId)}`;

export type SiteReview = {
  readonly id: number;
  readonly url: string | null;
};

export type ReviewRowReport = {
  readonly error?: string;
  readonly etsyId: string;
  readonly reviewId?: number;
  readonly status: "created" | "error" | "existing" | "would-create";
};

type ReviewContext = {
  readonly existingUrls: ReadonlySet<string>;
  readonly listingByEtsyId: ReadonlyMap<string, number>;
  readonly listingGroups: ReadonlyMap<number, readonly number[]>;
  readonly options: readonly ItemLinkOption[];
};

const siteReviews = async (
  transport: AdminApiTransport,
): Promise<SiteReview[]> =>
  (await adminApiList(transport, ADMIN_API_RESOURCES.reviews)).reviews.map(
    ({ id, url }) => ({ id, url }),
  );

const itemLinkOptions = async (
  transport: AdminApiTransport,
): Promise<readonly ItemLinkOption[]> =>
  (await adminApiList(transport, ADMIN_API_RESOURCES["item-links"]))[
    "item-links"
  ];

/** The row one scraped review answers. */
const reviewRow = async (
  review: EtsyReview,
  context: ReviewContext,
  options: ReviewOptions,
  transport: AdminApiTransport,
): Promise<ReviewRowReport> => {
  const text = review.text;
  const name = review.reviewerName;
  const date = review.reviewedAt;
  if (text === null || name === null || date === null) {
    return {
      error: "The review has no text, name, or date.",
      etsyId: review.reviewId,
      status: "error",
    };
  }
  const url = reviewUrl(options.shop, review.reviewId);
  if (context.existingUrls.has(url)) {
    return { etsyId: review.reviewId, status: "existing" };
  }
  const listingId =
    review.listingId === null
      ? null
      : (context.listingByEtsyId.get(review.listingId) ?? null);
  const groupIds =
    listingId === null ? [] : (context.listingGroups.get(listingId) ?? []);
  const targets = reviewLinkTargets({
    groupIds,
    listingId,
    options: context.options,
    text: `${text} ${review.listingTitle ?? ""}`,
  });
  if (options.plan) {
    return { etsyId: review.reviewId, status: "would-create" };
  }
  const reviewId = await createRecordId(
    transport,
    ADMIN_API_RESOURCES.reviews,
    {
      date,
      items: wireItemTargets(targets),
      name,
      rating: review.rating,
      text,
      url,
    },
    "review",
  );
  return { etsyId: review.reviewId, reviewId, status: "created" };
};

/** Import every scraped review, or plan it, and print the report. The exit
 *  code is 1 when any review has no text, name, or date. */
export const refreshReviews = async ({
  options,
  deps,
}: {
  readonly options: ReviewOptions;
  readonly deps: CommandDeps;
}): Promise<number> => {
  const links = await etsyListingLinks(deps.transport);
  const listingByEtsyId = new Map(
    links.map((link) => [link.etsyId, link.listingId] as const),
  );
  const reads = await Promise.all([
    listingGroups(deps.transport),
    itemLinkOptions(deps.transport),
    siteReviews(deps.transport),
  ]);
  const [groups, optionsByTarget, existing] = reads;
  const context: ReviewContext = {
    existingUrls: new Set(
      existing.flatMap((review) => (review.url === null ? [] : [review.url])),
    ),
    listingByEtsyId,
    listingGroups: groups,
    options: optionsByTarget,
  };
  const reviews = await scrapeEtsyReviews({
    fetch: deps.fetch,
    maxReviews: options.maxReviews,
    shop: options.shop,
    token: deps.token,
  });
  const rows: ReviewRowReport[] = [];
  for (const review of reviews) {
    // single-assignment-ignore: The report keeps every review row.
    rows.push(await reviewRow(review, context, options, deps.transport));
  }
  const errors = rows.filter((row) => row.status === "error").length;
  const summary = {
    created: rows.filter((row) => row.status === "created").length,
    errors,
    existing: rows.filter((row) => row.status === "existing").length,
    wouldCreate: rows.filter((row) => row.status === "would-create").length,
  };
  return printReport({ rows, summary }, errors);
};
