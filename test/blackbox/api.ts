/**
 * The admin JSON API as another system sees it: an API key, JSON in, JSON out.
 *
 * A black-box test seeds state through this client, so it never writes to the
 * database. Get a key with `openApi` in `seed.ts`.
 */

import { expect } from "@std/expect";
import * as v from "valibot";
import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import type { Target } from "#test/blackbox/driver.ts";

/** What the API answered: the status, and the JSON body (null when empty). */
export interface Answer {
  body: unknown;
  status: number;
}

export interface Api {
  del(path: string, body?: unknown): Promise<Answer>;
  get(path: string): Promise<Answer>;
  post(path: string, body: unknown): Promise<Answer>;
  put(path: string, body: unknown): Promise<Answer>;
  /** The status of one request, whatever the body. A path that no route
   * serves answers with a page, not JSON. */
  statusOf(method: string, path: string, body?: unknown): Promise<number>;
  /** Shared contract transport for `adminApi*` helpers. */
  readonly transport: AdminApiTransport;
}

/** The body of a response as JSON. The API always answers with JSON, so text
 * that does not parse is a failure that names what came back. */
const readBody = (path: string, text: string): unknown => {
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      `The API answered ${path} with text that is not JSON: ${text}`,
    );
  }
};

/** Send one request with `authHeaders`, and give back the response. */
const exchange = (
  target: Target,
  authHeaders: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> => {
  const headers = new Headers({ ...authHeaders, host: "localhost" });
  if (body !== undefined) headers.set("content-type", "application/json");
  return target(
    new Request(`http://localhost${path}`, {
      body: body === undefined ? null : JSON.stringify(body),
      headers,
      method,
    }),
  );
};

/** Send one request with `authHeaders`, and read the answer. */
const send = async (
  target: Target,
  authHeaders: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
): Promise<Answer> => {
  const response = await exchange(target, authHeaders, method, path, body);
  return {
    body: readBody(path, await response.text()),
    status: response.status,
  };
};

/** Build an API client backed by the given authentication headers. */
const apiClient = (
  target: Target,
  authHeaders: Record<string, string>,
): Api => ({
  del: (path, body) => send(target, authHeaders, "DELETE", path, body),
  get: (path) => send(target, authHeaders, "GET", path),
  post: (path, body) => send(target, authHeaders, "POST", path, body),
  put: (path, body) => send(target, authHeaders, "PUT", path, body),
  statusOf: async (method, path, body) =>
    (await exchange(target, authHeaders, method, path, body)).status,
  transport: async ({ body, method, path }) => {
    const { body: data, status } = await send(
      target,
      authHeaders,
      method,
      path,
      body,
    );
    return { data, status };
  },
});

/** A client that sends `key` with every request. */
export const createApi = (target: Target, key: string): Api =>
  apiClient(target, { authorization: `Bearer ${key}` });

/** A client that authenticates with a browser session cookie and optional CSRF
 *  token, matching how the admin UI calls JSON API routes. */
export const createSessionApi = (
  target: Target,
  cookie: string,
  csrfToken?: string,
): Api =>
  apiClient(target, {
    cookie,
    origin: "http://localhost",
    ...(csrfToken === undefined ? {} : { "x-csrf-token": csrfToken }),
  });

/** Assert exact HTTP status and parse the response body against `schema`. */
export const expectJson = <Schema extends v.GenericSchema>(
  answer: Answer,
  status: number,
  schema: Schema,
): v.InferOutput<Schema> => {
  expect(answer.status).toBe(status);
  return v.parse(schema, answer.body);
};

/** Assert an API call failed with `[status, { error }]`. */
export const expectApiError = (
  answer: Answer,
  status: number,
  error: string,
): void => {
  expect([answer.status, answer.body]).toEqual([status, { error }]);
};

/** Assert a confirmed API DELETE returned `[200, { status: "ok" }]`. */
export const expectApiDeleteOk = async (
  api: Api,
  path: string,
  confirm_identifier: string,
): Promise<void> => {
  const answer = await api.del(path, { confirm_identifier });
  expect([answer.status, answer.body]).toEqual([200, { status: "ok" }]);
};
