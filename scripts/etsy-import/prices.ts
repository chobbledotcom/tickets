/** The parsebird boundary for exact listing prices.
 *
 *  The discovery actor renders prices in its own currency. This actor reads
 *  named Etsy listings in the site's currency, including the buyer-facing VAT
 *  amount for the chosen country.
 */

import * as v from "valibot";
import { apifyPost } from "#scripts/etsy-import/apify.ts";
import { minorUnits } from "#scripts/etsy-import/money.ts";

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

const PriceAnswerSchema = v.array(PriceItemSchema);

const idOf = (value: string | number): string => String(value);

/** Read the buyer-facing price for each listing. A listing the actor skips
 *  is absent from the map. */
export const fetchEtsyPrices = async (
  options: PriceRefreshOptions,
): Promise<ReadonlyMap<string, number>> => {
  const ids = [...new Set(options.ids)];
  if (ids.length === 0) return new Map();
  const raw = await apifyPost(
    options.fetch,
    `/acts/${PRICE_ACTOR}/run-sync-get-dataset-items?format=json`,
    options.token,
    {
      country: options.country,
      currency: options.currency,
      includeDescription: false,
      includeVariations: false,
      listingIds: ids,
      maxItems: ids.length,
    },
  );
  const parsed = v.safeParse(PriceAnswerSchema, raw);
  if (!parsed.success) {
    throw new Error("The price actor did not return a list of prices.");
  }
  const prices = new Map<string, number>();
  for (const item of parsed.output) {
    if (item.currency !== options.currency) {
      throw new Error(
        `The price actor returned ${item.currency} for ${idOf(item.listingId)}, not ${options.currency}.`,
      );
    }
    const amount = item.priceInclVat ?? item.price;
    // single-assignment-ignore: The price map indexes each listing once.
    prices.set(idOf(item.listingId), minorUnits(amount, options.currency));
  }
  return prices;
};
