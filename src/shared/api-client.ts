/**
 * One factory for every outbound JSON API client in the app.
 *
 * Each module that talks to an external API used to re-implement the same
 * five steps. The steps are the base URL, the auth header, the status check,
 * the error parse, and the JSON read. This factory owns all five. A client
 * supplies the base URL and its auth headers. A request supplies a valibot
 * schema for the body it expects back. The shared machinery validates the
 * answer into a `Result`.
 */

import { type GenericSchema, safeParse } from "valibot";
import { type FetchResult, fetchText, parseApiError } from "#shared/fetch.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

/** How a client fetches one URL. The default is `fetchText`. A client that
 * answers from a site-build dry run, or follows safe redirects, substitutes
 * its own step. The init is built lazily: a dry-run fetch can answer a canned
 * body without reading the auth headers. A dry run has no Bunny key set. */
export type ApiClientFetch = (
  url: string,
  buildInit: () => RequestInit,
) => Promise<FetchResult>;

/** The default fetch step: build the init and hand it to `fetchText`. */
const defaultFetch: ApiClientFetch = (url, buildInit) =>
  fetchText(url, buildInit());

/** The init one request carries. Headers stay a plain record, so the factory
 * can merge the client's auth headers under the caller's own headers. A
 * `Headers` instance defeats that merge, so the record type rejects one. */
export type ApiRequestInit = Omit<RequestInit, "headers"> & {
  headers?: Record<string, string>;
};

/** Why an ok answer's body cannot be read: the text is not JSON, or the JSON
 * document fails its schema. */
export type BodyFault = "torn" | "schema";

/** The words each body fault puts after "<label> returned". */
const BODY_FAULT_TEXT: Record<BodyFault, string> = {
  schema: "an invalid response",
  torn: "invalid JSON",
};

/** The unreadable-body error that names the fault, for a client whose callers
 * tell torn JSON apart from a document that fails its schema. */
export const faultNamingError = (label: string, fault: BodyFault): string =>
  `${label} returned ${BODY_FAULT_TEXT[fault]}`;

/** The shared request steps, configured for one API. A client whose errors
 * are the shared message string can leave both error parsers off. A client
 * with its own error shape must supply both, so a half-configured factory
 * cannot report a bare string where its error type promises more. */
export type ApiClientConfig<E = string> = {
  /** The URL every path is joined onto. */
  baseUrl: string;
  /** The auth headers every request carries. The caller's own headers win. */
  headers: () => Record<string, string>;
  /** The error-body keys the shared status-and-message parse tries, in order.
   * The keys are ignored when `parseError` is given. */
  errorKeys?: string[];
  /** How a non-ok answer becomes the error branch. Defaults to the shared
   * status-and-message parse. */
  parseError?: (response: FetchResult, label: string) => E;
  /** How a body that is not readable JSON, or fails its schema, becomes the
   * error branch. Defaults to the shared "returned an invalid response"
   * message for both faults. */
  unreadableError?: (label: string, fault: BodyFault) => E;
  /** The fetch step. Defaults to `fetchText`. */
  fetchImpl?: ApiClientFetch;
} & ([E] extends [string]
  ? Record<never, never>
  : {
      parseError: (response: FetchResult, label: string) => E;
      unreadableError: (label: string, fault: BodyFault) => E;
    });

/** The value a 404 answers in place of an error. Use it where a missing
 * record is a normal outcome, such as no matches or no such database. */
export type NotFoundAnswer<N> = { notFound: N };

/** The last arguments of every status-checked call: the label for failures,
 * and the optional `notFound` answer. */
type CheckTail<N> = [label: string, options?: NotFoundAnswer<N>];

/** What a status-checked call answers: the value, the `notFound` answer, or
 * the error. */
type Checked<T, N, E> = Promise<Result<T | N, E>>;

/** One status-checked call: a path, an init, a label for failures, and an
 * optional `notFound` answer. The shared shape of `fetch` (whole answer) and
 * `send` (no body read). With a `notFound` answer, a 404 is a success that
 * carries that value. */
export type CheckedRequest<E, T> = <N = never>(
  path: string,
  init: ApiRequestInit,
  ...tail: CheckTail<N>
) => Checked<T, N, E>;

