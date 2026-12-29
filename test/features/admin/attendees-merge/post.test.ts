import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getAttendeeRaw } from "#db/attendees/queries.ts";
import { queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { getListingActivityLog } from "#test-utils/activity-log.ts";
import {
  expectFlash,
  followRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { setupListingAndDirectAttendee } from "#test-utils/attendees/helpers.ts";
import {
  assignMergeAnswers,
  getMergeVersion,
  mergePair,
  submitMerge,
} from "#test-utils/attendees/merge.ts";
import { hasCheckedInput } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createPaidTestAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import {
  createMultiBookingAttendee,
  createTestAttendeeDirect,
} from "#test-utils/db-helpers/attendees.ts";
import { createNamedListingPair } from "#test-utils/db-helpers/listing-pair.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { seedQuestion } from "#test-utils/db-helpers/question-seeds.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

/** Merge a paid source into a target on the same listing with its booking
 *  skipped, choosing `money` ("credit"/"writeoff") for the discarded charge,
 *  then assert the flash and activity-log messages. The two money-decision
 *  tests differ only in that decision and the resulting wording. */
const expectMoneyDecisionMerge = async (
  money: string,
  paymentId: string,
  expectedFlash: string,
  expectedLog: string,
): Promise<void> => {
  const listing = await createTestListing({ maxAttendees: 10, unitPrice: 500 });
  const { attendee: target } = await createTestAttendeeDirect(
    listing.id,
    "Jane Doe",
    "jane@example.com",
    1,
  );
  const source = await createPaidTestAttendee(
    listing.id,
    "John Smith",
    "john@example.com",
    paymentId,
    500,
    3,
  );
  const bookingKey = `${listing.id}:null:0:0`;
  const mergeVersion = await getMergeVersion(target.id, source.ticket_token);
  const { response } = await adminFormPost(
    `/admin/attendees/${target.id}/merge`,
    {
      mergeVersion,
      sourceToken: source.ticket_token,
      [`booking${bookingKey}`]: "skip_source",
      [`money${bookingKey}`]: money,
    },
  );
  expectFlash(response, expectedFlash, true);
  const log = (await getListingActivityLog(listing.id)).find((l) =>
    l.message.includes("merged into"),
  );
  expect(log?.message).toBe(expectedLog);
};

describeWithEnv("server (admin attendees) > merge post", { db: true }, () => {
  describe("POST /admin/attendees/:attendeeId/merge", () => {
    it("rejects missing sourceToken", async () => {
      const { attendee } = await setupListingAndDirectAttendee({
        listing: { maxAttendees: 10 },
      });
      const { response } = await adminFormPost(
        `/admin/attendees/${attendee.id}/merge`,
        {},
      );
      expect(response.status).toBe(302);
      expectFlash(response, "Source token is required", false);
    });

    it("rejects invalid source token", async () => {
      const { attendee } = await setupListingAndDirectAttendee({
        listing: { maxAttendees: 10 },
      });
      const { response } = await adminFormPost(
        `/admin/attendees/${attendee.id}/merge`,
        { sourceToken: "nonexistent-token" },
      );
      expect(response.status).toBe(302);
      expectFlash(response, "Order token not found", false);
    });

    it("rejects self-merge", async () => {
      const { attendee, token } = await setupListingAndDirectAttendee({
        listing: { maxAttendees: 10 },
      });
      const { response } = await adminFormPost(
        `/admin/attendees/${attendee.id}/merge`,
        { sourceToken: token },
      );
      expect(response.status).toBe(302);
      expectFlash(response, "Cannot merge a customer with themselves", false);
    });

    it("a merge that adopts the source's email re-homes Previous bookings", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "MergeTok",
      });
      const { attendee: target } = await createTestAttendeeDirect(
        listing.id,
        "Target",
        "target@example.com",
      );
      const { attendee: source, token: sourceToken } =
        await createTestAttendeeDirect(
          listing.id,
          "Source",
          "shared@example.com",
        );
      // A third attendee shares the SOURCE's email, so it can observe the token
      // move once the target adopts that email.
      const { attendee: sibling } = await createTestAttendeeDirect(
        listing.id,
        "Sibling",
        "shared@example.com",
      );
      const siblingPage = async (): Promise<string> =>
        (await adminGet(`/admin/attendees/${sibling.id}`)).text();

      // Before the merge the sibling lists the source, not the target.
      const before = await siblingPage();
      assertStringIncludes(before, `/admin/attendees/${source.id}`);
      assert(!before.includes(`/admin/attendees/${target.id}`));

      // Merge the source into the target, keeping the source's email.
      const mergeVersion = await getMergeVersion(target.id, sourceToken);
      await adminFormPost(`/admin/attendees/${target.id}/merge`, {
        mergeVersion,
        piiEmail: "source",
        sourceToken,
      });

      // The target now carries the shared email, so the sibling lists it; the
      // deleted source is gone from the table.
      const after = await siblingPage();
      assertStringIncludes(after, `/admin/attendees/${target.id}`);
      assert(!after.includes(`/admin/attendees/${source.id}`));
    });

    it("merges source listings into target and deletes source", async () => {
      const [listing1, listing2] = await createNamedListingPair(
        ["Listing One", "Listing Two"],
        { maxAttendees: 10 },
      );

      const { attendee: target } = await createTestAttendeeDirect(
        listing1.id,
        "Jane Doe",
        "jane@example.com",
      );
      const { token: sourceToken, attendee: source } =
        await createTestAttendeeDirect(
          listing2.id,
          "John Smith",
          "john@example.com",
        );

      const { response } = await submitMerge(target.id, sourceToken);

      // The flash names both attendees, and with no PII chosen the kept name is
      // the target's — so it reads "into Jane Doe", never "into John Smith".
      await expectFlashRedirect(
        `/admin/attendees/${target.id}`,
        expect.stringContaining("Merged John Smith into Jane Doe"),
      )(response);

      // The merge is recorded on the target's listing activity log, naming the
      // source and the kept (target) attendee.
      const mergeLog = (await getListingActivityLog(listing1.id)).find((l) =>
        l.message.includes("merged into"),
      );
      expect(mergeLog?.message).toBe(
        "Customer 'John Smith' merged into 'Jane Doe'. 1 order(s) moved",
      );

      // Source attendee should be deleted
      const deleted = await getAttendeeRaw(source.id);
      expect(deleted).toBeNull();

      // Target should still exist
      const surviving = await getAttendeeRaw(target.id);
      expect(surviving).not.toBeNull();

      // Target should now have both listing links
      const targetListingLinks = await queryAll<{ listing_id: number }>(
        sql`SELECT listing_id FROM listing_attendees WHERE attendee_id = ${target.id}`,
      );
      const listingIds = targetListingLinks.map((r) => r.listing_id).sort();
      expect(listingIds).toEqual([listing1.id, listing2.id].sort());
    });

    it("keeps target PII when no source fields selected", async () => {
      const { target, sourceToken } = await mergePair({
        source: { phone: "555-9999" },
        target: { phone: "555-1111" },
      });

      // Submit without choosing source for any field (all default to target)
      const { response } = await submitMerge(target.id, sourceToken);
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("Merged"), true);

      // Verify target PII is preserved
      const getPage = await adminGet(`/admin/attendees/${target.id}`);
      await expectHtmlResponse(getPage, 200, "Jane Doe", "jane@example.com");
    });

    it("takes source PII fields when selected", async () => {
      const { target, sourceToken } = await mergePair({
        source: {
          address: "123 Source St",
          phone: "555-1234",
          special_instructions: "Source instructions",
        },
      });

      const mergeVersion = await getMergeVersion(target.id, sourceToken);
      // Choose source for all PII fields
      const { response } = await adminFormPost(
        `/admin/attendees/${target.id}/merge`,
        {
          mergeVersion,
          piiAddress: "source",
          piiEmail: "source",
          piiName: "source",
          piiPhone: "source",
          piiSpecialInstructions: "source",
          sourceToken,
        },
      );
      expect(response.status).toBe(302);

      // Verify target now has source's PII
      const getPage = await adminGet(`/admin/attendees/${target.id}`);
      await expectHtmlResponse(
        getPage,
        200,
        "John Smith",
        "john@example.com",
        "555-1234",
        "123 Source St",
        "Source instructions",
      );
    });

    it("skips conflicting listing booking during merge", async () => {
      const { listing1, target, source, sourceToken } = await mergePair({
        sameListing: true,
      });

      // Booking conflict: same listing, same start_at (null) — choose keep_target
      const { response } = await submitMerge(target.id, sourceToken, {
        [`booking${listing1.id}:null:0:0`]: "keep_target",
      });
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("Merged"), true);

      // Source deleted
      expect(await getAttendeeRaw(source.id)).toBeNull();

      // Target still has exactly one link to the listing (conflict was skipped)
      const links = await queryAll<{ listing_id: number }>(
        sql`SELECT listing_id FROM listing_attendees WHERE attendee_id = ${target.id}`,
      );
      expect(links.length).toBe(1);
      expect(links[0]!.listing_id).toBe(listing1.id);
    });

    for (const [name, money, paymentId, flash, log] of [
      [
        "POST merge credits a discarded paid conflict's money",
        "credit",
        "pi_merge_credit",
        "Merged John Smith into Jane Doe. 1 order(s) skipped. 1 payment(s) credited",
        "Customer 'John Smith' merged into 'Jane Doe'. 1 order(s) skipped. 1 payment(s) kept as credit",
      ],
      [
        "POST merge writes off a discarded paid conflict's money",
        "writeoff",
        "pi_merge_writeoff",
        "Merged John Smith into Jane Doe. 1 order(s) skipped. 1 payment(s) written off",
        "Customer 'John Smith' merged into 'Jane Doe'. 1 order(s) skipped. 1 payment(s) written off",
      ],
    ] as const) {
      it(name, async () => {
        await expectMoneyDecisionMerge(money, paymentId, flash, log);
      });
    }

    it('POST merge joins multiple validation errors with "; "', async () => {
      const [listing1, listing2] = await createNamedListingPair(["L1", "L2"], {
        maxAttendees: 10,
        unitPrice: 500,
      });
      const target = await createMultiBookingAttendee(
        "Jane Doe",
        "jane@example.com",
        [{ listingId: listing1.id }, { listingId: listing2.id }],
      );
      const source = await createMultiBookingAttendee(
        "John Smith",
        "john@example.com",
        [
          { listingId: listing1.id, quantity: 3 },
          { listingId: listing2.id, quantity: 3 },
        ],
      );
      const { postListingSale } = await import("#test-utils/ledger.ts");
      await postListingSale({
        attendeeId: source.id,
        gross: 500,
        listingId: listing1.id,
      });
      await postListingSale({
        attendeeId: source.id,
        gross: 500,
        listingId: listing2.id,
      });

      const {
        question,
        answers: [red, blue],
      } = await seedQuestion({
        answers: ["Red", "Blue"],
        listingIds: [listing1.id],
        text: "Colour?",
      });
      await assignMergeAnswers(target.id, source.ticket_token, {
        source: [red.id],
        target: [blue.id],
      });
      const mergeVersion = await getMergeVersion(
        target.id,
        source.ticket_token,
      );
      const post = (choices: Record<string, string>) =>
        adminFormPost(`/admin/attendees/${target.id}/merge`, {
          mergeVersion,
          sourceToken: source.ticket_token,
          ...choices,
        });
      const { response } = await post({});
      expect(response.status).toBe(302);
      expectFlash(
        response,
        [
          `Missing money decision for booking: Listing #${listing1.id}`,
          `Missing money decision for booking: Listing #${listing2.id}`,
        ].join("; "),
        false,
      );
      const booking = `booking${listing1.id}:null:0:0`;
      const money = `money${listing1.id}:null:0:0`;
      const retry = await post({
        [`answer${question.id}`]: "clear",
        piiName: "source",
        [booking]: "skip_source",
        [money]: "writeoff",
      });
      expect(retry.response.status).toBe(302);
      expectFlash(
        retry.response,
        `Missing money decision for booking: Listing #${listing2.id}`,
        false,
      );
      const page = await followRedirectWithFlash(
        retry.response,
        handleRequest,
        retry.cookie,
      );
      const html = await page.text();
      expect(hasCheckedInput(html, "piiName", "source")).toBe(true);
      expect(hasCheckedInput(html, `answer${question.id}`, "clear")).toBe(true);
      expect(hasCheckedInput(html, booking, "skip_source")).toBe(true);
      expect(hasCheckedInput(html, money, "writeoff")).toBe(true);
      expect(hasCheckedInput(html, money, "credit")).toBe(false);

      const stale = await adminFormPost(`/admin/attendees/${target.id}/merge`, {
        mergeVersion: "stale-version",
        piiName: "source",
        sourceToken: source.ticket_token,
      });
      expect(stale.response.status).toBe(302);
      const stalePage = await followRedirectWithFlash(
        stale.response,
        handleRequest,
        stale.cookie,
      );
      const staleHtml = await stalePage.text();
      expect(hasCheckedInput(staleHtml, "piiName", "target")).toBe(true);
      expect(hasCheckedInput(staleHtml, "piiName", "source")).toBe(false);
    });
  });
});
