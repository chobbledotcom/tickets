/** Shared fakes for the Etsy importer tests. */

import type { AdminApiTransport } from "#shared/admin-api-client.ts";

export type ApiCall = {
  readonly body: unknown;
  readonly method: string;
  readonly path: string;
};

/** An answer that names its own status, for a refusal the test needs. */
export type Routed = { readonly data: unknown; readonly status?: number };

export type Routes = Record<string, (body: unknown) => unknown | Routed>;

const isRouted = (value: unknown): value is Routed =>
  typeof value === "object" && value !== null && "data" in value;

/** An API client stub that answers from `routes` and records every call. The
 *  route key is "METHOD path", without a query string. The stub wraps each
 *  answer in the transport's `{ data }` envelope, so the client validates it
 *  like a real answer. */
export const scriptedTransport = (
  routes: Routes,
): { calls: ApiCall[]; transport: AdminApiTransport } => {
  const calls: ApiCall[] = [];
  const transport: AdminApiTransport = (options) => {
    const key = `${options.method} ${options.path.split("?")[0]}`;
    // single-assignment-ignore: The fake records each call once.
    calls.push({
      body: options.body,
      method: options.method,
      path: options.path,
    });
    const handler = routes[key];
    if (handler === undefined) throw new Error(`Unexpected request: ${key}`);
    const answer = handler(options.body);
    return Promise.resolve(
      isRouted(answer)
        ? { data: answer.data, status: answer.status ?? 200 }
        : { data: answer, status: 200 },
    );
  };
  return { calls, transport };
};

export const callPaths = (calls: readonly ApiCall[]): string[] =>
  calls.map((call) => `${call.method} ${call.path.split("?")[0]}`);

/** The body one call sent, or a refusal when the run never made the call. */
export const callBody = (calls: readonly ApiCall[], key: string): unknown => {
  const call = calls.find(
    (candidate) =>
      `${candidate.method} ${candidate.path.split("?")[0]}` === key,
  );
  if (call === undefined) throw new Error(`No call to ${key}`);
  return call.body;
};

/** An Apify answer body. */
export const answer = (items: unknown, status = 201): Response =>
  new Response(JSON.stringify(items), { status });

/** A fetch that answers one dataset and keeps the request it received. */
export const captureAnswer = (items: unknown) => {
  let sent: { body?: string; url: string } | undefined; // single-assignment-ignore: The fake captures the one request.
  const fetch = (url: string | URL | Request, init?: RequestInit) => {
    sent = { body: String(init?.body), url: String(url) };
    return Promise.resolve(answer(items));
  };
  return {
    fetch: fetch as typeof fetch,
    sent: () => sent,
  };
};
