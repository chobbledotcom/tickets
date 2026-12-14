import { expect } from "@std/expect";
import { handleRequest } from "#routes";
import { signCsrfToken } from "#shared/csrf.ts";
import { requireValue } from "#shared/required-value.ts";
import { awaitTestRequest, testPageHtml } from "#test-utils/app-request.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { mockFormRequest, mockTicketFormRequest } from "#test-utils/request.ts";

export const extractCsrfToken = (html: string): string | null =>
  extractInputValue(html, "csrfToken");

export const extractInputValue = (
  html: string,
  name: string,
): string | null => {
  const tags = Array.from(html.matchAll(/<input\b[^>]*>/gi), (m) => m[0]);
  const needle = `name="${name}"`;
  const tag = tags.find((t) => t.includes(needle));
  return tag?.match(/\bvalue="([^"]*)"/)?.[1] ?? null;
};

export const hasInputWithValue = (
  html: string,
  name: string,
  value: string,
): boolean => extractInputValue(html, name) === value;

export const inputTagWithValue = (
  html: string,
  value: string,
  name?: string,
): string =>
  requireValue(
    Array.from(html.matchAll(/<input\b[^>]*>/g), (m) => m[0]).find(
      (tag) =>
        tag.includes(`value="${value}"`) &&
        (name === undefined || tag.includes(`name="${name}"`)),
    ),
    `No input tag with value "${value}"`,
  );

export const hasCheckedInput = (
  html: string,
  name: string,
  value: string,
): boolean => {
  const tags = Array.from(html.matchAll(/<input\b[^>]*>/gi), (m) => m[0]);
  const needle = `name="${name}"`;
  return tags.some(
    (t) =>
      t.includes(needle) &&
      t.includes(`value="${value}"`) &&
      /\bchecked(?=[\s/>])/.test(t),
  );
};

export const hasSelectedOption = (html: string, value: string): boolean => {
  const tags = Array.from(html.matchAll(/<option\b[^>]*>/gi), (m) => m[0]);
  return tags.some(
    (t) => t.includes(`value="${value}"`) && /\bselected(?=[\s/>])/.test(t),
  );
};

export const requireJoinCsrfToken = (html: string): string =>
  requireValue(
    extractCsrfToken(html),
    "Failed to get CSRF token for join flow",
  );

export const csrfTokenOrSignedFallback = async (
  html: string,
): Promise<string> => extractCsrfToken(html) ?? (await signCsrfToken());

/** GETs a page and returns its rendered HTML plus its signed CSRF token. This
 *  is the shared first half of any test that must inspect the page —
 *  checking rendered content, a sold-out label, an iframe flag — before
 *  submitting a form, rather than going straight through
 *  `submitMultiTicketForm`. */
export const getPageWithCsrf = async (
  path: string,
): Promise<{ csrfToken: string; html: string }> => {
  const html = await testPageHtml(path);
  const csrfToken = requireValue(
    extractCsrfToken(html),
    `Failed to get CSRF token from ${path}`,
  );
  return { csrfToken, html };
};

export const submitJoinForm = async (
  inviteCode: string,
  data: { password: string; passwordConfirm: string },
): Promise<Response> => {
  const joinPath = `/join/${inviteCode}`;
  const joinCsrf = requireJoinCsrfToken(await testPageHtml(joinPath));
  return awaitTestRequest(joinPath, {
    data: { ...data, csrfToken: joinCsrf },
  });
};

/** GET the booking page for `slug`, then POST its form back carrying the token
 *  that page rendered. Single listings, joint pages, and packages all book
 *  this way; only a single listing's page names a quantity field to line the
 *  fields up with. */
export const submitTicketForm = async (
  slug: string,
  data: Record<string, string>,
): Promise<Response> => {
  const html = await testPageHtml(`/ticket/${slug}`);
  const csrfToken = await csrfTokenOrSignedFallback(html);
  const normalizedData = normalizeSingleListingFields(data, html);
  return handleRequest(mockTicketFormRequest(slug, normalizedData, csrfToken));
};

/** POSTs a ticket form carrying no CSRF token at all and asserts the
 *  standard "Invalid or expired form" rejection — the shared missing-CSRF
 *  check behind single- and multi-listing ticket routes alike. */
export const expectMissingCsrfRejected = async (
  path: string,
  data: Record<string, string>,
): Promise<Response> => {
  const response = await awaitTestRequest(path, { data });
  expect(response.status).toBe(302);
  expectFlash(
    response,
    expect.stringContaining("Invalid or expired form"),
    false,
  );
  return response;
};

