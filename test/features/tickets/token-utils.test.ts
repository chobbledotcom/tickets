import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getAttendeeOrNull } from "#db/attendees/queries.ts";
import {
  getAttendeesByTokens,
  type TicketConfirmation,
  ticketConfirmation,
} from "#db/attendees/tokens.ts";
import { getDb } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  clearTokenAttempts,
  readTokenAttemptState,
  recordTokenFailure,
} from "#features/tickets/token-attempts.ts";
import {
  lookupSingleTokenPassData,
  resolveEntries,
  resolveTokenEntries,
  type TokenEntry,
  withTokenLookupRateLimit,
  withTokenRateLimit,
} from "#features/tickets/token-utils.ts";
import { MAX_TOKEN_404S } from "#shared/limits.ts";
import { flushPendingWork } from "#shared/pending-work.ts";
import { requireValue } from "#shared/required-value.ts";
import { buildCheckinUrl } from "#shared/tickets/url.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  bookAttendee,
  bookedAttendee,
} from "#test-utils/db-helpers/attendee-payments.ts";
import {
  createTestAttendeeDirect,
  createTestAttendeeWithToken,
  setPendingNotificationFlags,
} from "#test-utils/db-helpers/attendees.ts";
import {
  attendeeWithoutBookings,
  personOnCollectingAndStoppedListings,
} from "#test-utils/db-helpers/booking-shapes.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { withTestSession } from "#test-utils/session.ts";

const setBookingDates = (attendeeId: number, startAt: string, endAt: string) =>
  getDb().execute(
    sql`UPDATE listing_attendees SET start_at = ${startAt}, end_at = ${endAt} WHERE attendee_id = ${attendeeId}`,
  );

const zeroTicket = async (listingId: number) => {
  const { attendee, token } = await createTestAttendeeDirect(
    listingId,
    "No tickets",
    "zero@example.com",
  );
  await getDb().execute(
    sql`UPDATE listing_attendees SET quantity = 0 WHERE attendee_id = ${attendee.id}`,
  );
  return token;
};

const entriesForToken = async (token: string): Promise<TokenEntry[]> => {
  const attendees = await getAttendeesByTokens([token]);
  return resolveEntries([attendees[0]!]);
};

const expectPassLookupNotFound = async (tokens: string[]): Promise<void> => {
  const result = await lookupSingleTokenPassData(tokens);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.response.status).toBe(404);
};

