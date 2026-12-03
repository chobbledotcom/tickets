/** The Etsy review scrape, the links a review gets, and the review import.
 *
 *  The actor returns one row per review for a shop, plus a `_type: "info"`
 *  row that is not a review. A review links to the reviewed listing, the
 *  groups that contain it, and any page or news post whose name appears in
 *  the review text.
 */

import * as v from "valibot";
import {
  type ApifyRunOptions,
  apifyRun,
} from "#scripts/importers/etsy/apify.ts";
import type { ReviewOptions } from "#scripts/importers/etsy/flags.ts";
import { printReport } from "#scripts/importers/etsy/report.ts";
import {
  type CommandDeps,
  etsyListingLinks,
  listingGroups,
} from "#scripts/importers/etsy/site.ts";
import {
  type AdminApiTransport,
  adminApiList,
  adminApiWrite,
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

export type ScrapeReviewOptions = ApifyRunOptions & {
  readonly maxReviews: number;
  readonly shop: string;
};

export type EtsyReview = {
  readonly listingId: string | null;
  readonly listingTitle: string | null;
  readonly rating: number | null;
  readonly reviewerName: string | null;
  readonly reviewedAt: string | null;
  readonly reviewId: string;
  readonly shopName: string;
  readonly text: string | null;
};

const ETSY_ID = /^[1-9]\d*$/;
const SHOP_HANDLE = /^[a-z0-9]+$/i;
const SHOP_PATH = /^\/(?:[a-z]{2}\/)?shop\/([a-z0-9]+)(?:\/reviews)?\/?$/i;
const SHOP_SUBDOMAIN = /^([a-z0-9]+)\.etsy\.com$/;
const EtsyIdSchema = v.union([
  v.pipe(v.string(), v.regex(ETSY_ID)),
  v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.transform(String)),
]);

const ReviewRowSchema = v.object({
  _type: v.optional(v.string()),
  listing_id: v.optional(v.nullable(EtsyIdSchema)),
  listing_title: OptionalNullableStringSchema,
  rating: v.optional(v.nullable(v.number())),
  review_id: EtsyIdSchema,
  reviewed_at: OptionalNullableStringSchema,
  reviewer_name: OptionalNullableStringSchema,
  shop_name: v.optional(v.pipe(v.string(), v.regex(SHOP_HANDLE))),
  text: OptionalNullableStringSchema,
});

const etsyUrl = (input: string): URL | null => {
  const url = URL.parse(input);
  if (url === null) return null;
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  if (url.hostname !== "etsy.com" && !url.hostname.endsWith(".etsy.com")) {
    return null;
  }
  return url;
};

/** Accept the shop address forms the actor can resolve. */
const etsyShopName = (input: string): string | null => {
  if (SHOP_HANDLE.test(input)) return input;
  const url = etsyUrl(input);
  if (url === null) return null;
  if (url.hostname === "etsy.com" || url.hostname === "www.etsy.com") {
    return SHOP_PATH.exec(url.pathname)?.[1] ?? null;
  }
  if (!/^\/(?:reviews\/?)?$/.test(url.pathname)) return null;
  return SHOP_SUBDOMAIN.exec(url.hostname)?.[1] ?? null;
};

const textOf = (value: string | null | undefined): string | null =>
  value === undefined || value === null || value.trim() === ""
    ? null
    : value.trim();

const reviewOf = (
  row: v.InferOutput<typeof ReviewRowSchema>,
  inputShop: string | null,
): EtsyReview => {
  const shopName = row.shop_name ?? inputShop;
  if (shopName === null) {
    throw new Error(
      "The review actor returned an invalid review: no Etsy shop name.",
    );
  }
  return {
    listingId: row.listing_id ?? null,
    listingTitle: textOf(row.listing_title),
    rating:
      row.rating !== undefined &&
      row.rating !== null &&
      Number.isFinite(row.rating)
        ? row.rating
        : null,
    reviewedAt: textOf(row.reviewed_at),
    reviewerName: textOf(row.reviewer_name),
    reviewId: row.review_id,
    shopName,
    text: textOf(row.text),
  };
};

