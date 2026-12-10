import {
  type ApifyRunOptions,
  apifyRunSync,
} from "#scripts/importers/apify.ts";

const ETSY_ACTOR_ID = "epicscrapers~etsy-shop-scraper";

type ScrapeOptions = ApifyRunOptions & {
  readonly country: string;
  readonly maxItems: number;
  readonly shop: string;
};

/** Run the Etsy shop actor for one shop and return its raw rows. The actor
 *  reads the shop's first page and every later page, so the run returns the
 *  whole catalog. Each row carries the shop section and the Etsy category
 *  path when details are on. */
export const scrapeEtsyShop = (options: ScrapeOptions): Promise<unknown[]> =>
  apifyRunSync(
    options,
    ETSY_ACTOR_ID,
    {
      includeListingDetails: true,
      maxResultsPerShop: options.maxItems,
      mode: "listings",
      proxyConfiguration: {
        countryCode: options.country.trim().toUpperCase(),
      },
      shops: [options.shop.trim()],
    },
    "The Etsy shop actor did not return a list of listings.",
  );