describeWithEnv("ticket token utils", { db: true }, () => {
  it("resolveEntries expands a booking into an entry and view", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    const { attendee, token } = await createTestAttendeeDirect(
      listing.id,
      "Bob",
      "bob@example.com",
      2,
    );
    await setBookingDates(
      attendee.id,
      "2026-06-21T09:00:00.000Z",
      "2026-06-23T17:00:00.000Z",
    );

    const entries = await entriesForToken(token);
    expect(entries).toHaveLength(1);
    const { attendee: view, listing: entryListing } = entries[0]!;

    expect(entryListing.id).toBe(listing.id);
    expect(view.id).toBe(attendee.id);
    expect(view.listing_id).toBe(listing.id);
    expect(view.quantity).toBe(2);
    // start_at/end_at are sliced to YYYY-MM-DD.
    expect(view.date).toBe("2026-06-21");
    expect(view.end_date).toBe("2026-06-23");
    // The count derives from the stored column; the flags from 0/1 columns.
    expect(view.checked_in).toBe(0);
    expect(view.refunded).toBe(false);
    expect(view.split_logistics_agents).toBe(false);
    // Every PII field is blanked in the view.
    for (const blank of [
      view.name,
      view.email,
      view.phone,
      view.address,
      view.lat,
      view.lng,
      view.payment_id,
      view.special_instructions,
    ]) {
      expect(blank).toBe("");
    }
  });

  it("resolves each token entry's email badge from its own listing", async () => {
    // One person, two bookings, one flag on the person. The Ceilidh collects
    // an email, the Quiz stopped. The entry that stands for the Quiz's
    // booking shows no notice, and the Ceilidh's entry keeps it.
    const { attendee, collecting, stopped } =
      await personOnCollectingAndStoppedListings("Entry");

    const entries = await entriesForToken(attendee.ticket_token);
    expect(entries).toHaveLength(2);
    const owedByListing = new Map(
      entries.map((entry) => [entry.listing.id, entry.attendee.email_owed]),
    );
    expect(owedByListing.get(collecting.id)).toBe(1);
    expect(owedByListing.get(stopped.id)).toBe(0);
  });

  it("the entry's badge and the admin reads agree on a tab-padded stored value", async () => {
    // A direct edit can leave a tab at a stored token edge. The badge SQL
    // trims spaces and non-breaking spaces, the parser trims every pad, so
    // the entry resolves the rule where the admin reads do: in SQL. One
    // rule, so the ticket page's badge and the list cannot disagree.
    const listing = await createTestListing({
      maxAttendees: 10,
      name: "Tab Padded Entry",
    });
    const { attendee, token } = await createTestAttendeeDirect(
      listing.id,
      "Tab Pad Buyer",
      "tab-pad@example.com",
    );
    await getDb().execute(
      sql`UPDATE listings SET fields = ${"phone,\temail"} WHERE id = ${listing.id}`,
    );
    await setPendingNotificationFlags(attendee.id, 1, 0);

    const entries = await entriesForToken(token);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.attendee.email_owed).toBe(0);

    const read = await withTestSession(() => getAttendeeOrNull(attendee.id));
    expect(requireValue(read, "the booked attendee").email_owed).toBe(0);
  });

  it("resolveEntries keeps the null date when a booking has no start/end", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    const { token } = await createTestAttendeeDirect(
      listing.id,
      "Dee",
      "dee@example.com",
    );

    const [entry] = await entriesForToken(token);
    expect(entry!.attendee.date).toBeNull();
    expect(entry!.attendee.end_date).toBeNull();
  });

  it("resolveEntries returns no entries when the attendee has no bookings", async () => {
    const { token } = await attendeeWithoutBookings(
      "No booking",
      "nobooking@example.com",
    );

    const attendees = await getAttendeesByTokens([token]);
    expect(await resolveEntries([attendees[0]!])).toEqual([]);
  });

  it("resolveEntries drops a zero-quantity booking even with a valid listing", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    expect(await entriesForToken(await zeroTicket(listing.id))).toEqual([]);
  });

  it("only a real line contributes to the ticket link and redirect", async () => {
    const thankYouUrl = "https://example.com/real";
    const { token } = await createTestAttendeeWithToken(
      "Real",
      "real@example.com",
      { thankYouUrl },
    );
    const other = await createTestListing({ maxAttendees: 10 });
    const tokens = [token, await zeroTicket(other.id)];
    const verifiedTokens = [token];
    expect(await ticketConfirmation(tokens, "paid")).toEqual({
      thankYouUrl,
      verifiedTokens,
    });
    expect(await ticketConfirmation(tokens, "reserved")).toEqual({
      thankYouUrl: "",
      verifiedTokens,
    });
  });

  it("a former package cannot disclose the member's redirect", async () => {
    const group = await createTestGroup({ isPackage: true });
    const listing = await createTestListing({
      groupId: group.id,
      maxAttendees: 10,
      thankYouUrl: "https://example.com/member",
    });
    const { token } = await createTestAttendeeDirect(
      listing.id,
      "Package buyer",
      "package@example.com",
      1,
      "",
      "",
      "",
      group.id,
    );

    await getDb().execute(
      sql`UPDATE groups SET is_package = 0 WHERE id = ${group.id}`,
    );
    expect(await ticketConfirmation([token], "paid")).toEqual({
      thankYouUrl: "",
      verifiedTokens: [token],
    });
  });

  it("resolveTokenEntries returns entries and reports failed tokens", async () => {
    expect(await resolveTokenEntries([])).toEqual({
      entries: [],
      failedTokens: [],
    });
    const listing = await createTestListing({ maxAttendees: 10 });
    const { attendee, token } = await createTestAttendeeDirect(
      listing.id,
      "Kay",
      "kay@example.com",
    );
    const sentinel = await zeroTicket(listing.id);
    const { calls, result: loaded } = await measureWarmRequest(
      () =>
        createTestAttendeeDirect(listing.id, "Warm", "warm-token@example.com"),
      () => resolveTokenEntries([token, "nope", sentinel]),
    );
    expect(calls).toBe(1);
    expect(loaded.entries.map((entry) => entry.attendee.id)).toEqual([
      attendee.id,
    ]);
    expect(loaded.failedTokens).toEqual(["nope", sentinel]);
  });

  it("uses the first listing on an undated multi-listing ticket", async () => {
    const { attendee, collecting } =
      await personOnCollectingAndStoppedListings("Pat");
    expect(
      await lookupSingleTokenPassData([attendee.ticket_token]),
    ).toMatchObject({
      ok: true,
      passData: { attendeeDate: null, listingName: collecting.name },
    });
  });

  it("lookupSingleTokenPassData 404s for an empty token list", async () => {
    await expectPassLookupNotFound([]);
  });

  it("lookupSingleTokenPassData 404s for more than one token", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    const a = await createTestAttendeeDirect(listing.id, "A", "a@example.com");
    const b = await createTestAttendeeDirect(listing.id, "B", "b@example.com");

    await expectPassLookupNotFound([a.token, b.token]);
  });

  it("lookupSingleTokenPassData 404s for an unknown token", async () => {
    await expectPassLookupNotFound(["nope-not-a-token"]);
  });

  it("lookupSingleTokenPassData 404s when the token resolves to no real line", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    await expectPassLookupNotFound([await zeroTicket(listing.id)]);
  });

  it("lookupSingleTokenPassData 404s a package booking to avoid leaking a member", async () => {
    const group = await createTestGroup({ isPackage: true, name: "Bundle" });
    const listing = await createTestListing({ maxAttendees: 10 });
    const { attendee, token } = await createTestAttendeeDirect(
      listing.id,
      "Bundled",
      "bundled@example.com",
    );
    await getDb().execute(
      sql`UPDATE listing_attendees SET package_group_id = ${group.id} WHERE attendee_id = ${attendee.id}`,
    );

    await expectPassLookupNotFound([token]);
  });

  it("reads the paid ticket and its date and location in one call", async () => {
    const listing = await createTestListing({
      listingType: "daily",
      location: "East hall",
      maxAttendees: 10,
    });
    const buyer = bookedAttendee(
      await bookAttendee(listing, {
        date: "2027-04-03",
        pricePaid: 1350,
        quantity: 4,
      }),
    );
    const token = buyer.ticket_token;
    const pass = () => lookupSingleTokenPassData([token]);
    const { calls, result } = await measureWarmRequest(pass, pass);
    expect(calls).toBe(1);
    expect(result).toMatchObject({
      ok: true,
      passData: {
        attendeeDate: "2027-04-03",
        checkinUrl: buildCheckinUrl(token),
        listingDate: "",
        listingLocation: "East hall",
        listingName: listing.name,
        pricePaid: 1350,
        quantity: 4,
        serialNumber: token,
      },
    });
  });

  // Distinct token lists sized off the configurable lockout threshold, so the
  // tests hold whatever MAX_TOKEN_404S is set to.
  const distinctTokens = (count: number): string[] =>
    Array.from({ length: count }, (_, i) => `tok-${i}`);
  const atLimit = distinctTokens(MAX_TOKEN_404S);
  const belowLimit = distinctTokens(MAX_TOKEN_404S - 1);
  const oneMore = `tok-${MAX_TOKEN_404S - 1}`;

  // Run the rate limiter under a pending-work scope and flush the queued
  // failure/clear write so its effect is observable, returning the response.
  // The tests seed and read failures for the in-process "direct" IP.
  const runRateLimited = (
    tokens: string[],
    response: Response,
  ): Promise<Response> =>
    withRequestContext(
      async () => {
        const out = await withTokenRateLimit(tokens, () => response);
        await flushPendingWork();
        return out;
      },
      { clientIp: "direct" },
    );

  it("withTokenRateLimit returns the handler response and clears failures on success", async () => {
    // One short of the lockout threshold.
    await recordTokenFailure("direct", belowLimit);

    const ok = new Response("ok", { status: 200 });
    expect(await runRateLimited(["t1"], ok)).toBe(ok);

    // Clearing is only observable when more than one failure is allowed; with
    // MAX_TOKEN_404S = 1 there is no below-limit state to have cleared. When it
    // is higher, the success wiped the prior failures, so one fresh failure
    // cannot lock — had clearing been skipped, this token would trip it.
    if (MAX_TOKEN_404S > 1) {
      await recordTokenFailure("direct", [oneMore]);
      expect((await readTokenAttemptState("direct")).limited).toBe(false);
    }
  });

  it("withTokenRateLimit records a 404 failure and locks the IP", async () => {
    await runRateLimited(atLimit, new Response("nope", { status: 404 }));
    expect((await readTokenAttemptState("direct")).limited).toBe(true);
  });

  it("withTokenRateLimit does not record a failure for a non-OK, non-404 response", async () => {
    // A 500 takes neither the 404-record branch nor the 2xx-clear branch.
    await runRateLimited(atLimit, new Response("boom", { status: 500 }));
    expect((await readTokenAttemptState("direct")).limited).toBe(false);
  });

  it("withTokenRateLimit counts a single-token 404 toward the limit", async () => {
    await recordTokenFailure("direct", belowLimit);
    expect((await readTokenAttemptState("direct")).limited).toBe(false);

    await runRateLimited([oneMore], new Response("nope", { status: 404 }));
    expect((await readTokenAttemptState("direct")).limited).toBe(true);
  });

  it("withTokenRateLimit short-circuits to 429 without running the handler", async () => {
    await recordTokenFailure("direct", atLimit);
    let ran = false;
    const out = await withTokenRateLimit(["x"], () => {
      ran = true;
      return new Response("ok");
    });
    expect(out.status).toBe(429);
    expect(ran).toBe(false);
  });

  const runLookupRateLimited = (
    tokens: string[],
    render: (verification: TicketConfirmation) => Promise<Response>,
  ): Promise<Response> =>
    withRequestContext(
      async () => {
        const out = await withTokenLookupRateLimit(tokens, "reserved", render);
        await flushPendingWork();
        return out;
      },
      { clientIp: "direct" },
    );

  it("withTokenLookupRateLimit locks the IP after MAX_TOKEN_404S distinct misses", async () => {
    // The /payment/success miss answers 400, like paymentErrorResponse.
    const missPage = async (): Promise<Response> =>
      new Response("miss", { status: 400 });

    for (const token of atLimit) {
      const out = await runLookupRateLimited([token], missPage);
      expect(out.status).toBe(400);
    }

    // The next distinct miss is refused before any lookup or render.
    const out = await runLookupRateLimited(["fresh-token"], missPage);
    expect(out.status).toBe(429);
  });

  it("withTokenLookupRateLimit clears failures only when a verified page succeeds", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    const { token } = await createTestAttendeeDirect(
      listing.id,
      "Res",
      "res@example.com",
      2,
    );
    await recordTokenFailure("direct", belowLimit);
    const ok = await runLookupRateLimited([token], async (verification) => {
      expect(verification.verifiedTokens).toEqual([token]);
      return new Response("page", { status: 200 });
    });
    expect(ok.status).toBe(200);
    if (MAX_TOKEN_404S > 1) {
      await recordTokenFailure("direct", ["after-clear"]);
      expect((await readTokenAttemptState("direct")).limited).toBe(false);
    }

    await clearTokenAttempts("direct");
    await recordTokenFailure("direct", belowLimit);
    const failed = await runLookupRateLimited([token], async (verification) => {
      expect(verification.verifiedTokens).toEqual([token]);
      return new Response("boom", { status: 500 });
    });
    expect(failed.status).toBe(500);
    await recordTokenFailure("direct", [oneMore]);
    expect((await readTokenAttemptState("direct")).limited).toBe(true);
  });

  it("withTokenLookupRateLimit skips the limit when there are no tokens", async () => {
    await recordTokenFailure("direct", atLimit);
    expect((await readTokenAttemptState("direct")).limited).toBe(true);

    const out = await runLookupRateLimited([], async (confirmation) => {
      expect(confirmation).toEqual({ thankYouUrl: "", verifiedTokens: [] });
      return new Response("page", { status: 200 });
    });
    expect(out.status).toBe(200);
  });
});
