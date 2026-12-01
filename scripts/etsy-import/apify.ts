/** The Apify boundary of the Etsy listing importer.
 *
 *  The actor is `epctex/etsy-scraper`. A scrape starts one run, waits for it,
 *  then reads its dataset. Every answer is checked before the importer sees it.
 */

import * as v from "valibot";
import { delay } from "#shared/now.ts";

/** The Apify actor that reads an Etsy shop. */
export const ETSY_ACTOR_ID = "MiEVd9O3R4Td5AbV9";

export const APIFY_API = "https://api.apify.com/v2";
const REQUEST_TIMEOUT_MS = 20 * 60 * 1000;
const POLL_INTERVAL_MS = 10 * 1000;

/** The shop URL with Etsy's display currency set. */
const shopUrl = (shop: string, currency: string): string => {
  const url = new URL(shop);
  url.searchParams.set("currency", currency); // single-assignment-ignore: The URL API sets the query in place.
  return url.toString();
};

export type ScrapeOptions = {
  readonly country: string;
  readonly currency: string;
  readonly endPage: number;
  readonly fetch: typeof fetch;
  readonly maxItems: number;
  readonly pollIntervalMs?: number;
  readonly shop: string;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly token: string;
};

const dataSchema = <T>(entry: v.GenericSchema<T>) => v.object({ data: entry });

const IdDataSchema = dataSchema(v.object({ id: v.string() }));
const RunStatusSchema = dataSchema(v.object({ status: v.string() }));

const RunStartSchema = IdDataSchema;
const DatasetSchema = IdDataSchema;

/** The answer body of one Apify request, or a refusal. The token rides in the
 *  Authorization header, so no URL or error carries it. */
export const requestJson = async (
  request: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<unknown> => {
  const response = await request(url, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `Apify answered HTTP ${response.status}: ${text.slice(0, 300)}`,
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Apify answered with text that is not JSON.");
  }
};

/** One authenticated POST to an actor, with a JSON body. */
export const apifyPost = (
  request: typeof fetch,
  path: string,
  token: string,
  body: unknown,
): Promise<unknown> =>
  requestJson(request, `${APIFY_API}${path}`, {
    body: JSON.stringify(body),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    method: "POST",
  });

/** The answer body of a run-sync dataset: one array of one item shape. */
export const datasetSchema = <T>(item: v.GenericSchema<T>) => v.array(item);

const parse = <T>(
  schema: v.GenericSchema<T>,
  value: unknown,
  what: string,
): T => {
  const result = v.safeParse(schema, value);
  if (!result.success) {
    throw new Error(`Apify ${what} answer is invalid.`);
  }
  return result.output;
};

const getJson = (options: ScrapeOptions, path: string): Promise<unknown> =>
  requestJson(options.fetch, `${APIFY_API}${path}`, {
    headers: { Authorization: `Bearer ${options.token}` },
    method: "GET",
  });

const waitForRun = async (
  options: ScrapeOptions,
  runId: string,
): Promise<void> => {
  const sleep = options.sleep ?? delay;
  const interval = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  for (;;) {
    const raw = await getJson(options, `/actor-runs/${runId}`);
    const status = parse(RunStatusSchema, raw, "run status").data.status;
    if (status === "SUCCEEDED") return;
    if (status !== "READY" && status !== "RUNNING") {
      throw new Error(`Apify run ${runId} ended with ${status}.`);
    }
    await sleep(interval);
  }
};

const readDataset = async (
  options: ScrapeOptions,
  runId: string,
): Promise<unknown[]> => {
  const run = await getJson(options, `/actor-runs/${runId}/dataset`);
  const datasetId = parse(DatasetSchema, run, "dataset").data.id;
  const items = await getJson(
    options,
    `/datasets/${datasetId}/items?clean=true`,
  );
  const parsed = v.safeParse(v.array(v.unknown()), items);
  if (!parsed.success) {
    throw new Error("The Apify dataset is not a list of items.");
  }
  return parsed.output;
};

/** Run the Etsy actor for one shop and return its raw rows. */
export const scrapeEtsyShop = async (
  options: ScrapeOptions,
): Promise<unknown[]> => {
  if (options.token.trim() === "") {
    throw new Error("Set APIFY_TOKEN or APIFY_API_TOKEN to scrape Etsy.");
  }
  const raw = await apifyPost(
    options.fetch,
    `/acts/${ETSY_ACTOR_ID}/runs`,
    options.token,
    {
      endPage: options.endPage,
      includeDescription: true,
      includeVariationPrices: true,
      maxItems: options.maxItems,
      proxy: {
        apifyProxyCountry: options.country,
        apifyProxyGroups: ["RESIDENTIAL"],
        useApifyProxy: true,
      },
      startUrls: [shopUrl(options.shop, options.currency)],
    },
  );
  const runId = parse(RunStartSchema, raw, "run start").data.id;
  await waitForRun(options, runId);
  return readDataset(options, runId);
};
