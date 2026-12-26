import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectHtmlResponse, expectRedirect } from "#test-utils/assertions.ts";
import {
  createDualPackageAttendee,
  dualPackageRows,
} from "#test-utils/attendees/helpers.ts";
import {
  assignMergeAnswers,
  expectAnswerConflictMerged,
  expectNonConflictingAnswerMerged,
  getMergeVersion,
  mergePair,
  mergePairWithQuestion,
  submitBookingDecision,
  submitMerge,
  submitTakeSourceMerge,
} from "#test-utils/attendees/merge.ts";
import { hasCheckedInput } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestAttendeeDirect,
  setPendingNotificationFlags,
  submitAttendeeEdit,
} from "#test-utils/db-helpers/attendees.ts";
import { dropAttendeeBookings } from "#test-utils/db-helpers/booking-shapes.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";
import {
  adminFollowFlash,
  adminFormPost,
  adminGet,
} from "#test-utils/session.ts";

const postStaleMerge = async (
  targetId: number,
  sourceToken: string,
  mergeVersion: string,
  extra: Record<string, string> = {},
): Promise<string> => {
  const { cookie, response } = await adminFormPost(
    `/admin/attendees/${targetId}/merge`,
    { mergeVersion, sourceToken, ...extra },
  );
  expect(response.status).toBe(302);
  expectFlash(response, expect.stringContaining("out of date"), false);
  return (await adminFollowFlash(response, cookie)).text();
};

