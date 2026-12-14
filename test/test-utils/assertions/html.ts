/** Page checks that need the app or its image data. */
import { expect } from "@std/expect";
import { once } from "#fp";
import { BROKEN_IMAGE_PNG } from "#shared/images/broken.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectHtml,
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";

export const assertAdminHtml = async (
  path: string,
  ...substrings: string[]
): Promise<string> => {
  const { adminGet } = await import("#test-utils/session.ts");
  const response = await adminGet(path);
  return expectHtml(response, { contains: substrings, status: 200 });
};

/**
 * "Render once, assert many": for a suite that makes many assertions about one
 * admin page rendered from the standard fixture, this returns an assert
 * function shaped like {@link assertAdminHtml} minus the path — but the page
 * is fetched a single time, on the first call, and the same HTML serves every
 * later assertion. A 40-test suite that would otherwise re-render an identical
 * page 40 times (each render on a fresh per-test database) does the work once.
 *
 * Only for assertions against the page's DEFAULT state: a test that changes
 * settings, env, or fixture data to alter the page must fetch its own copy
 * (e.g. via {@link assertAdminHtml}) so it never reads the stale snapshot.
 * Call with no substrings to just get the cached HTML.
 */
export const cachedAdminPage = (
  path: string,
): ((...substrings: string[]) => Promise<string>) => {
  const load = once(async (): Promise<string> => {
    const { adminGet } = await import("#test-utils/session.ts");
    return expectHtml(await adminGet(path), { status: 200 });
  });
  return async (...substrings: string[]): Promise<string> =>
    expectIncludesAll(await load(), substrings);
};

export const assertAdminHtmlWithCookie = async (
  path: string,
  cookie: string,
  ...substrings: string[]
): Promise<string> => {
  const response = await awaitTestRequest(path, { cookie });
  return expectHtmlResponse(response, 200, ...substrings);
};

export const assertPublicHtml = async (
  path: string,
  ...substrings: string[]
): Promise<string> => {
  const response = await awaitTestRequest(path);
  return expectHtmlResponse(response, 200, ...substrings);
};

/** Assert a response is the uncached red-pixel fallback for a broken image. */
export const expectBrokenImageResponse = async (
  response: Response,
): Promise<void> => {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(
    BROKEN_IMAGE_PNG,
  );
};
