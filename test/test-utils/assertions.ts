/**
 * Shared response and result assertions. The redirect/flash helpers live in
 * `assertions/redirect.ts` and the page-body helpers in `assertions/html.ts`;
 * both re-exported here so tests keep one import path.
 *
 * `session.ts` and the DB query modules are imported on first call, never
 * statically: a static import would load them into every test file that
 * imports this module.
 */

import { assert, assertExists, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { awaitTestRequest, mockRequest } from "#test-utils/mocks.ts";
import { expectIncludesAll } from "./assertions/html.ts";
import { expectAdminRedirect } from "./assertions/redirect.ts";

export * from "./assertions/html.ts";
export * from "./assertions/redirect.ts";

export const expectStatus =
  (status: number) =>
  (response: Response): Response => {
    expect(response.status).toBe(status);
    return response;
  };

/** Assert a refused form answered with the given status and page message. */
export const expectFormErrorPage = async (
  response: Response,
  message: string,
): Promise<void> => {
  expect(response.status).toBe(400);
  expect(await response.text()).toContain(message);
};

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

export const expectTestAttendeeCsvColumns = (
  row: string | undefined,
  quantity = 1,
): void => {
  assertExists(row);
  expectIncludesAll(row, ["John Doe", "john@example.com", `,${quantity},`]);
};

/** Asserts a response is a 200 CSV download with the standard
 *  Content-Disposition: attachment header, whose filename contains
 *  `filenameFragment` — the shared header contract behind every CSV export
 *  route (listing exports, calendar exports, etc). */
export const expectCsvDownloadHeaders = (
  response: Response,
  filenameFragment: string,
): void => {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
  const disposition = response.headers.get("content-disposition");
  assertExists(disposition);
  expectIncludesAll(disposition, ["attachment", filenameFragment]);
};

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

export const expectJsonResponse =
  <
    // biome-ignore lint/suspicious/noExplicitAny: untyped JSON response helper default across existing tests
    T = any,
  >(
    status: number,
    assertions?: (body: T) => void,
  ) =>
  async (response: Response): Promise<T> => {
    expect(response.status).toBe(status);
    const body = (await response.json()) as T;
    assertions?.(body);
    return body;
  };

export const assertJson = async <
  // biome-ignore lint/suspicious/noExplicitAny: untyped JSON response helper default across existing tests
  T = any,
>(
  request: Promise<Response>,
  status: number,
  assertions?: (body: T) => void,
): Promise<T> => {
  const response = await request;
  return expectJsonResponse<T>(status, assertions)(response);
};

/** Assert the JSON API refuses this request with `status`, running `check`
 *  on the returned error string. */
export const assertApiError = (
  request: Promise<Response>,
  status: number,
  check: (error: string) => void,
): Promise<unknown> =>
  assertJson<{ error: string }>(request, status, (body) => check(body.error));

/** Assert the JSON API refuses this request with a status and one error
 *  text. */
export const expectApiError = (
  request: Promise<Response>,
  status: number,
  message: string,
): Promise<unknown> =>
  assertApiError(request, status, (error) => expect(error).toBe(message));

/** PUT `{ name: "" }` to a JSON API entity endpoint and assert the standard
 *  400 "name cannot be empty" rejection. The PUT-name-empty validation is
 *  shared by every writable-named admin entity (holidays, groups, listings),
 *  so hoisting the assertion here keeps each api test focused on the
 *  behaviour specific to that resource. */
export const expectRejectsEmptyName = async (path: string): Promise<void> => {
  const { apiRequest } = await import("#test-utils/session.ts");
  await assertJson(
    apiRequest(path, { body: { name: "" }, method: "PUT" }),
    400,
    (body) => {
      expect(body.error).toBe("name cannot be empty");
    },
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

/** Await `promise` expecting it to reject, and return the thrown error's
 *  message string. Useful when you need to assert on a substring of the
 *  message (Deno's `rejects.toThrow` doesn't return the message). */
export const rejectionMessage = async (
  promise: Promise<unknown>,
): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    return (error as Error).message;
  }
  return "";
};

export const matchGroup = (text: string, pattern: RegExp, group = 1): string =>
  text.match(pattern)![group]!;

/** A visitor who is not logged in is sent to the login page. For an admin
 * address that the admin surface does not declare: the black-box walk in
 * `test/blackbox/admin-guards.test.ts` asks every declared one. */
export const testRequiresAuth = (path: string): void => {
  it("redirects to login when not authenticated", async () => {
    expectAdminRedirect(await handleRequest(mockRequest(path)));
  });
};

/** Assert each stored column value is an `enc:` ciphertext envelope (encrypted
 * at rest, never plaintext). */
export const expectEncryptedAtRest = (
  ...values: Array<string | undefined>
): void => {
  for (const value of values) {
    expect(value?.startsWith("enc:")).toBe(true);
  }
};

/** Assert a 200 preview response renders a reference the image library cannot
 * answer as the reference's name as plain text, with no picture to load. */
export const expectAltTextPreview = async (
  response: Response,
  name: string,
): Promise<void> => {
  expect(response.status).toBe(200);
  const body = await response.text();
  assert(!body.includes("<img"));
  assertStringIncludes(body, `<p>${name}</p>`);
};
