/** Check flash cookies and follow redirects with a caller-supplied handler. */
import { assertExists, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { getSessionCookieName, parseFlashValue } from "#shared/cookies.ts";
import type { Flash } from "#shared/flash-context.ts";
import { expectRedirect } from "#test-utils/assertions.ts";
import { mockRequest } from "#test-utils/request.ts";

export const FLASH_TEST_ID = "t001";

export const sessionCookieOf = (response: Response): string | undefined =>
  response.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${getSessionCookieName()}=`));

export const expectDatabaseResetRedirect = (response: Response): Response => {
  expectRedirectWithFlash("/setup/", "Database reset")(response);
  const sessionCookie = sessionCookieOf(response);
  assertExists(sessionCookie);
  assertStringIncludes(sessionCookie, "Max-Age=0");
  return response;
};

/** Parse the `flash_*` cookie off a redirect response into its message fields. */
export const parseFlashCookie = (
  response: Pick<Response, "headers">,
): Flash => {
  const cookies = response.headers.getSetCookie();
  const flash = cookies.find((c) => c.startsWith("flash_"));
  assertExists(flash, "Expected a flash cookie");
  const cookiePart = flash.split(";")[0]!;
  const value = cookiePart.split("=").slice(1).join("=");
  return parseFlashValue(value);
};

export const expectFlash = (
  response: Response,
  message: unknown,
  succeeded = true,
): Response => {
  const parsed = parseFlashCookie(response);
  const actual = succeeded ? parsed.success : parsed.error;
  if (message !== undefined) expect(actual).toEqual(message);
  return response;
};

/** A flash message must contain text. */
export const expectFlashMessage =
  (level: "error" | "success") =>
  (response: Response): void => {
    const message = parseFlashCookie(response)[level];
    expect(message).toEqual(expect.any(String));
    expect(message).not.toBe("");
  };
export const expectFlashError = expectFlashMessage("error");
export const expectFlashSuccess = expectFlashMessage("success");

/** Assert a 302 redirect carrying an error flash whose message contains `text`. */
export const expectErrorFlash = (response: Response, text: string): void => {
  expect(response.status).toBe(302);
  expectFlash(response, expect.stringContaining(text), false);
};

export const expectRedirectWithFlash =
  (location: string, message?: unknown, succeeded = true) =>
  (response: Response): Response => {
    const actualLocation = expectRedirect(response);
    const url = new URL(actualLocation, "http://localhost");
    const flashId = url.searchParams.get("flash");
    expect(flashId, actualLocation).not.toBeNull();
    url.searchParams.delete("flash");
    const clean = url.pathname + url.search + url.hash;
    expect(clean).toBe(location);
    expectFlash(response, message, succeeded);
    return response;
  };

export const flashCookieHeader = (
  message: string,
  succeeded = true,
): string => {
  const type = succeeded ? "s" : "e";
  const payload = JSON.stringify({ m: message, t: type });
  return `flash_${FLASH_TEST_ID}=${encodeURIComponent(payload)}`;
};

export const followRedirect = async (
  response: Response,
  handler: (request: Request) => Promise<Response>,
): Promise<Response> => handler(mockRequest(expectRedirect(response)));

export const followRedirectWithFlash = async (
  response: Response,
  handler: (request: Request) => Promise<Response>,
  extraCookie?: string,
): Promise<Response> => {
  const location = expectRedirect(response);
  const setCookies = response.headers.getSetCookie();
  const flashCookie = setCookies
    .map((c) => c.split(";")[0])
    .filter((c) => c?.startsWith("flash_"))
    .join("; ");
  const cookie = [flashCookie, extraCookie].filter(Boolean).join("; ");
  return handler(mockRequest(location, cookie ? { headers: { cookie } } : {}));
};
