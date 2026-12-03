/** The Apify boundary of the Etsy importer.
 *
 *  An asynchronous scrape starts one run, waits for it, then reads its
 *  dataset. Every answer is checked before the importer sees it.
 */

import * as v from "valibot";
import { delay } from "#shared/now.ts";
import { parseJsonWith } from "#shared/read-json.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";

/** The Apify actor that reads an Etsy shop. */
export const ETSY_ACTOR_ID = "unfenced-group~etsy-scraper";

export const APIFY_API = "https://api.apify.com/v2";
const REQUEST_TIMEOUT_MS = 20 * 60 * 1000;
const POLL_INTERVAL_MS = 10 * 1000;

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

export type ApifyRunOptions = {
  readonly fetch: typeof fetch;
  readonly pollIntervalMs?: number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly token: string;
};

export type ScrapeOptions = ApifyRunOptions & {
  readonly country: string;
  readonly maxItems: number;
  readonly shop: string;
};

const dataSchema = <T>(entry: v.GenericSchema<T>) => v.object({ data: entry });

const IdDataSchema = dataSchema(v.object({ id: v.string() }));
const RunStatusSchema = dataSchema(v.object({ status: v.string() }));
const itemsSchema = v.array(v.unknown());

const parseAnswer = <T>(
  schema: v.GenericSchema<T>,
  value: unknown,
  what: string,
): T =>
  parseOrThrow(
    schema,
    value,
    () => new Error(`Apify ${what} answer is invalid.`),
  );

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
  return parseJsonWith(() => {
    throw new Error("Apify answered with text that is not JSON.");
  })(text);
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

/** Run one actor synchronously and return its dataset rows. The actor path and
 *  bearer request live here, so every actor uses one run-sync boundary. */
export const apifyRunSync = async (
  options: Pick<ScrapeOptions, "fetch" | "token">,
  actor: string,
  body: unknown,
  refusal: string,
): Promise<unknown[]> => {
  const raw = await apifyPost(
    options.fetch,
    `/acts/${actor}/run-sync-get-dataset-items?format=json`,
    options.token,
    body,
  );
  return parseOrThrow(itemsSchema, raw, () => new Error(refusal));
};

const getJson = (options: ApifyRunOptions, path: string): Promise<unknown> =>
  requestJson(options.fetch, `${APIFY_API}${path}`, {
    headers: { Authorization: `Bearer ${options.token}` },
    method: "GET",
  });

const waitForRun = async (
  options: ApifyRunOptions,
  runId: string,
): Promise<void> => {
  const sleep = options.sleep ?? delay;
  const interval = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  for (;;) {
    const raw = await getJson(options, `/actor-runs/${runId}`);
    const status = parseAnswer(RunStatusSchema, raw, "run status").data.status;
    if (status === "SUCCEEDED") return;
    if (
      status !== "READY" &&
      status !== "RUNNING" &&
      status !== "TIMING-OUT" &&
      status !== "ABORTING"
    ) {
      throw new Error(`Apify run ${runId} ended with ${status}.`);
    }
    await sleep(interval);
  }
};

const readDataset = async (
  options: ApifyRunOptions,
  runId: string,
  refusal: string,
): Promise<unknown[]> => {
  const run = await getJson(options, `/actor-runs/${runId}/dataset`);
  const datasetId = parseAnswer(IdDataSchema, run, "dataset").data.id;
  const items = await getJson(
    options,
    `/datasets/${datasetId}/items?clean=true`,
  );
  return parseOrThrow(itemsSchema, items, () => new Error(refusal));
};

/** Run an actor asynchronously and return its dataset only on success. */
export const apifyRun = async (
  options: ApifyRunOptions,
  actor: string,
  body: unknown,
  refusal = "The Apify dataset is not a list of items.",
): Promise<unknown[]> => {
  if (options.token.trim() === "") {
    throw new Error("Set APIFY_TOKEN or APIFY_API_TOKEN to scrape Etsy.");
  }
  const raw = await apifyPost(
    options.fetch,
    `/acts/${actor}/runs`,
    options.token,
    body,
  );
  const runId = parseAnswer(IdDataSchema, raw, "run start").data.id;
  await waitForRun(options, runId);
  return readDataset(options, runId, refusal);
};

/** Run the Etsy actor for one shop and return its raw rows. */
export const scrapeEtsyShop = (options: ScrapeOptions): Promise<unknown[]> =>
  apifyRun(options, ETSY_ACTOR_ID, {
    fetchDetails: true,
    marketplace: MARKETPLACE_BY_COUNTRY[options.country.trim().toUpperCase()],
    maxItems: options.maxItems,
    startUrls: [{ url: options.shop.trim() }],
  });
