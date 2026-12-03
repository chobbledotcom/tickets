import { type ApifyRunOptions, apifyRun } from "#scripts/importers/apify.ts";

const ETSY_ACTOR_ID = "unfenced-group~etsy-scraper";

/** The marketplace codes the actor accepts. The actor names the United
 *  Kingdom as `uk`, not `gb`. */
/* jscpd:ignore-start -- static data, not code */
const MARKETPLACE_BY_COUNTRY: Readonly<Record<string, string>> = {
  AT: "at",
  AU: "au",
  BE: "be",
  CA: "ca",
  CH: "ch",
  DE: "de",
  DK: "dk",
  ES: "es",
  FI: "fi",
  FR: "fr",
  GB: "uk",
  IE: "ie",
  IN: "in",
  IT: "it",
  NL: "nl",
  NO: "no",
  NZ: "nz",
  PL: "pl",
  PT: "pt",
  SE: "se",
  SG: "sg",
  US: "us",
};
/* jscpd:ignore-end */

type ScrapeOptions = ApifyRunOptions & {
  readonly country: string;
  readonly maxItems: number;
  readonly shop: string;
};

/** Run the Etsy actor for one shop and return its raw rows. */
export const scrapeEtsyShop = (options: ScrapeOptions): Promise<unknown[]> =>
  apifyRun(options, ETSY_ACTOR_ID, {
    fetchDetails: true,
    marketplace: MARKETPLACE_BY_COUNTRY[options.country.trim().toUpperCase()],
    maxItems: options.maxItems,
    startUrls: [{ url: options.shop.trim() }],
  });