export const submitMultiTicketForm = async (
  slug: string,
  data: Record<string, string>,
): Promise<Response> => {
  const path = `/ticket/${slug}`;
  const { csrfToken } = await getPageWithCsrf(path);
  return awaitTestRequest(path, {
    cookie: `csrf_token=${csrfToken}`,
    data: { ...data, csrfToken },
  });
};

/** GET the booking page for `pageSlug` to mint a CSRF token, then POST the
 *  given inputs to `/calculate/<postSlug>` exactly as the running total
 *  would. */
export const postRunningTotal = async (
  pageSlug: string,
  postSlug: string,
  data: Record<string, string>,
): Promise<Response> => {
  const { csrfToken } = await getPageWithCsrf(`/ticket/${pageSlug}`);
  return handleRequest(
    mockFormRequest(`/calculate/${postSlug}`, {
      ...data,
      csrfToken,
    }),
  );
};

/** Quote a single-slug booking page and return just its summary HTML. */
export const quoteTicketHtml = async (
  slug: string,
  data: Record<string, string>,
): Promise<string> => {
  const response = await postRunningTotal(slug, slug, data);
  return response.text();
};

/** Submits the joint ticket form as "John Doe", booking `quantity1` of
 *  listing1 and `quantity2` of listing2 — the generic two-listing booking
 *  shape reused by almost every multi-listing test scenario that doesn't
 *  care about the buyer's identity, only about what happens to the two
 *  listings and their quantities. */
export const bookTwoListings = (
  slug: string,
  listing1Id: number,
  quantity1: string,
  listing2Id: number,
  quantity2: string,
): Promise<Response> =>
  submitMultiTicketForm(slug, {
    email: "john@example.com",
    name: "John Doe",
    [`quantity${listing1Id}`]: quantity1,
    [`quantity${listing2Id}`]: quantity2,
  });

/** `bookTwoListings` specialised to one of each — the most common case. */
export const bookOneEachViaTicketForm = (
  slug: string,
  listing1Id: number,
  listing2Id: number,
): Promise<Response> => bookTwoListings(slug, listing1Id, "1", listing2Id, "1");

/** Submits the joint ticket form as "Test User" <test@example.com>, booking
 *  `quantity1` of listing1 and `quantity2` of listing2, with optional extra
 *  form fields (e.g. a chosen `date`) merged in — the generic two-listing
 *  "Test User" booking shape reused by several date/validation scenarios. */
export const bookTwoListingsAsTestUser = (
  slug: string,
  listing1Id: number,
  quantity1: string,
  listing2Id: number,
  quantity2: string,
  extraFields: Record<string, string> = {},
): Promise<Response> =>
  submitMultiTicketForm(slug, {
    ...extraFields,
    email: "test@example.com",
    name: "Test User",
    [`quantity${listing1Id}`]: quantity1,
    [`quantity${listing2Id}`]: quantity2,
  });

/** Books one of each of two listings and asserts the booking was turned away
 *  with a 302 redirect and a flash error containing `flashSubstring` — the
 *  shared "attempted booking, got rejected" assertion behind many capacity /
 *  payment-provider / CSRF edge-case tests. */
export const expectBookOneEachRejected = async (
  slug: string,
  listing1Id: number,
  listing2Id: number,
  flashSubstring: string,
): Promise<void> => {
  const response = await bookOneEachViaTicketForm(slug, listing1Id, listing2Id);
  expect(response.status).toBe(302);
  expectFlash(response, expect.stringContaining(flashSubstring), false);
};

const extractQuantityListingId = (html: string): string | null => {
  const match = html.match(/name="quantity(\d+)"/);
  return match?.[1] ?? null;
};

export const normalizeSingleListingFields = (
  data: Record<string, string>,
  html: string,
): Record<string, string> => {
  const listingId = extractQuantityListingId(html);
  if (!listingId) return data;
  const result = { ...data };
  if (!(`quantity${listingId}` in result)) {
    if ("quantity" in result) {
      result[`quantity${listingId}`] = result.quantity;
      delete result.quantity;
    } else {
      result[`quantity${listingId}`] = "1";
    }
  }
  if ("customPrice" in result && !(`customPrice${listingId}` in result)) {
    result[`customPrice${listingId}`] = result.customPrice;
    delete result.customPrice;
  }
  return result;
};
