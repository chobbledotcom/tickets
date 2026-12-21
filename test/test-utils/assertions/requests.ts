/** Assertions that send requests or read stored records. */

import { assertExists } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import * as flashForm from "#shared/forms/flash.tsx";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectRedirectWithFlash,
  followRedirectWithFlash,
  parseFlashCookie,
  sessionCookieOf,
} from "#test-utils/assertions/redirect.ts";
import {
  assertJson,
  expectAdminRedirect,
  expectApiError,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { mockRequest } from "#test-utils/request.ts";

export const expectActivityLogShows = async (
  name: string,
  verb: string,
): Promise<void> => {
  const { adminGet } = await import("#test-utils/session.ts");
  const response = await adminGet("/admin/log");
  const body = await response.text();
  expectIncludesAll(body, [name, verb]);
};

const listingActivityLogHasMessage = async (
  listingId: number,
  substring: string,
): Promise<boolean> => {
  const { getListingActivityLog } = await import("#test-utils/activity-log.ts");
  const entries = await getListingActivityLog(listingId);
  return entries.some((entry) => entry.message.includes(substring));
};

type ListingActivityLogCheck = (
  listingId: number,
  substring: string,
) => Promise<void>;

/** Assert whether the listing's activity log holds an entry whose message
 * includes `substring` — one check, specialised below into the "has it" and
 * "has not" forms the tests read with. */
const expectListingActivityLog =
  (present: boolean) =>
  async (listingId: number, substring: string): Promise<void> => {
    expect(await listingActivityLogHasMessage(listingId, substring)).toBe(
      present,
    );
  };

/** Assert the listing's activity log has an entry whose message includes `substring`. */
export const expectListingActivityLogContains: ListingActivityLogCheck =
  expectListingActivityLog(true);

/** Assert the listing's activity log has no entry whose message includes `substring`. */
export const expectListingActivityLogLacks: ListingActivityLogCheck =
  expectListingActivityLog(false);

/** Fetch a listing's CSV export as the given admin, assert 200, return the body. */
export const fetchListingExportCsv = async (
  listingId: number,
  cookie: string,
  query = "",
): Promise<string> => {
  const response = await awaitTestRequest(
    `/admin/listing/${listingId}/export${query}`,
    { cookie },
  );
  expect(response.status).toBe(200);
  return await response.text();
};

/** PUT `{ name: "" }` to a JSON API entity endpoint and assert the standard
 *  422 "name cannot be empty" rejection. The PUT-name-empty validation is
 *  shared by every writable-named admin entity (holidays, groups, listings),
 *  so hoisting the assertion here keeps each api test focused on the
 *  behaviour specific to that resource. */
export const expectRejectsEmptyName = async (path: string): Promise<void> => {
  const { apiRequest } = await import("#test-utils/session.ts");
  await expectApiError(
    apiRequest(path, { body: { name: "" }, method: "PUT" }),
    422,
    "name cannot be empty",
  );
};

/** DELETE a named resource via the admin JSON API with a confirmation and
 *  assert the standard `{ status: "ok" }` 200 response. */
export const assertApiDeleteOk = async (
  url: string,
  confirmationName: string,
): Promise<void> => {
  const { apiRequest } = await import("#test-utils/session.ts");
  await assertJson(
    apiRequest(url, {
      body: { confirm_identifier: confirmationName },
      method: "DELETE",
    }),
    200,
    (body) => {
      expect(body.status).toBe("ok");
    },
  );
};

/** Asserts each listing in `expectations` ended up with exactly `count` raw
 *  attendee rows, and (when given) that the single resulting attendee's
 *  `quantity` matches. This is the "who got booked, and for how many" check
 *  repeated after almost every multi-listing booking POST. */
export const expectAttendeeCounts = async (
  expectations: { count: number; listingId: number; quantity?: number }[],
): Promise<void> => {
  const { getAttendeesRaw } = await import(
    "#test-utils/db-helpers/attendees.ts"
  );
  for (const { count, listingId, quantity } of expectations) {
    const attendees = await getAttendeesRaw(listingId);
    expect(attendees.length).toBe(count);
    if (quantity !== undefined) expect(attendees[0]?.quantity).toBe(quantity);
  }
};

/** A visitor who is not logged in is sent to the login page. For an admin
 * address that the admin surface does not declare: the black-box walk in
 * `test/blackbox/contracts/admin-guards.test.ts` asks every declared one. */
export const testRequiresAuth = (path: string): void => {
  it("redirects to login when not authenticated", async () => {
    expectAdminRedirect(await handleRequest(mockRequest(path)));
  });
};

export const expectAdminLoginSuccess = async (
  response: Response,
): Promise<void> => {
  await expectFlashRedirect("/admin", "Logged in")(response);
  assertExists(sessionCookieOf(response));
};

export const assertFormRedirect = async (
  path: string,
  data: Record<string, string>,
  redirectTo: string,
  flashMessage: string,
): Promise<Response> => {
  const { adminFormPost } = await import("#test-utils/session.ts");
  const { response } = await adminFormPost(path, data);
  // A database reset clears the session, so we cannot follow the redirect.
  expectRedirectWithFlash(redirectTo, flashMessage)(response);
  return response;
};

/** Only use the owner session when the redirect sets no session cookie. */
const defaultFollowCookie = async (): Promise<string> => {
  const { testCookie } = await import("#test-utils/session.ts");
  return testCookie();
};

/** Follow the redirect with the caller's session, the new session or the owner
 * session. Check that the destination shows the flash exactly once. */
const flashRedirectFor =
  (status: 302 | 303) =>
  (location: string, message: unknown, succeeded = true, cookie?: string) =>
  async (response: Response): Promise<Response> => {
    expectRedirectWithFlash(location, message, succeeded, status)(response);

    const followed = await followRedirectWithFlash(
      response,
      handleRequest,
      cookie ??
        sessionCookieOf(response)?.split(";", 1)[0] ??
        (await defaultFollowCookie()),
      status,
    );
    const html = await followed.text();
    const parsed = parseFlashCookie(response);
    const actual = succeeded ? parsed.success : parsed.error;
    expect(actual).toEqual(expect.any(String));
    expect(actual).not.toBe("");
    const banner = String(
      flashForm.Flash(succeeded ? { success: actual } : { error: actual }),
    );
    expect(html.split(banner).length - 1).toBe(1);
    return response;
  };

export const expectFlashRedirect = flashRedirectFor(303);
export const expectGetFlashRedirect = flashRedirectFor(302);
