#!/usr/bin/env -S deno run --env-file --allow-env --allow-read --allow-write --allow-net

/** Scrape an Etsy shop and import its listings into a Tickets site. */

import { dirname } from "@std/path";
import { type CliConfig, loadConfig } from "#cli/config.ts";
import { scrapeEtsyShop } from "#scripts/etsy-import/apify.ts";
import {
  ETSY_USAGE,
  EtsyUsageError,
  type PriceOptions,
  parseEtsyOptions,
  type ScrapeOptions,
} from "#scripts/etsy-import/flags.ts";
import { runImport } from "#scripts/etsy-import/import.ts";
import { fetchEtsyPrices } from "#scripts/etsy-import/prices.ts";
import {
  createSiteGateway,
  ETSY_SOURCE_NAME,
  freshReads,
  type SiteGateway,
  type SiteLink,
  type SiteSource,
} from "#scripts/etsy-import/site.ts";
import {
  normalizeActorRows,
  parseSnapshotText,
  snapshotText,
} from "#scripts/etsy-import/snapshot.ts";
import { indexUnique } from "#scripts/etsy-import/unique.ts";
import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import { errorMessage } from "#shared/error-message.ts";

/** The admin API transport. Fetch carries large image bodies without argv
 *  limits, unlike a command-line client. */
