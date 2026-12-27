import type { AdminApiExternalSourceLink } from "#features/external-sources/api-schema.ts";
import type {
  Provider,
  ReviewOptions,
} from "#scripts/importers/reviews/flags.ts";
import { runReviewImport } from "#scripts/importers/reviews/import.ts";
import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import {
  answer,
  type Routes,
  scriptedTransport,
} from "#test/scripts/importers/transport-support.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";

/* jscpd:ignore-start -- static data, not code */
export const googleCollection =
  "https://www.google.com/maps/place/?q=place_id:ChIJ_test";
export const facebookCollection = "https://www.facebook.com/example/reviews/";
export const etsyCollection = "https://www.etsy.com/shop/someshop/reviews";
export const googlePermalink = "https://www.google.com/maps/reviews/data=!1sR1";
export const token = "example-secret";
export const date = "2025-06-12";
export const author = "Test Reviewer";
export const reviewBase = "/api/admin/reviews";
export const sourceBase = "/api/admin/external-sources";
export const targetLinks = `${sourceBase}/links`;
/* jscpd:ignore-end */

export const reviewLinkRow = (
  created: string,
  externalId: string,
  linkId: number,
  sourceId: number,
  url: string | null,
): AdminApiExternalSourceLink => ({
  created,
  external_id: externalId,
  id: linkId * 10 + sourceId,
  link_id: linkId,
  link_type: "review",
  source_id: sourceId,
  url,
});

const collections: Readonly<Record<Provider, string>> = {
  etsy: etsyCollection,
  facebook: facebookCollection,
  google: googleCollection,
};

const sourceNames: Readonly<Record<Provider, string>> = {
  etsy: "Etsy reviews",
  facebook: "Facebook reviews",
  google: "Google reviews",
};

export const options = (
  provider: Provider,
  fields: Partial<ReviewOptions> = {},
): ReviewOptions => ({
  collectionUrl: collections[provider],
  maxReviews: 10,
  plan: false,
  provider,
  tokenFile: null,
  ...fields,
});

export const source = (id: number, provider: Provider) => ({
  created: date,
  id,
  name: sourceNames[provider],
  url_pattern: collections[provider],
});

export const stored = (
  id: number,
  text = "Old words",
  url: string | null = null,
) => ({
  date,
  id,
  items: [{ item_id: 9, item_type: "group" }],
  name: author,
  rating: 4,
  text,
  url,
});

export const googleRow = (
  reviewId: string,
  fields: Record<string, unknown> = {},
) => ({
  name: author,
  publishedAtDate: `${date}T08:00:00.000Z`,
  reviewId,
  stars: 4,
  text: "Review words",
  ...fields,
});

export const facebookRow = (fields: Record<string, unknown>) => ({
  date,
  isRecommended: false,
  text: "Review words",
  user: {
    id: "777",
    name: author,
    profileUrl: "https://www.facebook.com/test",
  },
  ...fields,
});

export const externalLink = (
  externalId: string,
  linkId: number,
  sourceId = 3,
) => {
  const provider = sourceId === 3 ? "google" : "facebook";
  return {
    ...reviewLinkRow(date, externalId, linkId, sourceId, collections[provider]),
    source_name: sourceNames[provider],
  };
};

export const site = (
  sources: readonly unknown[],
  reviews: readonly unknown[],
  routes: Routes = {},
) =>
  scriptedTransport({
    [`GET ${sourceBase}`]: () => ({ "external-sources": sources }),
    [`GET ${reviewBase}`]: () => ({ external_ids_enabled: true, reviews }),
    ...routes,
  });

export const scrape = (items: unknown, ...statuses: string[]) =>
  stubFetch(
    answer({ data: { id: "run" } }),
    ...[...statuses, "SUCCEEDED"].map((status) => answer({ data: { status } })),
    answer({ data: { id: "dataset" } }),
    answer(items),
  );

export const deps = (transport: AdminApiTransport) => ({
  fetch,
  sleep: () => Promise.resolve(),
  token,
  transport,
});

export const importGoogle = (transport: AdminApiTransport) =>
  runReviewImport(options("google"), deps(transport));
