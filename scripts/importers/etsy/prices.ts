/** The parsebird boundary for exact listing prices.
 *
 *  The discovery actor renders prices in its own currency. This actor reads
 *  named Etsy listings in the site's currency, including the buyer-facing VAT
 *  amount for the chosen country.
 */

import * as v from "valibot";
import { apifyRunSync } from "#scripts/importers/etsy/apify.ts";
import type { PriceOptions } from "#scripts/importers/etsy/flags.ts";
import { updateListing } from "#scripts/importers/etsy/listings.ts";
import {
  type CommandDeps,
  type EtsyListingLink,
  etsyListingLinks,
  resolveCurrency,
  siteListings,
} from "#scripts/importers/etsy/site.ts";
import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import { toMinorUnits } from "#shared/currency.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";

/** The Apify actor that reads exact prices for known listings. */
export const PRICE_ACTOR = "parsebird~etsy-scraper";

export type PriceRefreshOptions = {
  readonly country: string;
  readonly currency: string;
  readonly fetch: typeof fetch;
  readonly ids: readonly string[];
  readonly token: string;
};

const PriceItemSchema = v.object({
  currency: v.string(),
  listingId: v.union([v.string(), v.number()]),
  price: v.number(),
  priceInclVat: v.optional(v.nullable(v.number())),
});

const REFUSAL = "The price actor did not return a list of prices.";

/** Read the buyer-facing price for each listing. A listing the actor skips
 *  is absent from the map. */
export const fetchEtsyPrices = async (
  options: PriceRefreshOptions,
): Promise<ReadonlyMap<string, number>> => {
  const ids = [...new Set(options.ids)];
  if (ids.length === 0) return new Map();
  const raw = await apifyRunSync(
    options,
    PRICE_ACTOR,
    {
      country: options.country,
      currency: options.currency,
      includeDescription: false,
      includeVariations: false,
      listingIds: ids,
      maxItems: ids.length,
    },
    REFUSAL,
  );
  const items = parseOrThrow(
    v.array(PriceItemSchema),
    raw,
    () => new Error(REFUSAL),
  );
  return new Map(
    items.map((item) => {
      if (item.currency !== options.currency) {
        throw new Error(
          `The price actor returned ${item.currency} for ${String(item.listingId)}, not ${options.currency}.`,
        );
      }
      return [
        String(item.listingId),
        toMinorUnits(item.priceInclVat ?? item.price, options.currency),
      ] as const;
    }),
  );
};

/** The row one linked listing answers in the price report. */
type PriceRow = {
  readonly error?: string;
  readonly etsyId: string;
  readonly listingId: number;
  readonly unit_price?: number;
};

/** Update or plan one row for each linked listing. */
const priceRow = async (
  transport: AdminApiTransport,
  link: EtsyListingLink,
  prices: ReadonlyMap<string, number>,
  plan: boolean,
): Promise<PriceRow> => {
  const unitPrice = prices.get(link.etsyId);
  if (unitPrice === undefined) {
    return {
      error: "The price actor returned no price.",
      etsyId: link.etsyId,
      listingId: link.listingId,
    };
  }
  if (!plan) {
    await updateListing(transport, link.listingId, { unit_price: unitPrice });
  }
  return {
    etsyId: link.etsyId,
    listingId: link.listingId,
    unit_price: unitPrice,
  };
};

/** Refresh the price of every linked listing, or plan it, and print the
 *  report. The exit code is 1 when any listing has no price. */
export const refreshPrices = async (
  options: PriceOptions,
  deps: CommandDeps,
): Promise<number> => {
  const catalog = await siteListings(deps.transport);
  const currency = resolveCurrency(catalog.currency, options.currency);
  const links = await etsyListingLinks(deps.transport);
  const prices = await fetchEtsyPrices({
    country: options.country,
    currency,
    fetch: deps.fetch,
    ids: links.map((link) => link.etsyId),
    token: deps.token,
  });
  const rows = await Promise.all(
    links.map((link) => priceRow(deps.transport, link, prices, options.plan)),
  );
  const missing = rows.filter((row) => row.error !== undefined).length;
  console.log(
    JSON.stringify(
      {
        country: options.country,
        currency,
        plan: options.plan,
        rows,
        summary: { missing, priced: rows.length - missing },
      },
      null,
      2,
    ),
  );
  return missing > 0 ? 1 : 0;
};