const fetchTransport =
  (config: CliConfig): AdminApiTransport =>
  async ({ body, method, path }) => {
    const headers = new Headers({
      Accept: "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    });
    const init: RequestInit = { headers, method };
    if (body !== undefined) {
      headers.set("Content-Type", "application/json"); // single-assignment-ignore: The Headers API sets each field in place.
      init.body = JSON.stringify(body); // single-assignment-ignore: The request body is set only when present.
    }
    const response = await fetch(`${config.apiHostname}${path}`, init);
    const text = await response.text();
    let data: unknown = text; // single-assignment-ignore: The response parser builds the answer once.
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      // Keep the text. The API client names a malformed success body.
    }
    return { data, status: response.status };
  };

/** The admin API gateway for this repository checkout. */
const siteGateway = async (): Promise<SiteGateway> => {
  const config = await loadConfig(Deno.cwd());
  return createSiteGateway(freshReads(fetchTransport(config)));
};

const readToken = async (options: {
  readonly tokenFile: string | null;
}): Promise<string> => {
  const token =
    options.tokenFile === null
      ? (Deno.env.get("APIFY_TOKEN") ?? Deno.env.get("APIFY_API_TOKEN"))
      : (await Deno.readTextFile(options.tokenFile)).trim();
  if (token === undefined || token.trim() === "") {
    throw new EtsyUsageError(
      "Set APIFY_TOKEN or APIFY_API_TOKEN, or pass --token-file.",
    );
  }
  return token.trim();
};

const writeSnapshot = async (
  path: string,
  rows: ReturnType<typeof normalizeActorRows>,
): Promise<void> => {
  const directory = dirname(path);
  if (directory !== ".") await Deno.mkdir(directory, { recursive: true });
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  await Deno.writeTextFile(temporary, snapshotText(rows));
  await Deno.rename(temporary, path);
};

const scrape = async (options: ScrapeOptions): Promise<number> => {
  const gateway = await siteGateway();
  const { currency } = await gateway.listListings();
  if (currency === null) {
    throw new Error("The site did not name its currency.");
  }
  const rows = normalizeActorRows(
    await scrapeEtsyShop({
      country: options.country,
      currency,
      endPage: options.endPage,
      fetch,
      maxItems: options.maxItems,
      shop: options.shop,
      token: await readToken(options),
    }),
  );
  await writeSnapshot(options.out, rows);
  console.log(
    JSON.stringify({ currency, out: options.out, rows: rows.length }, null, 2),
  );
  return 0;
};

const importSnapshot = async (
  options: ReturnType<typeof parseEtsyOptions>,
): Promise<number> => {
  if (options.command !== "import") return 2;
  const rows = parseSnapshotText(await Deno.readTextFile(options.snapshot));
  const report = await runImport({
    fetch,
    gateway: await siteGateway(),
    options,
    rows,
  });
  console.log(JSON.stringify(report, null, 2));
  return report.summary.errors > 0 ? 1 : 0;
};

/** The one Etsy source, or a refusal when the site has none or several. */
const etsySource = async (gateway: SiteGateway): Promise<SiteSource> => {
  const sources = (await gateway.listSources()).filter(
    (source) => source.name === ETSY_SOURCE_NAME,
  );
  if (sources.length === 0) throw new Error("The site has no Etsy source.");
  if (sources.length > 1) {
    throw new Error(
      "The site has more than one Etsy source. Keep one and delete the others.",
    );
  }
  const source = sources[0];
  if (source === undefined) throw new Error("The site has no Etsy source.");
  return source;
};

type PriceRow = {
  readonly error?: string;
  readonly etsyId: string;
  readonly listingId: number;
  readonly unit_price?: number;
};

type EtsyListingLink = { readonly etsyId: string; readonly listingId: number };

/** Every Etsy listing link, with one Etsy id per listing. Two ids for one
 *  listing is a data conflict the operator must resolve. */
const etsyListingLinks = async (
  gateway: SiteGateway,
): Promise<EtsyListingLink[]> => {
  const source = await etsySource(gateway);
  const links = (await gateway.listLinks(source.id)).filter(
    (link): link is SiteLink & { externalId: string } =>
      link.linkType === "listing" && link.externalId !== null,
  );
  const linkByListing = indexUnique(
    links,
    (link) => link.linkId,
    (previous, next) =>
      `Etsy links ${previous.externalId} and ${next.externalId} both point at listing ${next.linkId}. Keep one.`,
  );
  return [...linkByListing.values()].map((link) => ({
    etsyId: link.externalId,
    listingId: link.linkId,
  }));
};

/** Update or plan one row for each linked listing. */
const priceRows = async (
  gateway: SiteGateway,
  links: readonly EtsyListingLink[],
  prices: ReadonlyMap<string, number>,
  plan: boolean,
): Promise<PriceRow[]> => {
  const rows: PriceRow[] = [];
  for (const link of links) {
    const unitPrice = prices.get(link.etsyId);
    if (unitPrice === undefined) {
      // single-assignment-ignore: The price report accumulates one row per link.
      rows.push({
        error: "The price actor returned no price.",
        etsyId: link.etsyId,
        listingId: link.listingId,
      });
      continue;
    }
    if (!plan) {
      await gateway.updateListing(link.listingId, { unit_price: unitPrice });
    }
    // single-assignment-ignore: The price report accumulates one row per link.
    rows.push({
      etsyId: link.etsyId,
      listingId: link.listingId,
      unit_price: unitPrice,
    });
  }
  return rows;
};

const refreshPrices = async (options: PriceOptions): Promise<number> => {
  const gateway = await siteGateway();
  const { currency: siteCurrency } = await gateway.listListings();
  const currency = options.currency ?? siteCurrency;
  if (currency === null) {
    throw new Error(
      "The site did not name its currency. Pass --currency to set it.",
    );
  }
  const links = await etsyListingLinks(gateway);
  const prices = await fetchEtsyPrices({
    country: options.country,
    currency,
    fetch,
    ids: links.map((link) => link.etsyId),
    token: await readToken(options),
  });
  const rows = await priceRows(gateway, links, prices, options.plan);
  const missing = rows.filter((row) => row.error !== undefined).length;
  console.log(
    JSON.stringify(
      {
        country: options.country,
        currency,
        plan: options.plan,
        rows,
        summary: {
          missing,
          priced: rows.length - missing,
        },
      },
      null,
      2,
    ),
  );
  return missing > 0 ? 1 : 0;
};

/** Report a failed command and return its exit code. */
const fail = (error: unknown): number => {
  console.error(errorMessage(error));
  return 1;
};

/** Run one command and return its exit code. */
export const main = async (args: readonly string[]): Promise<number> => {
  let options: ReturnType<typeof parseEtsyOptions>; // single-assignment-ignore: The command reads one parsed option set.
  try {
    options = parseEtsyOptions(args);
  } catch (error) {
    if (error instanceof EtsyUsageError) {
      console.error(error.message);
      console.error(ETSY_USAGE.import);
      console.error(ETSY_USAGE.prices);
      console.error(ETSY_USAGE.scrape);
      return 2;
    }
    throw error;
  }
  try {
    if (options.command === "scrape") return await scrape(options);
    if (options.command === "prices") return await refreshPrices(options);
    return await importSnapshot(options);
  } catch (error) {
    return fail(error);
  }
};

if (import.meta.main) {
  Deno.exit(await main(Deno.args));
}
