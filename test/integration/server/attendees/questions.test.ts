import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { makeImage } from "#test-utils/admin-images.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import {
  attendeeAnswerIds,
  saveAttendeeAnswer,
  setupListingWithQuestion,
  submitQuestionAnswer,
} from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestAttendee,
  submitAttendeeEdit,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminGet } from "#test-utils/session.ts";

describeWithEnv(
  "server (admin attendees) > attendee questions",
  { db: true },
  () => {
    describe("edit attendee questions", () => {
      test("shows questions on edit page", async () => {
        const { attendee } = await setupListingWithQuestion(
          "T-shirt size?",
          "Small",
          "Large",
        );
        const response = await adminGet(`/admin/attendees/${attendee.id}/edit`);
        await expectHtmlResponse(
          response,
          200,
          "T-shirt size?",
          "Small",
          "Large",
        );
      });

      test("resolves a question text's img#N reference on the edit page", async () => {
        const image = await makeImage("SizePoster");
        const { attendee } = await setupListingWithQuestion(
          `Choose a size. ![SizePoster](img#${image.id})`,
          "Small",
          "Large",
        );

        const html = await (
          await adminGet(`/admin/attendees/${attendee.id}/edit`)
        ).text();
        assertStringIncludes(
          html,
          `<img src="/image/${image.filename}" alt="SizePoster">`,
        );
        assert(!html.includes("img#"));
      });

      test("pre-selects existing answer on edit page", async () => {
        const { attendee, a1, q } = await setupListingWithQuestion(
          "T-shirt size?",
          "Small",
          "Large",
        );
        await saveAttendeeAnswer(attendee.id, a1.id);

        const response = await adminGet(`/admin/attendees/${attendee.id}/edit`);
        const html = await response.text();
        // The radio for the previously-saved answer is pre-checked.
        assertStringIncludes(
          html,
          `<input checked name="question${q.id}" type="radio" value="${a1.id}">`,
        );
      });

      test("does not show questions when listing has none", async () => {
        const listing = await createTestListing({ maxAttendees: 100 });
        const attendee = await createTestAttendee(
          listing.id,
          listing.slug,
          "Jane Doe",
          "jane@example.com",
        );
        const response = await adminGet(`/admin/attendees/${attendee.id}`);
        const html = await response.text();
        assert(!html.includes("custom-question"));
      });

      test("saves selected answer on edit", async () => {
        const { attendee, q, a2 } = await setupListingWithQuestion(
          "T-shirt size?",
          "Small",
          "Large",
        );
        expect(await submitQuestionAnswer(attendee.id, q.id, a2.id)).toEqual([
          a2.id,
        ]);
      });

      test("updates answer from one option to another", async () => {
        const { attendee, q, a1, a2 } = await setupListingWithQuestion(
          "T-shirt size?",
          "Small",
          "Large",
        );
        await saveAttendeeAnswer(attendee.id, a1.id);
        expect(await submitQuestionAnswer(attendee.id, q.id, a2.id)).toEqual([
          a2.id,
        ]);
      });

      test("preserves an omitted booking answer and clears a submitted blank", async () => {
        const { attendee, q, a1 } = await setupListingWithQuestion(
          "T-shirt size?",
          "Small",
          "Large",
        );
        await saveAttendeeAnswer(attendee.id, a1.id);

        const contact = { email: "john@example.com", name: "John Doe" };
        const omitted = await submitAttendeeEdit(attendee.id, contact);
        expect(omitted.status).toBe(302);
        expect(await attendeeAnswerIds(attendee.id)).toEqual([a1.id]);

        const blank = await submitAttendeeEdit(attendee.id, {
          ...contact,
          extra: { [`question${q.id}`]: "" },
        });
        expect(blank.status).toBe(302);
        expect(await attendeeAnswerIds(attendee.id)).toEqual([]);
      });

      test("ignores invalid answer ID for question", async () => {
        const { attendee, q } = await setupListingWithQuestion(
          "T-shirt size?",
          "Small",
          "Large",
        );
        const response = await submitAttendeeEdit(attendee.id, {
          email: "john@example.com",
          extra: { [`question${q.id}`]: "99999" },
          name: "John Doe",
        });
        expect(response.status).toBe(302);
        expect((await attendeeAnswerIds(attendee.id)).length).toBe(0);
      });
    });
  },
);
