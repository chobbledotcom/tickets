/** The Etsy review adapter: read one shop's reviews, turn each row into the
 *  shared review facts, and link the review to the listing, its groups, and
 *  the page or news post that the text names. */

import * as v from "valibot";
import { mapSequential } from "#fp";
import { type ApifyRunOptions, apifyRun } from "#scripts/importers/apify.ts";
import {
  etsyListingLinks,
  listingGroups,
} from "#scripts/importers/etsy/site.ts";
import {
  type DatasetReview,
  type ExternalClaim,
  type LegacyLinker,
  literalProse,
  type ReviewFields,
  readDate,
  readText,
} from "#scripts/importers/reviews/dataset.ts";
import {
  type LegacyCandidate,
  legacyCandidates,
  reviewLinkTargets,
} from "#scripts/importers/reviews/etsy-links.ts";
import {
  etsyReviewUrl,
  etsyShopName,
} from "#scripts/importers/reviews/urls.ts";
import { itemLinkOptions, targetLinkRows } from "#scripts/importers/site.ts";
import { nullishField } from "#scripts/read-json.ts";
import {
  type AdminApiTransport,
  adminApiChildCreate,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { ItemLinkOption } from "#shared/item-links/target.ts";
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
  _type: OptionalNullableStringSchema,
  listing_id: v.optional(v.nullable(EtsyIdSchema)),
  listing_title: OptionalNullableStringSchema,
  rating: v.optional(v.nullable(v.number())),
  review_id: EtsyIdSchema,
  reviewed_at: OptionalNullableStringSchema,
  reviewer_name: OptionalNullableStringSchema,
  shop_name: nullishField(v.pipe(v.string(), v.regex(SHOP_HANDLE))),
  text: OptionalNullableStringSchema,
});

type ReviewRow = v.InferOutput<typeof ReviewRowSchema>;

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
  const checked = await mapSequential(async (candidate: LegacyCandidate) => ({
    candidate,
    unlinked:
      (await targetLinkRows(transport, "review", candidate.reviewId)).length ===
      0,
  }))(candidates);
  const available = checked
    .filter(({ unlinked }) => unlinked)
    .map(({ candidate }) => candidate);
  if (plan) {
    return available.map(({ externalId, reviewId }) => ({
      external_id: externalId,
      id: -reviewId,
      link_id: reviewId,
      link_type: "review" as const,
    }));
  }
  if (source === null) return [];
  return await mapSequential(
    async ({
      externalId,
      reviewId,
    }: LegacyCandidate): Promise<ExternalClaim> => {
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
      return {
        external_id: externalId,
        fresh: true,
        id: link.id,
        link_id: link.link_id,
        link_type: "review",
      };
    },
  )(available);
};
