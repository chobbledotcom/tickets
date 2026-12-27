/** The Etsy review fixtures the two review test files share. */

import type { AdminApiExternalSourceLink } from "#features/external-sources/api-schema.ts";
import { ETSY_REVIEW_ACTOR } from "#scripts/importers/reviews/etsy.ts";
import { etsyCollection } from "#scripts/importers/reviews/urls.ts";
import { reviewLinkRow } from "#test/scripts/importers/reviews/support.ts";
import {
  answer,
  type Routes,
  scriptedTransport,
} from "#test/scripts/importers/transport-support.ts";

export const date = "2026-11-01";

export const etsyListingSource = {
  created: date,
  id: 2,
  name: "Etsy",
  url_pattern: "https://www.etsy.com/listing/{external_id}",
};

export const etsyReviewSource = (id = 3) => ({
  created: date,
  id,
  name: "Etsy reviews",
  url_pattern: etsyCollection("SomeShop"),
});

export const listingRow = {
  group_ids: [1],
  id: 5,
  name: "Luxury Spa Box",
  slug: "luxury-spa-box",
};

/* jscpd:ignore-start -- static data, not code */
export const itemOptions = [
  { active: true, id: 1, label: "Bath Salts", type: "group" },
  { active: true, id: 2, label: "Etsy Shop", type: "page" },
  { active: true, id: 3, label: "Winter News", type: "news" },
  { active: true, id: 4, label: "Ab", type: "page" },
  { active: true, id: 5, label: "Luxury Spa Box", type: "listing" },
] as const;
/* jscpd:ignore-end */

export const listingLink = (externalId = "123", linkId = 5) => ({
  created: date,
  external_id: externalId,
  id: linkId + 100,
  link_id: linkId,
  link_type: "listing",
  source_id: 2,
  url: null,
});

export const reviewLink = (
  externalId: string,
  linkId: number,
  sourceId = 3,
): AdminApiExternalSourceLink =>
  reviewLinkRow(date, externalId, linkId, sourceId, etsyCollection("SomeShop"));

export const reviewData = (id: number | string) => ({
  listing_id: 123,
  listing_title: "Luxury Spa Box",
  rating: 5,
  review_id: id,
  reviewed_at: date,
  reviewer_name: "Ada",
  text: "Found through the Etsy Shop",
});

export const storedReview = (
  id: number,
  url: string | null,
  text = "Old words",
) => ({
  date,
  id,
  items: [],
  name: "Ada",
  rating: 5,
  text,
  url,
});

type SiteInput = {
  readonly listingLinks?: readonly unknown[];
  readonly listings?: readonly unknown[];
  readonly reviewLinks?: readonly unknown[];
  readonly reviews?: readonly unknown[];
  readonly sources?: readonly unknown[];
};

export const siteRoutes = ({
  listingLinks = [listingLink()],
  listings = [listingRow],
  reviewLinks = [],
  reviews = [],
  sources = [etsyListingSource],
}: SiteInput = {}): Routes => ({
  "GET /api/admin/external-sources": () => ({ "external-sources": sources }),
  "GET /api/admin/external-sources/2/links": () => ({ links: listingLinks }),
  "GET /api/admin/external-sources/3/links": () => ({ links: reviewLinks }),
  "GET /api/admin/external-sources/links": () => ({ links: reviewLinks }),
  "GET /api/admin/item-links": () => ({ "item-links": itemOptions }),
  "GET /api/admin/listings": () => ({ currency: "GBP", listings }),
  "GET /api/admin/reviews": () => ({
    external_ids_enabled: true,
    reviews,
  }),
});

export const site = (input: SiteInput = {}, overrides: Routes = {}) =>
  scriptedTransport({ ...siteRoutes(input), ...overrides });

const START_RUN = `/v2/acts/${ETSY_REVIEW_ACTOR}/runs?maxTotalChargeUsd=5&timeout=900`;
const RUN_STATUS = "/v2/actor-runs/run-1";
const RUN_DATASET = `${RUN_STATUS}/dataset`;
const DATASET_ITEMS = "/v2/datasets/dataset-1/items";

/** A fake Apify run that answers one dataset. */
export const reviewRun = (
  dataset: unknown,
  statuses: readonly string[] = ["SUCCEEDED"],
) => {
  const status = statuses.values();
  const calls: {
    authorization: string | null;
    body: unknown;
    method: string | undefined;
    path: string;
  }[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.apify.com") {
      throw new Error(`Unexpected Apify origin: ${url.origin}`);
    }
    const path = `${url.pathname}${url.search}`;
    // single-assignment-ignore: The fake records each request in order.
    calls.push({
      authorization: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      method: init?.method,
      path,
    });
    if (path === START_RUN) {
      return Promise.resolve(answer({ data: { id: "run-1" } }));
    }
    if (path === RUN_STATUS) {
      return Promise.resolve(answer({ data: { status: status.next().value } }));
    }
    if (path === RUN_DATASET) {
      return Promise.resolve(answer({ data: { id: "dataset-1" } }));
    }
    if (path.startsWith(DATASET_ITEMS)) {
      return Promise.resolve(answer(dataset));
    }
    throw new Error(`Unexpected Apify request: ${path}`);
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
};
