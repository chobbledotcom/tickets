/** Shared Bunny API client: base URL, AccessKey auth, status check, error
 *  parse, and JSON parse, all through the shared API client factory. The
 *  resource clients (pull zone, DNS, edge script) all read this module. It
 *  reads none of them. */

import * as v from "valibot";
import { dryRunOrFetchText } from "#features/builder/dry-run.ts";
import { iterateUntilAsync } from "#fp";
import {
  type ApiClient,
  type ApiClientFetch,
  type ApiRequestInit,
  defineApiClient,
  type NotFoundAnswer,
} from "#shared/api-client.ts";
import { getBunnyApiKey } from "#shared/config.ts";
import { type FetchResult, parseApiError } from "#shared/fetch.ts";
import { ErrorCode, logError } from "#shared/logger/index.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

const BUNNY_API_BASE = "https://api.bunny.net";

/** The error branch shared by every Bunny API result — a failed call with its
 *  message and optional Bunny ErrorKey. */
export type BunnyApiError = {
  ok: false;
  error: string;
  errorKey?: string | undefined;
};

export type BunnyApiResult = { ok: true } | BunnyApiError;

/** One Bunny API client bound to an account key and fetch implementation. */
export type BunnyClient = ApiClient<BunnyApiError>;

/** The site-build dry-run fetch every Bunny API client uses: inside a build
 * it answers canned bodies, otherwise it delegates to the real fetch. The
 * init stays lazy so a canned answer never reads the auth headers. */
export const bunnyDryRunFetch: ApiClientFetch = (url, buildInit) =>
  dryRunOrFetchText(url, buildInit);

const BunnyErrorKeySchema = v.object({ ErrorKey: v.optional(v.string()) });

/** Extract the Bunny-specific ErrorKey from a raw response body, if present. */
const extractBunnyErrorKey = (text: string): string | undefined => {
  const parsed = v.safeParse(BunnyErrorKeySchema, parseJsonOrNull(text));
  return parsed.success ? parsed.output.ErrorKey : undefined;
};

/** Parse a Bunny API error response into a BunnyApiError. */
const parseBunnyError = (
  response: FetchResult,
  label: string,
): BunnyApiError => ({
  ...parseApiError(response, label, ["Message"]),
  errorKey: extractBunnyErrorKey(response.text),
});

/** A Bunny client for one account key and one fetch step. The site client
 *  reads the key from its settings when a request needs it, so a dry run
 *  never reads a key that is absent. A preview job reads the staging key. */
export const bunnyClientFor = (
  accessKey: string | (() => string),
  fetchImpl: ApiClientFetch = bunnyDryRunFetch,
): ApiClient<BunnyApiError> => {
  const keyOf = typeof accessKey === "function" ? accessKey : () => accessKey;
  return defineApiClient<BunnyApiError>({
    baseUrl: BUNNY_API_BASE,
    fetchImpl,
    headers: () => ({ AccessKey: keyOf() }),
    parseError: parseBunnyError,
    unreadableError: (label) =>
      errorResult(
        apiFaultText(
          paramFault("unreadable", label, "returned an invalid response"),
        ),
      ),
  });
};

/** The shared site Bunny client. */
export const bunnyClient = bunnyClientFor(
  () => getBunnyApiKey(),
  bunnyDryRunFetch,
);

/** The init of one Bunny call. The POST/PUT calls send a JSON body. The
 * plain GET/DELETE calls carry none. */
export const bunnyInit = (method: string, body?: string): ApiRequestInit =>
  body === undefined
    ? { method }
    : { body, headers: { "Content-Type": "application/json" }, method };

/** Map a client result to the bunny result shape, which reads the error
 * fields directly, not through an `error` wrapper. `success` builds the ok
 * branch from the value. */
const bunnyResult = <T, S>(
  result: Result<T, BunnyApiError>,
  success: (value: T) => S,
): S | BunnyApiError => (result.ok ? success(result.value) : result.error);

/** The ok branch of a read: the parsed body as `data`. */
const withData = <T>(data: T): { ok: true; data: T } => ({ data, ok: true });

/** The ok branch of a call that reads no body. */
const done = (): { ok: true } => ({ ok: true });

/** Map a Bunny client result into a plain message Result. */
export const plainBunnyResult = <T>(
  result: Result<T, BunnyApiError>,
): Result<T> => (result.ok ? result : errorResult(result.error.error));

/** Map a void BunnyApiResult into a plain Result<void>. */
export const bunnyVoidResult = (result: BunnyApiResult): Result<void> =>
  result.ok ? okResult(undefined) : errorResult(result.error);

/** Send one bodyless Bunny API call and return a plain Result<void>. */
export const sendBunny = async (
  client: BunnyClient,
  path: string,
  method: string,
  label: string,
  options?: NotFoundAnswer<undefined>,
): Promise<Result<void>> =>
  plainBunnyResult(await client.send(path, bunnyInit(method), label, options));

/** Delete a Bunny resource, treating an already-missing row (404) as deleted. */
export const deleteBunny = (
  client: BunnyClient,
  path: string,
  label: string,
): Promise<Result<void>> =>
  sendBunny(client, path, "DELETE", label, { notFound: undefined });

/** Walk a 1-indexed paginated Bunny endpoint and return every item. */
export const listBunnyPages = <Answer, Item>(
  client: BunnyClient,
  pagePath: (page: number) => string,
  schema: v.GenericSchema<unknown, Answer>,
  label: string,
  toPage: (answer: Answer) => { hasMore: boolean; items: readonly Item[] },
): Promise<Result<Item[]>> => {
  const found: Item[] = [];
  return iterateUntilAsync<number, Result<Item[]>>(1, async (page) => {
    const listed = plainBunnyResult(
      await client.request(pagePath(page), bunnyInit("GET"), schema, label),
    );
    if (!listed.ok) return { done: true, value: listed };
    const { hasMore, items } = toPage(listed.value);
    // single-assignment-ignore: accumulates paginated Bunny items in O(n)
    found.push(...items);
    return hasMore
      ? { done: false, next: page + 1 }
      : { done: true, value: okResult(found) };
  });
};

/**
 * GET a Bunny API endpoint with AccessKey auth and parse the JSON body, or
 * surface a Bunny API error. Shared by the edge-script, secrets, and DNS reads.
 */
export const bunnyGetJson = async <T>(
  path: string,
  schema: v.GenericSchema<unknown, T>,
  label: string,
  client: BunnyClient = bunnyClient,
): Promise<{ ok: true; data: T } | BunnyApiError> =>
  bunnyResult(await client.request(path, {}, schema, label), withData);

/** One Bunny API call that reads no body: ok, or the Bunny API error. */
export const bunnySend = async (
  path: string,
  method: string,
  label: string,
  body?: string,
  client: BunnyClient = bunnyClient,
): Promise<BunnyApiResult> =>
  bunnyResult(await client.send(path, bunnyInit(method, body), label), done);

/** Report a failed Bunny call and hand the failure straight back — what every
 * step below does when its call does not come back ok. */
export const reported = <T extends { error: string }>(failure: T): T => {
  logError({ code: ErrorCode.CDN_REQUEST, detail: failure.error });
  return failure;
};
