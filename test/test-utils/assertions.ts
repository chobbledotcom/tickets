/** Checks for values and responses. No app, session or database imports. */
import { assert, assertExists, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { rejectedError } from "#test-utils/errors.ts";
import { escapeForRegex } from "#test-utils/regex.ts";

/** Assert every substring appears in the text; returns the text for further
 *  checks. The positive half of {@link expectHtml}, for callers that already
 *  hold the body text rather than a `Response`. */
export const expectIncludesAll = (
  text: string,
  substrings: string[],
): string => {
  for (const s of substrings) assertStringIncludes(text, s);
  return text;
};

/** The one form control tag on a page with the given name — input, textarea,
 * or select — so a test can check the exact attributes a form serves
 * (default, bounds, required). */
export const inputNamed = (html: string, name: string): string => {
  // The lookahead keeps a longer tag like input-widget out, the whitespace
  // before name= keeps a longer attribute like data-name out, and escaping
  // keeps regex characters in a name literal.
  const tag = html.match(
    new RegExp(
      `<(?:input|textarea|select)(?=\\s)[^>]*\\sname="${escapeForRegex(name)}"[^>]*>`,
    ),
  )?.[0];
  if (!tag) throw new Error(`No control named ${name} on the page`);
  return tag;
};

export const expectHtmlResponse = async (
  response: Response,
  status: number,
  ...substrings: string[]
): Promise<string> => expectHtml(response, { contains: substrings, status });

/** Return the complete table row containing the given text. */
export const tableRowContaining = (html: string, text: string): string => {
  for (
    let start = html.indexOf("<tr");
    start >= 0;
    start = html.indexOf("<tr", start + 1)
  ) {
    const end = html.indexOf("</tr>", start);
    if (end === -1) break;
    const row = html.slice(start, end + 5);
    if (row.includes(text)) return row;
  }
  throw new Error(`No table row containing "${text}" found`);
};

/** Assert an HTTP response's body HTML. Works with any request method —
 *  `adminGet`, `handleRequest(mockRequest(...))`, direct handler calls —
 *  because it takes the `Response` itself. Supports optional status check,
 *  positive (`contains`) and negative (`notContains`) substring assertions. */
export const expectHtml = async (
  response: Response,
  opts: {
    status?: number | undefined;
    contains?: string[] | undefined;
    notContains?: string[] | undefined;
  } = {},
): Promise<string> => {
  if (opts.status !== undefined) expect(response.status).toBe(opts.status);
  const html = await response.text();
  expectIncludesAll(html, opts.contains ?? []);
  for (const s of opts.notContains ?? []) assert(!html.includes(s));
  return html;
};

// A booking's quantity cell only proves the bookings summary is right if it
// sits in the same table row as its listing link — otherwise swapping two
// bookings' quantities would still pass. The tempered `(?!</tr>)` keeps the
// match inside one <tr>.
export const expectListingRowQuantity = (
  html: string,
  listingId: number,
  quantity: number,
): void => {
  expect(html).toMatch(
    new RegExp(
      `/admin/listing/${listingId}"(?:(?!</tr>)[\\s\\S])*?<td class="col-quantity">${quantity}</td>`,
    ),
  );
};

/** Assert that HTML content is properly escaped — `<script>` shows as
 *  `&lt;script&gt;`. */
export const expectHtmlEscaped = (html: string): void => {
  assert(!html.includes("<script>"));
  assertStringIncludes(html, "&lt;script&gt;");
};

/** Visible text labels of every `<option>` inside the `<select
 *  aria-label="…">` dropdown, in document order. Includes disabled and prompt
 *  options, so callers see exactly what the user sees — e.g. the "Select a
 *  date" clear option the date picker splices in between past and future
 *  dates. */
export const selectOptionLabels = (
  html: string,
  ariaLabel: string,
): (string | undefined)[] => {
  const inner = html.match(
    new RegExp(
      `<select[^>]*aria-label="${escapeForRegex(ariaLabel)}"[^>]*>([\\s\\S]*?)<\\/select>`,
    ),
  )![1]!;
  return [...inner.matchAll(/<option[^>]*>([^<]+)</g)].map((m) => m[1]);
};

/** The rendered attendee-editor line index for a listing's row (its FIRST
 * line, or the line on `packageGroupId`'s path), scraped from the form's
 * hidden `lineListing<i>` / `linePackage<i>` inputs. Null when the
 * listing has no rendered line on that path. */
export const attendeeLineIndex = (
  html: string,
  listingId: number,
  packageGroupId = 0,
): string | null => {
  const listingFields = html.matchAll(
    /name="lineListing(\d+)"[^>]*value="(\d+)"/g,
  );
  for (const match of listingFields) {
    if (Number(match[2]) !== listingId) continue;
    const index = match[1]!;
    const packageField = new RegExp(
      `name="linePackage${index}"[^>]*value="(\\d+)"`,
    ).exec(html);
    const lineGroup = packageField ? Number(packageField[1]) : 0;
    if (lineGroup === packageGroupId) return index;
  }
  return null;
};

/** Assert a payment-failure response reads as the buyer's named refusal and
 *  carries no staff detail — the guard the payment-failure viewer tests
 *  share. The message names the branch's own buyer copy. */
export const expectBuyerRefusalWithoutStaffPanel = async (
  response: Response,
  message: string,
): Promise<void> => {
  const page = await response.text();
  assertStringIncludes(page, message);
  assert(!page.includes("Staff diagnostics"));
};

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
  status = 400,
): Promise<void> => {
  expect(response.status).toBe(status);
  expect(await response.text()).toContain(message);
};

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