describeWithEnv(
  "server (admin attendees) > merge conflicts",
  { db: true },
  () => {
    describe("merge with answer conflicts", () => {
      it("GET merge page renders answer decision table when conflicts exist", async () => {
        const { a1, a2, target, sourceToken } = await mergePairWithQuestion(
          "Favourite colour?",
          ["Red", "Blue"],
        );

        await assignMergeAnswers(target.id, sourceToken, {
          source: [a2!.id],
          target: [a1.id],
        });

        const response = await adminGet(
          `/admin/attendees/${target.id}/actions?token=${encodeURIComponent(
            sourceToken,
          )}`,
        );
        await expectHtmlResponse(
          response,
          200,
          "Custom Question Answers",
          "Favourite colour?",
        );
      });

      it("POST merge applies selected answer winners", async () => {
        const { response } = await expectAnswerConflictMerged(
          "Size?",
          ["Small", "Large"],
          "source",
        );
        expectFlash(response, expect.stringContaining("Merged"), true);
      });

      it("POST merge reports skipped bookings in flash", async () => {
        const { response } = await submitBookingDecision("skip_source");
        expect(response.status).toBe(302);
        expectFlash(
          response,
          expect.stringContaining("1 order(s) skipped"),
          true,
        );
      });

      it("stale preview version rejected", async () => {
        const { target, sourceToken } = await mergePair();

        // Submit with wrong version — bounced back to the Actions tab's merge
        // panel with the validation error flashed and the search re-armed.
        const { response } = await adminFormPost(
          `/admin/attendees/${target.id}/merge`,
          { mergeVersion: "stale-version", sourceToken: sourceToken },
        );
        expectRedirect(
          response,
          `/admin/attendees/${target.id}/actions`,
          `token=${encodeURIComponent(sourceToken)}`,
        );
        expectFlash(response, expect.stringContaining("out of date"), false);
      });

      it("refuses a changed name without carrying choices to the new preview", async () => {
        const { target, source, sourceToken } = await mergePair();
        const mergeVersion = await getMergeVersion(target.id, sourceToken);
        const edit = await submitAttendeeEdit(source.id, {
          email: source.email,
          name: "New name",
        });
        expect(edit.status).toBe(302);
        const html = await postStaleMerge(
          target.id,
          sourceToken,
          mergeVersion,
          {
            piiName: "source",
          },
        );
        expect(html).toContain("New name");
        expect(hasCheckedInput(html, "piiName", "target")).toBe(true);
        expect(hasCheckedInput(html, "piiName", "source")).toBe(false);
      });

      it("refuses a new quantity on the same order just before the merge writes", async () => {
        const { target, source, sourceToken, listing1 } = await mergePair({
          sameListing: true,
          source: { quantity: 2 },
        });
        const mergeVersion = await getMergeVersion(target.id, sourceToken);
        const booking = `booking${listing1.id}:null:0:0`;
        using _race = writeBeforeTransaction(
          sql`UPDATE listing_attendees SET quantity = 4 WHERE attendee_id = ${source.id}`,
        );
        const html = await postStaleMerge(
          target.id,
          sourceToken,
          mergeVersion,
          {
            [booking]: "take_source",
          },
        );
        expect(html).toContain("Current quantity: 1. Source quantity: 4.");
        expect(hasCheckedInput(html, booking, "take_source")).toBe(false);
        expect(
          await queryAll(
            sql`SELECT attendee_id, quantity FROM listing_attendees
              WHERE listing_id = ${listing1.id} ORDER BY attendee_id`,
          ),
        ).toEqual([
          { attendee_id: target.id, quantity: 1 },
          { attendee_id: source.id, quantity: 4 },
        ]);
      });

      it("does not discard a send that became due after the preview", async () => {
        const { source, sourceToken, target } = await mergePair();
        await setPendingNotificationFlags(source.id, 0, 0);
        const mergeVersion = await getMergeVersion(target.id, sourceToken);
        await setPendingNotificationFlags(source.id, 0, 1);
        const html = await postStaleMerge(target.id, sourceToken, mergeVersion);
        expect(html).toContain("Webhooks not sent");
        expect(html).toContain(`value="${sourceToken}"`);
      });

      it("returns 404 if the source disappears before the write", async () => {
        const { source, sourceToken, target } = await mergePair();
        await dropAttendeeBookings(source.id);
        const mergeVersion = await getMergeVersion(target.id, sourceToken);
        using _race = writeBeforeTransaction(
          sql`DELETE FROM attendees WHERE id = ${source.id}`,
        );
        const { response } = await adminFormPost(
          `/admin/attendees/${target.id}/merge`,
          { mergeVersion, piiName: "source", sourceToken },
        );
        expect(response.status).toBe(404);
        expect(response.headers.get("location")).toBeNull();
        await expectHtmlResponse(
          await adminGet(`/admin/attendees/${target.id}`),
          200,
          target.name,
        );
      });

      it("POST merge with clear answer choice clears the answer", async () => {
        await expectAnswerConflictMerged("Diet?", ["Vegan", "Keto"], "clear");
      });

      it("POST merge with target answer choice keeps target answer", async () => {
        await expectAnswerConflictMerged("Shirt?", ["M", "L"], "target");
      });

      it("POST merge auto-adopts source-only non-conflicting answer", async () => {
        await expectNonConflictingAnswerMerged("Colour?", "Green", "source");
      });

      it("POST merge keeps target-only non-conflicting answer", async () => {
        await expectNonConflictingAnswerMerged("Food?", "Pizza", "target");
      });

      it("take_source on one path leaves the target's other package path alone", async () => {
        // The target booked the same listing twice — through package 7 and on
        // its own row. Taking the source for the STANDALONE conflict must
        // replace only that slot; the package row survives untouched.
        const listing = await createTestListing({ maxAttendees: 10 });
        const group = await createTestGroup({
          isPackage: true,
          name: "KeepKit",
        });
        const target = await createDualPackageAttendee(
          listing.id,
          group.id,
          "Dual Target",
          "dual-target@example.com",
        );
        const { token: sourceToken } = await createTestAttendeeDirect(
          listing.id,
          "John Smith",
          "john@example.com",
          3,
        );

        const { response } = await submitMerge(target.id, sourceToken, {
          [`booking${listing.id}:null:0:0`]: "take_source",
        });
        expect(response.status).toBe(302);

        expect(await dualPackageRows(target.id)).toEqual([
          [0, 3],
          [group.id, 2],
        ]);
      });

      it("POST merge with take_source replaces target booking", async () => {
        const { listing1, target, sourceToken } = await mergePair({
          sameListing: true,
          source: { quantity: 3 },
        });

        await submitTakeSourceMerge(
          target.id,
          sourceToken,
          listing1.id,
          "Merged",
          true,
        );

        const rows = await queryAll<{ quantity: number }>(
          sql`SELECT quantity FROM listing_attendees WHERE attendee_id = ${target.id}`,
        );
        expect(rows.map((row) => row.quantity)).toEqual([3]);
      });
    });
  },
);
