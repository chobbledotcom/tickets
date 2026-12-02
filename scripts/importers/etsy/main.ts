#!/usr/bin/env -S deno run --env-file --allow-env --allow-read --allow-write --allow-net

/** Scrape an Etsy shop and import its listings into a Tickets site. */

import { dirname } from "@std/path";
import { loadConfig } from "#cli/config.ts";
import { fetchTransport } from "#cli/fetch-transport.ts";
import { scrapeEtsyShop } from "#scripts/importers/etsy/apify.ts";
import {
  ETSY_USAGE,
  type EtsyOptions,
  EtsyUsageError,
  type ImportOptions,
  parseEtsyOptions,
  type ScrapeOptions,
} from "#scripts/importers/etsy/flags.ts";
import { runImport } from "#scripts/importers/etsy/listings.ts";
import { refreshPrices } from "#scripts/importers/etsy/prices.ts";
import { refreshReviews } from "#scripts/importers/etsy/reviews.ts";
import {
  type CommandDeps,
  freshReads,
  siteListings,
} from "#scripts/importers/etsy/site.ts";
import {
  type EtsySnapshotRow,
  normalizeActorRows,
  parseSnapshotText,
  snapshotText,
} from "#scripts/importers/etsy/snapshot.ts";
import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import { errorMessage } from "#shared/error-message.ts";

/** The admin API for this repository checkout, with a fresh query on every
 *  read. */
const siteTransport = async (): Promise<AdminApiTransport> =>
  freshReads(fetchTransport(await loadConfig(Deno.cwd())));

const readToken = async ({
  tokenFile,
}: {
  readonly tokenFile: string | null;
}): Promise<string> => {
  const token =
    tokenFile === null
      ? (Deno.env.get("APIFY_TOKEN") ?? Deno.env.get("APIFY_API_TOKEN"))
      : (await Deno.readTextFile(tokenFile)).trim();
  if (token === undefined || token.trim() === "") {
    throw new EtsyUsageError(
      "Set APIFY_TOKEN or APIFY_API_TOKEN, or pass --token-file.",
    );
  }
  return token.trim();
};

const writeSnapshot = async (
  path: string,
  rows: EtsySnapshotRow[],
): Promise<void> => {
  const directory = dirname(path);
  if (directory !== ".") await Deno.mkdir(directory, { recursive: true });
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  await Deno.writeTextFile(temporary, snapshotText(rows));
  await Deno.rename(temporary, path);
};

const scrape = async (options: ScrapeOptions): Promise<number> => {
  const transport = await siteTransport();
  const { currency } = await siteListings(transport);
  if (currency === null) {
    throw new Error("The site did not name its currency.");
  }
  const rows = normalizeActorRows(
    await scrapeEtsyShop({
      country: options.country,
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

const importSnapshot = async (options: ImportOptions): Promise<number> => {
  const rows = parseSnapshotText(await Deno.readTextFile(options.snapshot));
  const report = await runImport({
    fetch,
    options,
    rows,
    transport: await siteTransport(),
  });
  console.log(JSON.stringify(report, null, 2));
  return report.summary.errors > 0 ? 1 : 0;
};

/** The handles one site command uses. */
const commandDeps = async (options: {
  readonly tokenFile: string | null;
}): Promise<CommandDeps> => ({
  fetch,
  token: await readToken(options),
  transport: await siteTransport(),
});

/** Report a failed command and return its exit code. */
const fail = (error: unknown): number => {
  console.error(errorMessage(error));
  return 1;
};

/** Run one command and return its exit code. */
export const main = async (args: readonly string[]): Promise<number> => {
  let options: EtsyOptions; // single-assignment-ignore: The command parses one option set.
  try {
    options = parseEtsyOptions(args);
  } catch (error) {
    if (error instanceof EtsyUsageError) {
      console.error(error.message);
      console.error(ETSY_USAGE.import);
      console.error(ETSY_USAGE.prices);
      console.error(ETSY_USAGE.reviews);
      console.error(ETSY_USAGE.scrape);
      return 2;
    }
    throw error;
  }
  try {
    if (options.command === "scrape") return await scrape(options);
    if (options.command === "prices") {
      return await refreshPrices(options, await commandDeps(options));
    }
    if (options.command === "reviews") {
      return await refreshReviews({
        deps: await commandDeps(options),
        options,
      });
    }
    return await importSnapshot(options);
  } catch (error) {
    return fail(error);
  }
};

if (import.meta.main) {
  Deno.exit(await main(Deno.args));
}