const apiErrorMatching =
  (check: (error: string, expected: string) => void) =>
  (
    request: Promise<Response>,
    status: number,
    expected: string,
  ): Promise<unknown> =>
    assertApiError(request, status, (error) => check(error, expected));

/** Assert the JSON API refuses this request with a status and one error
 *  text. */
export const expectApiError = apiErrorMatching((error, message) =>
  expect(error).toBe(message),
);

/** Assert the JSON API refuses this request with `status`, and that its
 *  error holds `fragment`. */
export const expectApiErrorIncludes = apiErrorMatching(assertStringIncludes);

/** Await `promise` expecting it to reject, and return the thrown error's
 *  message string. Useful when you need to assert on a substring of the
 *  message (Deno's `rejects.toThrow` doesn't return the message). */
export const rejectionMessage = async (
  promise: Promise<unknown>,
): Promise<string> => (await rejectedError(promise)).message;

export const matchGroup = (text: string, pattern: RegExp, group = 1): string =>
  text.match(pattern)![group]!;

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

const redirectStatus =
  (status: 302 | 303) =>
  (response: Response, ...patterns: (string | RegExp)[]): string => {
    expect(response.status).toBe(status);
    const location = getHeader(response, "location");
    for (const p of patterns) {
      if (typeof p === "string") {
        assertStringIncludes(location, p);
      } else {
        expect(location).toMatch(p);
      }
    }
    return location;
  };

export const expectRedirect = redirectStatus(302);
export const expectSeeOther = redirectStatus(303);

export const expectAdminRedirect = (response: Response): string =>
  expectRedirect(response, "/admin");

/** A successful public booking redirects to the reserved/thank-you page
 * carrying one or more attendee tokens in the query string. */
export const expectReservedRedirectWithTokens = (response: Response): void => {
  expectSeeOther(response, /^\/ticket\/reserved\?tokens=.+$/);
};

/** The exact `form` search param of a redirect's Location (the flash anchor
 * targeting a specific CsrfForm), or null when absent. Parsed rather than
 * substring-matched so a wrong-but-prefixed form id (settings-square vs
 * settings-square-webhook) can't pass. */
export const redirectFormId = (response: Response): string | null =>
  new URL(getHeader(response, "location"), "http://localhost").searchParams.get(
    "form",
  );

export const expectCheckoutRedirect = (response: Response): string =>
  expectSeeOther(response, /^https:\/\//);

export const getHeader = (response: Response, name: string): string =>
  response.headers.get(name)!;

/** Assert `items` holds exactly one element and return it. */
export const expectSingle = <T>(items: readonly T[]): T => {
  expect(items).toHaveLength(1);
  return items[0]!;
};
