/**
 * Fetch wrapper that reads or cancels the response body before the caller gets
 * the result, preventing unclosed response stream leaks.
 */

import { extendedBy, mapNotNullish } from "#fp";
import { formattedError } from "#shared/named-error.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { errorResult, type Result } from "#shared/result.ts";
import { collectStreamBytes } from "#shared/stream-chunks.ts";
import { countExternalSubrequest } from "#shared/subrequest-budget.ts";

/** A fetch result whose body has already been read to a string. */
export type FetchResult = {
  status: number;
  ok: boolean;
  text: string;
  headers: Headers;
};

export class ResponseBodyTooLargeError extends formattedError(
  "ResponseBodyTooLargeError",
  (maximumBytes: number) => `Response body exceeds ${maximumBytes} bytes`,
) {}

const responseText = async (
  response: Response,
  maximumBytes?: number,
): Promise<string> => {
  if (maximumBytes === undefined) return await response.text();
  if (!response.body) return "";
  const bytes = await collectStreamBytes(response.body, {
    maxBytes: maximumBytes,
    onExceeded: () => new ResponseBodyTooLargeError(maximumBytes),
  });
  return new TextDecoder().decode(bytes);
};

/**
 * Headers for a JSON API request: the given auth header(s) plus a JSON
 * content type. Each API client supplies its own auth scheme (a bearer token,
 * an access key, …). This keeps the JSON content-type in one place.
 */
export const jsonHeaders: (
  auth: Record<string, string>,
) => Record<string, string> = extendedBy({
  "Content-Type": "application/json",
});

/** A non-empty string, or null when the value is anything else. */
const nonEmptyString = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

/** One error entry's message: the entry itself when it is a string, or its
 * `message` field. */
const entryMessage = (entry: unknown): string | null =>
  entry !== null && typeof entry === "object" && "message" in entry
    ? nonEmptyString(entry.message)
    : nonEmptyString(entry);

/** The message at one candidate key: the string itself, or the joined
 * messages when the key holds an array of error entries (SendGrid's
 * `errors` shape). */
const keyMessage = (value: unknown): string | null => {
  if (!Array.isArray(value)) return nonEmptyString(value);
  const messages = mapNotNullish(entryMessage)(value);
  return messages.length > 0 ? messages.join("; ") : null;
};

/**
 * Pull the human-readable message out of an API error response body.
 * Tries each key in `keys` (default: ["message", "error"]) in order.
 * Returns the raw text when the body is not JSON or no key matches.
 */
export const apiErrorMessage = (
  text: string,
  keys: string[] = ["message", "error"],
): string => {
  const json = parseJsonOrNull(text) as Record<string, unknown> | null;
  if (json === null) return text;
  return mapNotNullish((key: string) => keyMessage(json[key]))(keys)[0] ?? text;
};

/**
 * Parse a JSON error response into a structured error.
 * Tries each key in `keys` (default: ["message", "error"]) in order.
 */
export const parseApiError = (
  response: { status: number; text: string },
  label: string,
  keys?: string[],
): Result<never> & { ok: false } =>
  errorResult(
    apiFaultText(
      paramFault(
        "failure",
        label,
        `failed (${response.status}): ${apiErrorMessage(response.text, keys)}`,
      ),
    ),
  );

/** Eagerly read a raw Response into the shared FetchResult shape, preventing
 * resource leaks. Shared by `fetchText` and a caller that counts its own
 * subrequest (the storage listing). */
export const readFetchResult = async (
  response: Response,
  maximumResponseBytes?: number,
): Promise<FetchResult> => {
  const text = await responseText(response, maximumResponseBytes);
  return {
    headers: response.headers,
    ok: response.ok,
    status: response.status,
    text,
  };
};

const fetchResponse = (url: string, init?: RequestInit): Promise<Response> => {
  countExternalSubrequest(`fetch ${new URL(url).origin}`);
  return fetch(url, init);
};

/** A successful status alone confirms the action. Only errors need a body. */
export const fetchErrorText = async (
  url: string,
  init: RequestInit,
): Promise<FetchResult> => {
  const response = await fetchResponse(url, init);
  if (!response.ok) return readFetchResult(response);
  try {
    await response.body?.cancel();
  } catch {
    // A broken stream cannot undo a confirmed action.
  }
  return {
    headers: response.headers,
    ok: true,
    status: response.status,
    text: "",
  };
};

/** Fetch a URL and eagerly read the response body, preventing resource leaks. */
export const fetchText = async (
  url: string,
  init?: RequestInit,
  maximumResponseBytes?: number,
): Promise<FetchResult> =>
  readFetchResult(await fetchResponse(url, init), maximumResponseBytes);
