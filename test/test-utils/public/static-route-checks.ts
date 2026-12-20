import { expect } from "@std/expect";
import { handleRequest } from "#routes";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { mockRequest } from "#test-utils/request.ts";

/**
 * Every small static-file route (favicon.ico, style.css, admin.js, the embed
 * bundles, ...) shares the same three-part contract: a GET returns 200 with a
 * fixed content-type (and the caller can poke at the body), a non-GET request
 * returns 405, and a successful response carries a one-year immutable cache header.
 * These three curried checks are the shared shape behind
 * `static-assets.test.ts` and `embed-bundles.test.ts` — the varying bits
 * (path, content-type, body check) are the sole arguments. robots.txt serves
 * from the site's state and carries its own shorter cache, so its tests stand
 * beside these.
 */
export const expectStaticFile = async (
  path: string,
  contentType: string,
  checkBody?: (body: string) => void,
): Promise<void> => {
  const response = await handleRequest(mockRequest(path));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(contentType);
  if (checkBody) checkBody(await response.text());
};

export const expectLongCacheHeaders = async (path: string): Promise<void> => {
  const response = await handleRequest(mockRequest(path));
  expect(response.headers.get("cache-control")).toBe(
    "public, max-age=31536000, immutable",
  );
};

export const expect405ForNonGetStatic = async (path: string): Promise<void> => {
  const response = await awaitTestRequest(path, { data: {}, method: "POST" });
  expect(response.status).toBe(405);
  expect(response.headers.get("allow")).toBe("GET");
};
