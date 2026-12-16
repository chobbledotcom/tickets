import { expect } from "@std/expect";
import type { Answer, Question } from "#db/question-types.ts";
import { getAttendeeAnswersBatch } from "#db/questions/attendee-answers/reads.ts";
import {
  type AttendeeAnswerSet,
  attendeeAnswerSaveStatements,
  prepareAttendeeAnswerSave,
} from "#db/questions/attendee-answers/save.ts";
import { listingQuestions } from "#db/questions/queries.ts";
import { records } from "#db/record-table.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectFlash,
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { executeStatements } from "#test-utils/db/migration-test-helpers.ts";
import {
  createMultiBookingAttendee,
  createTestAttendee,
  createTestAttendeeDirect,
  getAttendeesRaw,
  submitAttendeeEdit,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { adminFormPost } from "#test-utils/session.ts";
import type { Attendee, Listing } from "#types";

type ListingAndPersonOpts = {
  listing?: Parameters<typeof createTestListing>[0];
  name?: string;
  email?: string;
};

/** A listing (100 spots by default) plus "John Doe" booked onto it by
 *  `book`. The single most repeated setup across the attendee admin tests —
 *  pulled here so every delete/checkin/edit/resend test shares it. */
const setupListingAndPerson =
  <Booked>(
    book: (listing: Listing, name: string, email: string) => Promise<Booked>,
  ) =>
  async (
    opts: ListingAndPersonOpts = {},
  ): Promise<Booked & { listing: Listing }> => {
    const listing = await createTestListing({
      maxAttendees: 100,
      ...opts.listing,
    });
    const booked = await book(
      listing,
      opts.name ?? "John Doe",
      opts.email ?? "john@example.com",
    );
    return { ...booked, listing };
  };

/** A listing plus one attendee booked onto it through the public route. */
export const setupListingAndAttendee: (
  opts?: ListingAndPersonOpts,
) => Promise<{ attendee: Attendee; listing: Listing }> = setupListingAndPerson(
  async (listing, name, email) => ({
    attendee: await createTestAttendee(listing.id, listing.slug, name, email),
  }),
);

/** Like `setupListingAndAttendee` but creates the attendee directly via
 *  the DB (`createTestAttendeeDirect`), returning its ticket token too. The
 *  merge-panel tests need the token (the public-route `createTestAttendee`
 *  leaves `ticket_token` unset), so they use this direct variant. */
export const setupListingAndDirectAttendee: (
  opts?: ListingAndPersonOpts,
) => Promise<{ attendee: Attendee; listing: Listing; token: string }> =
  setupListingAndPerson((listing, name, email) =>
    createTestAttendeeDirect(listing.id, name, email),
  );

/** The first attendee from a `createTestAttendeeAtomic`-style result,
 *  throwing (loudly, like the tests it replaces) when booking failed. */
export const firstAttendee = (
  result:
    | { success: true; attendees: Attendee[] }
    | { success: false; reason: string },
): Attendee => {
  if (!result.success) {
    throw new Error(`Failed to create attendee: ${result.reason}`);
  }
  return result.attendees[0]!;
};

/** Load a page with a flash cookie carrying `message` and assert the message
 *  renders. Shared by the add-attendee and attendee-edit "listing page shows
 *  flash message" tests. */
export const expectFlashPage = async (
  url: string,
  cookie: string,
  message: string,
  success = true,
): Promise<void> => {
  const response = await awaitTestRequest(`${url}?flash=${FLASH_TEST_ID}`, {
    cookie: `${cookie}; ${flashCookieHeader(message, success)}`,
  });
  await expectHtmlResponse(response, 200, message);
};

/** POST the listing-scoped delete-incomplete action and return the redirect
 *  response. The four delete-incomplete tests share this exact submission. */
export const submitDeleteIncomplete = async (
  listingId: number,
  attendeeId: number,
  cookie: string,
  csrfToken: string,
): Promise<Response> =>
  handleRequest(
    mockFormRequest(
      `/admin/listing/${listingId}/attendee/${attendeeId}/delete-incomplete`,
      { csrfToken },
      cookie,
    ),
  );

/** POST `/admin/attendees/:id/refresh-payment` with Stripe configured as the
 *  provider and its charge-money read answering `refunded`. The three Stripe
 *  refresh tests share this exact mock dance. Returns the response and the args
 *  the read was first called with (so a test can confirm the payment id was
 *  passed). */
export const refreshPaymentAsStripe = async (
  attendeeId: number,
  refunded: boolean,
): Promise<{ response: Response; refundCheckArgs: unknown[] }> => {
  const { withRefreshPaymentProbe } = await import(
    "#test-utils/refund-routes.ts"
  );
  let refundCheckArgs: unknown[] = [];
  const response = await withRefreshPaymentProbe(
    () => Promise.resolve(refunded),
    async (mockRefunded) => {
      const { response } = await adminFormPost(
        `/admin/attendees/${attendeeId}/refresh-payment`,
      );
      refundCheckArgs = mockRefunded.calls[0]!.args;
      return response;
    },
  );
  return { refundCheckArgs, response };
};

/** A listing plus one attendee and a radio question with two answers, all
 *  attached to the listing. The shared setup for the attendee-questions edit
 *  tests. */
export const setupListingWithQuestion = async (
  questionText: string,
  a1Text: string,
  a2Text: string,
): Promise<{
  listing: Listing;
  attendee: Attendee;
  q: Question;
  a1: Answer;
  a2: Answer;
}> => {
  const listing = await createTestListing({ maxAttendees: 100 });
  const attendee = await createTestAttendee(
    listing.id,
    listing.slug,
    "John Doe",
    "john@example.com",
  );
  const q = await records.questions.insert({
    displayType: "radio",
    text: questionText,
  });
  const a1 = await records.answers.insert({
    questionId: q.id,
    sortOrder: 0,
    text: a1Text,
  });
  const a2 = await records.answers.insert({
    questionId: q.id,
    sortOrder: 1,
    text: a2Text,
  });
  await listingQuestions.setIds(listing.id, [q.id]);
  return { a1, a2, attendee, listing, q };
};

/** The answer ids an attendee currently has saved, in save order. */
export const attendeeAnswerIds = async (
  attendeeId: number,
): Promise<number[]> => {
  const answers = await getAttendeeAnswersBatch([attendeeId], {
    texts: false,
  });
  return answers.get(attendeeId) ?? [];
};

/** Save answers in one atomic batch for test setup and DB-level answer tests. */
export const saveAttendeeAnswers = async (
  answersByAttendee: Map<number, number[] | AttendeeAnswerSet>,
  alongside: readonly SqlStatement[] = [],
): Promise<void> => {
  if (answersByAttendee.size === 0 && alongside.length === 0) return;
  const prepared = await prepareAttendeeAnswerSave(answersByAttendee);
  await executeStatements([
    ...attendeeAnswerSaveStatements(prepared),
    ...alongside,
  ]);
};

/** Save one answer id for a single attendee (the one-answer setup shared by
 *  the attendee-questions pre-select and clear tests). */
export const saveAttendeeAnswer = async (
  attendeeId: number,
  answerId: number,
): Promise<void> => {
  await saveAttendeeAnswers(new Map([[attendeeId, [answerId]]]));
};

/** Submit an answer choice via the attendee edit form (with the standard
 *  email/name fields), assert 302, and return the attendee's resulting answer
 *  ids. Shared by the "saves selected answer" and "updates answer" tests. */
export const submitQuestionAnswer = async (
  attendeeId: number,
  questionId: number,
  answerId: number,
): Promise<number[]> => {
  const response = await submitAttendeeEdit(attendeeId, {
    email: "john@example.com",
    extra: { [`question${questionId}`]: String(answerId) },
    name: "John Doe",
  });
  expect(response.status).toBe(302);
  return attendeeAnswerIds(attendeeId);
};

/** Query a dual-package attendee's listing_attendees rows as
 *  `[package_group_id, quantity]` pairs, sorted by package_group_id. Shared
 *  by the attendee-edit "keeps every path" and merge "take_source on one
 *  path" tests, both of which create a dual-package attendee and verify the
 *  row distribution after an edit or merge. */
export const dualPackageRows = async (
  attendeeId: number,
): Promise<[number, number][]> => {
  const { queryAll } = await import("#db/client.ts");
  const rows = await queryAll<{
    package_group_id: number;
    quantity: number;
  }>(
    sql`SELECT package_group_id, quantity FROM listing_attendees
          WHERE attendee_id = ${attendeeId} ORDER BY package_group_id ASC`,
  );
  return rows.map((row) => [Number(row.package_group_id), row.quantity]);
};

/** Create an attendee who books `listing` twice — once through `groupId`
 *  (quantity 2) and once standalone (quantity 1). The dual-path booking shared
 *  by the attendee-edit "keeps every path" and merge "take_source on one
 *  path" tests. */
export const createDualPackageAttendee = async (
  listingId: number,
  groupId: number,
  name: string,
  email: string,
): Promise<Attendee> => {
  const { attendeesApi } = await import("#db/attendees/api.ts");
  const made = await attendeesApi.createAttendeeAtomic({
    bookings: [
      { listingId, packageGroupId: groupId, quantity: 2 },
      { listingId, quantity: 1 },
    ],
    email,
    name,
  });
  return (made as Extract<typeof made, { success: true }>).attendees[0]!;
};

/** Submit the admin add-attendee form for `listing` with the given fields,
 *  injecting the session's CSRF token. Returns the response. */
export const submitAddAttendee = async (
  listingId: number,
  cookie: string,
  csrfToken: string,
  fields: Record<string, string>,
): Promise<Response> =>
  handleRequest(
    mockFormRequest(
      `/admin/listing/${listingId}/attendee`,
      { csrfToken, ...fields },
      cookie,
    ),
  );

/** Assert the add-attendee response redirected with an "Added" flash and that
 *  exactly one attendee was booked onto the listing; return that attendee row
 *  for any further per-test checks (e.g. quantity). */
/** Return the listing's sole attendee, asserting there is exactly one. */
export const expectOnlyAttendee = async (
  listingId: number,
): Promise<Awaited<ReturnType<typeof getAttendeesRaw>>[number]> => {
  const attendees = await getAttendeesRaw(listingId);
  expect(attendees.length).toBe(1);
  return attendees[0]!;
};

export const expectAttendeeAdded = async (
  response: Response,
  listingId: number,
): Promise<Awaited<ReturnType<typeof getAttendeesRaw>>[number]> => {
  expect(response.status).toBe(302);
  expectFlash(response, expect.stringContaining("Added"));
  return expectOnlyAttendee(listingId);
};

/** Empty a roster row's quantity, leaving the ghost line a booking leaves
 * behind when every place on it is given up. The attendee actions refuse such
 * a line, so each refusal test starts here. */
export const emptyBookingLine = async (
  listingId: number,
  attendeeId: number,
): Promise<void> => {
  const { execute } = await import("#shared/db/client.ts");
  await execute(
    sql`UPDATE listing_attendees SET quantity = 0 WHERE listing_id = ${listingId} AND attendee_id = ${attendeeId}`,
  );
};

/** POST the roster's check-in route for one attendee, with the direction and
 * the one ticket the roster's toggle posts. `extra` overrides either. */
export const adminCheckinPost = (
  listingId: number,
  attendeeId: number,
  extra: Record<string, string> = {},
) =>
  adminFormPost(`/admin/listing/${listingId}/attendee/${attendeeId}/checkin`, {
    checkIn: "true",
    quantity: "1",
    ...extra,
  });

/** Bruno plus the two listings a listing-scoped read must choose between.
 * He is booked on the home listing, and on the other one too when
 * `onOtherToo` says so — a person whose lines the roster's Check in must
 * tell apart, because it acts on the listing in the address, not whichever
 * line the index reaches first. */
export const brunoOnTwoListings = async (
  onOtherToo: boolean,
): Promise<{ attendee: Attendee; home: Listing; other: Listing }> => {
  const home = await createTestListing({ maxAttendees: 50 });
  const other = await createTestListing({ maxAttendees: 50 });
  const bookings = [{ listingId: home.id }];
  if (onOtherToo) bookings.push({ listingId: other.id });
  const attendee = await createMultiBookingAttendee(
    "Bruno",
    "bruno@example.com",
    bookings,
  );
  return { attendee, home, other };
};
