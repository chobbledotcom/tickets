#!/usr/bin/env -S deno run --env-file --allow-env --allow-read --allow-write --allow-net

/** Scrape an Etsy shop and import its listings into a Tickets site. */

import { dirname } from "@std/path";
import { type CliConfig, loadConfig } from "#cli/config.ts";
import { scrapeEtsyShop } from "#scripts/etsy-import/apify.ts";
import {
  ETSY_USAGE,
  EtsyUsageError,
  parseEtsyOptions,
  type ScrapeOptions,
} from "#scripts/etsy-import/flags.ts";
import { runImport } from "#scripts/etsy-import/import.ts";
import { createSiteGateway, freshReads } from "#scripts/etsy-import/site.ts";
import {
  normalizeActorRows,
  parseSnapshotText,
  snapshotText,
} from "#scripts/etsy-import/snapshot.ts";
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

const readToken = async (options: ScrapeOptions): Promise<string> => {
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
  const config = await loadConfig(Deno.cwd());
  const { currency } = await createSiteGateway(
    freshReads(fetchTransport(config)),
  ).listListings();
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
  const config = await loadConfig(Deno.cwd());
  const report = await runImport({
    fetch,
    gateway: createSiteGateway(freshReads(fetchTransport(config))),
    options,
    rows,
  });
  console.log(JSON.stringify(report, null, 2));
  return report.summary.errors > 0 ? 1 : 0;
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
      console.error(ETSY_USAGE.scrape);
      return 2;
    }
    throw error;
  }
  try {
    return options.command === "scrape"
      ? await scrape(options)
      : await importSnapshot(options);
  } catch (error) {
    return fail(error);
  }
};

if (import.meta.main) {
  Deno.exit(await main(Deno.args));
}
