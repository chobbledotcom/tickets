/** The Etsy review adapter: read one shop's reviews, turn each row into the
 *  shared review facts, and link the review to the listing, its groups, and
 *  the page or news post that the text names. */

import * as v from "valibot";
import { type ApifyRunOptions, apifyRun } from "#scripts/importers/apify.ts";
import {
  etsyListingLinks,
  listingGroups,
} from "#scripts/importers/etsy/site.ts";
import {
  type DatasetReview,
  type LegacyLinker,
  type LegacyLinkInput,
  literalProse,
  type ReviewClaim,
  type ReviewFields,
  readDate,
  readText,
} from "#scripts/importers/reviews/dataset.ts";
import {
  etsyReviewId,
  etsyReviewUrl,
  etsyShopName,
} from "#scripts/importers/reviews/urls.ts";
import { itemLinkOptions, targetLinkRows } from "#scripts/importers/site.ts";
import {
  type AdminApiTransport,
  adminApiChildCreate,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  type ItemLinkOption,
  type ItemLinkTarget,
  isSiteContentItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";
import { isRating } from "#shared/validation/rating.ts";
import { OptionalNullableStringSchema } from "#shared/validation/string.ts";

/** The Apify actor that reads shop reviews. */
export const ETSY_REVIEW_ACTOR = "themineworks~etsy-reviews-scraper";

const REFUSAL = "The review actor did not return a list of reviews.";

const ETSY_ID = /^[1-9]\d*$/;
const SHOP_HANDLE = /^[a-z0-9]+$/i;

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

type ReviewRow = v.InferOutput<typeof ReviewRowSchema>;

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

type EtsyLinkContext = {
  readonly listingByEtsyId: ReadonlyMap<string, number>;
  readonly listingGroups: ReadonlyMap<number, readonly number[]>;
  readonly options: readonly ItemLinkOption[];
};

const etsyLinkContext = async (
  transport: AdminApiTransport,
): Promise<EtsyLinkContext> => {
  const [links, groups, options] = await Promise.all([
    etsyListingLinks(transport),
    listingGroups(transport),
    itemLinkOptions(transport),
  ]);
  return {
    listingByEtsyId: new Map(
      links.map((link) => [link.etsyId, link.listingId] as const),
    ),
    listingGroups: groups,
    options,
  };
};

const toEtsyReview = (
  row: ReviewRow,
  index: number,
  shop: string,
  context: EtsyLinkContext,
): DatasetReview => {
  const position = index + 1;
  const text = readText(row.text);
  const name = readText(row.reviewer_name);
  const date = readDate(row.reviewed_at);
  if (text === null || name === null || date === null) {
    return {
      externalId: row.review_id,
      reason: "The review has no text, name, or date.",
      row: position,
    };
  }
  const shopName = row.shop_name ?? shop;
  const listingId =
    row.listing_id === undefined || row.listing_id === null
      ? null
      : (context.listingByEtsyId.get(row.listing_id) ?? null);
  const groupIds =
    listingId === null ? [] : (context.listingGroups.get(listingId) ?? []);
  const listingTitle = readText(row.listing_title) ?? "";
  const items = reviewLinkTargets({
    groupIds,
    listingId,
    options: context.options,
    text: `${text} ${listingTitle}`,
  });
  const fields: ReviewFields = {
    date,
    name,
    rating:
      typeof row.rating === "number" && isRating(row.rating)
        ? row.rating
        : null,
    text: literalProse(text),
    url: etsyReviewUrl(shopName, row.review_id),
  };
  return { externalId: row.review_id, fields, items, row: position };
};

export const scrapeEtsyReviews = async (
  options: {
    readonly collectionUrl: string;
    readonly maxReviews: number;
  },
  deps: ApifyRunOptions,
  transport: AdminApiTransport,
): Promise<DatasetReview[]> => {
  const shop = etsyShopName(options.collectionUrl);
  if (shop === null) {
    throw new Error("The Etsy collection address is invalid.");
  }
  // Read the site links before the paid scrape, so a missing Etsy listing
  // source stops the run before it spends money.
  const context = await etsyLinkContext(transport);
  const raw = await apifyRun(
    {
      ...deps,
      limits: {
        chargeUsd: 5,
        datasetRows: options.maxReviews,
        timeoutSeconds: 900,
      },
    },
    ETSY_REVIEW_ACTOR,
    {
      maxReviews: options.maxReviews,
      shops: [shop],
      sort: "most_recent",
    },
    REFUSAL,
  );
  const rows = parseOrThrow(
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
  return rows.map((row, index) => toEtsyReview(row, index, shop, context));
};

type LegacyCandidate = {
  readonly externalId: string;
  readonly reviewId: number;
};

const legacyCandidates = (
  reviews: LegacyLinkInput["reviews"],
  links: LegacyLinkInput["links"],
): readonly LegacyCandidate[] => {
  const externalIds = new Set(
    links.flatMap((link) =>
      link.external_id === null ? [] : [link.external_id],
    ),
  );
  const reviewIds = new Set(
    links
      .filter((link) => link.link_type === "review")
      .map((link) => link.link_id),
  );
  const candidates = reviews.flatMap((review) => {
    const externalId = review.url === null ? null : etsyReviewId(review.url);
    return externalId === null ||
      externalIds.has(externalId) ||
      reviewIds.has(review.id)
      ? []
      : [{ externalId, reviewId: review.id }];
  });
  const duplicate = [
    ...Map.groupBy(candidates, ({ externalId }) => externalId),
  ].find(([, group]) => group.length > 1);
  if (duplicate !== undefined) {
    throw new Error(
      `More than one review uses Etsy review ${duplicate[0]}. Keep one.`,
    );
  }
  return candidates;
};

/** Link the reviews that the old Etsy importer saved before this source
 *  existed. A plan returns the links it would create. */
export const etsyLegacyLinks: LegacyLinker = async ({
  links,
  plan,
  reviews,
  source,
  transport,
}) => {
  const candidates = legacyCandidates(reviews, links);
  const available: LegacyCandidate[] = [];
  for (const candidate of candidates) {
    const reviewLinks = await targetLinkRows(
      transport,
      "review",
      candidate.reviewId,
    );
    if (reviewLinks.length === 0) {
      // single-assignment-ignore: Keep the candidates in review order.
      available.push(candidate);
    }
  }
  if (plan) {
    return available.map(({ externalId, reviewId }) => ({
      external_id: externalId,
      id: -reviewId,
      link_id: reviewId,
      link_type: "review" as const,
    }));
  }
  if (source === null) return [];
  const created: ReviewClaim[] = [];
  for (const { externalId, reviewId } of available) {
    const { link } = await adminApiChildCreate(
      transport,
      ADMIN_API_RESOURCES["external-sources"],
      "links",
      source.id,
      {
        external_id: externalId,
        link_id: reviewId,
        link_type: "review",
      },
    );
    // single-assignment-ignore: Keep the links in review order.
    created.push({
      external_id: externalId,
      fresh: true,
      id: link.id,
      link_id: link.link_id,
      link_type: "review",
    });
  }
  return created;
};
