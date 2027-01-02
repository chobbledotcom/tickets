import { notFoundResponse } from "#features/http/response.ts";
import { pageGuardRun } from "#features/http/route-gates.ts";
import type { ResponseHandler } from "#shared/response/steps.ts";

/** Gate a request by its route's declaration and load the data its handler
 * needs. The audience is written once, in the admin surface. */
export const withPageData =
  <T>(pattern: string, load: (request: Request) => Promise<T>) =>
  (request: Request, handle: ResponseHandler<[data: T]>): Promise<Response> =>
    pageGuardRun(pattern, request, async () => handle(await load(request)));

/**
 * Gate a request by its route's declaration, look a value up, and 404 when it
 * is absent. Otherwise hand the found value to `whenFound`.
 * Both the built-sites (`:id` → site) and ledger routes share this
 * "authenticate → look up or 404 → respond" shape.
 */
export const pageFoundOr404 = <T>(
  pattern: string,
  request: Request,
  find: () => Promise<T | null>,
  whenFound: ResponseHandler<[found: T]>,
): Promise<Response> =>
  withPageData(pattern, find)(request, (found) =>
    found === null ? notFoundResponse() : whenFound(found),
  );
