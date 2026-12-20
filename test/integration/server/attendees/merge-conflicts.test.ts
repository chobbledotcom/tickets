import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  expectFlash,
  expectFormError,
} from "#test-utils/assertions/redirect.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import {
  createDualPackageAttendee,
  dualPackageRows,
} from "#test-utils/attendees/helpers.ts";
import {
  assignMergeAnswers,
  expectAnswerConflictMerged,
  expectNonConflictingAnswerMerged,
  mergePair,
  mergePairWithQuestion,
  submitBookingDecision,
  submitMerge,
  submitTakeSourceMerge,
} from "#test-utils/attendees/merge.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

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
        expectFlash(response, expect.stringContaining("Merged"));
      });

      it("POST merge reports skipped bookings in flash", async () => {
        const { response } = await submitBookingDecision("skip_source");
        expect(response.status).toBe(303);
        expectFlash(response, expect.stringContaining("1 order(s) skipped"));
      });

      it("stale preview version rejected", async () => {
        const { target, sourceToken } = await mergePair();

        // A stale decision must show a fresh preview for the same source.
        const { response } = await adminFormPost(
          `/admin/attendees/${target.id}/merge`,
          { mergeVersion: "stale-version", sourceToken: sourceToken },
        );
        const html = await expectFormError(response, "out of date", 409);
        expect(html).toContain("Merge Preview");
        expect(html).toContain(`value="${sourceToken}"`);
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
        expect(response.status).toBe(303);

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