const REFUSAL = "The review actor did not return a list of reviews.";

/** Read one shop's reviews, newest first. */
export const scrapeEtsyReviews = async (
  options: ScrapeReviewOptions,
): Promise<EtsyReview[]> => {
  const shop = options.shop.trim();
  const raw = await apifyRun(
    options,
    REVIEW_ACTOR,
    {
      maxReviews: options.maxReviews,
      shops: [shop],
      sort: "most_recent",
    },
    REFUSAL,
  );
  const parsed = parseOrThrow(
    v.array(ReviewRowSchema),
    raw.filter(
      (row) =>
        !(
          typeof row === "object" &&
          row !== null &&
          "_type" in row &&
          row._type === "info"
        ),
    ),
    (issues) =>
      new Error(
        `The review actor returned an invalid review: ${v.summarize(issues)}`,
      ),
  );
  const inputShop = etsyShopName(shop);
  return parsed.map((row) => reviewOf(row, inputShop));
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

/** Recognize the importer's URLs even if their shop path was wrong or renamed. */
const etsyReviewId = (input: string): string | null => {
  const url = etsyUrl(input);
  if (
    url === null ||
    !/^\/shop\/[^/]+\/reviews\/?$/.test(url.pathname) ||
    !url.hash.startsWith("#review-")
  )
    return null;
  const reviewId = url.hash.slice("#review-".length);
  return ETSY_ID.test(reviewId) ? reviewId : null;
};

export type ReviewRowReport = {
  readonly error?: string;
  readonly etsyId: string;
  readonly reviewId?: number;
  readonly status: "created" | "error" | "existing" | "would-create";
};

type ReviewContext = {
  readonly existingReviewIds: ReadonlySet<string>;
  readonly listingByEtsyId: ReadonlyMap<string, number>;
  readonly listingGroups: ReadonlyMap<number, readonly number[]>;
  readonly options: readonly ItemLinkOption[];
};

const siteReviewIds = async (
  transport: AdminApiTransport,
): Promise<Set<string>> => {
  const { reviews } = await adminApiList(
    transport,
    ADMIN_API_RESOURCES.reviews,
  );
  const ids = new Set<string>();
  for (const { url } of reviews) {
    if (url === null) continue;
    const reviewId = etsyReviewId(url);
    if (reviewId !== null) {
      // single-assignment-ignore: Index each stored Etsy review ID once.
      ids.add(reviewId);
    }
  }
  return ids;
};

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
  if (context.existingReviewIds.has(review.reviewId)) {
    return { etsyId: review.reviewId, status: "existing" };
  }
  const { listingByEtsyId: listings, listingGroups: groups } = context;
  const { listingId: etsyId, listingTitle } = review;
  const listingId = etsyId === null ? undefined : listings.get(etsyId);
  const groupIds = listingId === undefined ? undefined : groups.get(listingId);
  const targets = reviewLinkTargets({
    groupIds: groupIds ?? [],
    listingId: listingId ?? null,
    options: context.options,
    text: `${text} ${listingTitle ?? ""}`,
  });
  if (options.plan) {
    return { etsyId: review.reviewId, status: "would-create" };
  }
  const {
    review: { id: reviewId },
  } = await adminApiWrite(
    transport,
    ADMIN_API_RESOURCES.reviews,
    "create",
    undefined,
    {
      date,
      items: wireItemTargets(targets),
      name,
      rating: review.rating,
      text,
      url: `https://www.etsy.com/shop/${review.shopName}/reviews#review-${review.reviewId}`,
    },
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
  const [groups, optionsByTarget, existingReviewIds] = await Promise.all([
    listingGroups(deps.transport),
    itemLinkOptions(deps.transport),
    siteReviewIds(deps.transport),
  ]);
  const context: ReviewContext = {
    existingReviewIds,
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
    const row = await reviewRow(review, context, options, deps.transport);
    if (row.status === "created" || row.status === "would-create") {
      // single-assignment-ignore: Reserve this ID for later rows in the run.
      existingReviewIds.add(row.etsyId);
    }
    // single-assignment-ignore: The report keeps every review row.
    rows.push(row);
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