/** One configured client: the shared request, send, read, and raw steps. */
export type ApiClient<E = string> = {
  /** Fetch one URL with the client's base and headers, no status handling. */
  raw: (path: string, init?: ApiRequestInit) => Promise<FetchResult>;
  /** Ask once, check the status, and hand back the whole answer. A call that
   * reads its own body (a raw text token, a non-JSON answer) starts here. */
  fetch: CheckedRequest<E, FetchResult>;
  /** Ask once, check the status, and read no body. */
  send: CheckedRequest<E, void>;
  /** Validate an answer's JSON body through a schema. A caller that must
   * tell a refused call from an unreadable answer reads after `fetch`. */
  read: <T>(
    response: FetchResult,
    schema: GenericSchema<unknown, T>,
    label: string,
  ) => Result<T, E>;
  /** Ask once, check the status, and validate the JSON body through a schema. */
  request: <T, N = never>(
    path: string,
    init: ApiRequestInit,
    schema: GenericSchema<unknown, T>,
    ...tail: CheckTail<N>
  ) => Checked<T, N, E>;
};

/** The default error parse: the shared status-and-message text. */
const defaultParseError = (
  response: FetchResult,
  label: string,
  errorKeys: string[] | undefined,
): string => parseApiError(response, label, errorKeys).error;

/** The shared JSON read: one parsed body, or undefined when the text is torn.
 * JSON.parse never produces undefined for a real document, so undefined can
 * only mean torn text — a body of `null` still reads as null. */
const jsonBodyOrUndefined = (text: string): unknown | undefined => {
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
};

/** A body the client cannot read: a torn JSON document, or a valid document
 * that fails its schema. Named after the label the request carried, the way
 * every API client in the app names its failures. */
const defaultUnreadableError = (label: string): string =>
  `${label} returned an invalid response`;

/**
 * Build one API client. The returned methods handle the base URL, the auth
 * headers, the status check, the error parse, and the JSON parse. A request
 * only supplies the path, the init, the schema, and a label for failures.
 */
export const defineApiClient = <E = string>(
  config: ApiClientConfig<E>,
): ApiClient<E> => {
  // The config type pins both parsers whenever E is not the shared message
  // string, so these defaults only run for the string error shape.
  const parseError: (response: FetchResult, label: string) => E =
    config.parseError ??
    ((response, label) =>
      defaultParseError(response, label, config.errorKeys) as E);
  const unreadableError: (label: string, fault: BodyFault) => E =
    config.unreadableError ?? ((label) => defaultUnreadableError(label) as E);
  const fetchImpl = config.fetchImpl ?? defaultFetch;

  const raw = (path: string, init: ApiRequestInit = {}): Promise<FetchResult> =>
    fetchImpl(`${config.baseUrl}${path}`, () => ({
      ...init,
      headers: {
        ...config.headers(),
        ...init.headers,
      },
    }));

  /** Build one status-checked call. An ok answer goes to `onOk`. A 404 gives
   * the `notFound` value when the caller supplies one. Any other answer gives
   * the parsed error. */
  const checked =
    <T>(onOk: (response: FetchResult) => Result<T, E>): CheckedRequest<E, T> =>
    async (path, init, label, options) => {
      const response = await raw(path, init);
      if (response.ok) return onOk(response);
      if (options !== undefined && response.status === 404) {
        return okResult(options.notFound);
      }
      return errorResult(parseError(response, label));
    };

  const read: ApiClient<E>["read"] = (response, schema, label) => {
    const parsed = jsonBodyOrUndefined(response.text);
    if (parsed === undefined) {
      return errorResult(unreadableError(label, "torn"));
    }
    const validated = safeParse(schema, parsed);
    return validated.success
      ? okResult(validated.output)
      : errorResult(unreadableError(label, "schema"));
  };

  const client: ApiClient<E> = {
    fetch: checked(okResult),
    raw,
    read,
    request: (path, init, schema, ...tail) =>
      checked((response) => read(response, schema, tail[0]))(
        path,
        init,
        ...tail,
      ),
    send: checked(() => okResult(undefined)),
  };
  return client;
};
