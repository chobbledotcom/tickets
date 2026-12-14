/**
 * Admin question bookings endpoint and answer selection totals: choice and
 * decrypted free-text bookings newest-first, trigger-maintained `times_selected`
 * totals on reads and every write response, sorted multi-listing `listing_ids`,
 * deleted-listing empty `listing_ids`, and owner cookie session access.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { createSessionApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import {
  ADMIN_QUESTIONS,
  API_QUESTIONS,
  addAnswerApi,
  createQuestionApi,
  okJson,
  QuestionBookingsEnvelope,
  QuestionEnvelope,
  QuestionListEnvelope,
} from "#test/blackbox/questions-support.ts";
import {
  addListing,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const AttendeeCreated = v.object({ attendee: v.object({ id: v.number() }) });

describeWithEnv(
  "blackbox > question bookings and selection totals api",
  { db: true, triggers: true },
  () => {
    it("returns choice and free-text bookings newest-first, sorted listing_ids, empty listing_ids on deleted listing, and hydrated times_selected", async () => {
      const app = await loggedInWithFeatures();
      const api = await openApi(app);

      const firstListing = await addListing(api, {
        max_attendees: 10,
        name: "First Show",
      });
      const secondListing = await addListing(api, {
        max_attendees: 10,
        name: "Second Show",
      });

      const size = await createQuestionApi(api, {
        assign_all: true,
        display_type: "radio",
        text: "Shirt size?",
      });
      await addAnswerApi(api, size.id, "Small");
      const withSizes = await addAnswerApi(api, size.id, "Large");
      const [small, large] = [withSizes.answers[0]!, withSizes.answers[1]!];

      const notes = await createQuestionApi(api, {
        assign_all: true,
        display_type: "free_text",
        text: "Allergies?",
      });

      // Unanswered question returns an empty bookings list.
      const noneRes = await api.get(`${API_QUESTIONS}/${size.id}/bookings`);
      expect([noneRes.status, noneRes.body]).toEqual([200, { bookings: [] }]);

      // Create two bookings at explicit timestamps (older picks Large + free_text, newer picks Small across both listings).
      const olderRes = await api.post("/api/admin/attendees", {
        answers: [
          { answerId: large.id, questionId: size.id },
          { freeText: "Peanuts", questionId: notes.id },
        ],
        created: "2026-06-01T09:00:00Z",
        email: "older@example.com",
        lines: [{ listingId: firstListing.id, quantity: 1 }],
        name: "Older Buyer",
      });
      expect(olderRes.status).toBe(201);
      const olderId = v.parse(AttendeeCreated, olderRes.body).attendee.id;

      const newerRes = await api.post("/api/admin/attendees", {
        answers: [{ answerId: small.id, questionId: size.id }],
        created: "2026-06-02T09:00:00Z",
        email: "newer@example.com",
        // Larger listing id first so unsorted output is caught.
        lines: [
          {
            listingId: Math.max(firstListing.id, secondListing.id),
            quantity: 1,
          },
          {
            listingId: Math.min(firstListing.id, secondListing.id),
            quantity: 1,
          },
        ],
        name: "Newer Buyer",
      });
      expect(newerRes.status).toBe(201);
      const newerId = v.parse(AttendeeCreated, newerRes.body).attendee.id;

      const extraLargeRes = await api.post("/api/admin/attendees", {
        answers: [{ answerId: large.id, questionId: size.id }],
        created: "2026-06-03T09:00:00Z",
        email: "third@example.com",
        lines: [{ listingId: secondListing.id, quantity: 1 }],
        name: "Third Buyer",
      });
      expect(extraLargeRes.status).toBe(201);
      const thirdId = v.parse(AttendeeCreated, extraLargeRes.body).attendee.id;

      const sortedBoth = [firstListing.id, secondListing.id].toSorted(
        (a, b) => a - b,
      );

      // Choice bookings return newest-first with exact wire rows and ascending listing_ids.
      const sizeBookings = okJson(
        await api.get(`${API_QUESTIONS}/${size.id}/bookings`),
        QuestionBookingsEnvelope,
      ).bookings;
      expect(sizeBookings).toEqual([
        {
          answer_id: large.id,
          answer_text: "Large",
          attendee_id: thirdId,
          created: "2026-06-03T09:00:00.000Z",
          free_text: null,
          line: null,
          listing_ids: [secondListing.id],
          question_id: size.id,
        },
        {
          answer_id: small.id,
          answer_text: "Small",
          attendee_id: newerId,
          created: "2026-06-02T09:00:00.000Z",
          free_text: null,
          line: null,
          listing_ids: sortedBoth,
          question_id: size.id,
        },
        {
          answer_id: large.id,
          answer_text: "Large",
          attendee_id: olderId,
          created: "2026-06-01T09:00:00.000Z",
          free_text: null,
          line: null,
          listing_ids: [firstListing.id],
          question_id: size.id,
        },
      ]);

      // Free-text booking decrypts the buyer's words; owner cookie session is accepted.
      const sessionApi = createSessionApi(inProcess, app.cookieHeader());
      expect(
        okJson(
          await sessionApi.get(`${API_QUESTIONS}/${notes.id}/bookings`),
          QuestionBookingsEnvelope,
        ).bookings,
      ).toEqual([
        {
          answer_id: null,
          answer_text: null,
          attendee_id: olderId,
          created: "2026-06-01T09:00:00.000Z",
          free_text: "Peanuts",
          line: null,
          listing_ids: [firstListing.id],
          question_id: notes.id,
        },
      ]);

      // Trigger-maintained times_selected totals (Small=1, Large=2) appear on single GET, list GET, and HTML detail.
      const single = okJson(
        await api.get(`${API_QUESTIONS}/${size.id}`),
        QuestionEnvelope,
      ).question;
      expect(single.answers.map((a) => a.times_selected)).toEqual([1, 2]);

      const listed = okJson(
        await api.get(API_QUESTIONS),
        QuestionListEnvelope,
      ).questions;
      expect(listed[0]?.answers.map((a) => a.times_selected)).toEqual([1, 2]);

      const detailHtml = (await app.get(`${ADMIN_QUESTIONS}/${size.id}`)).html;
      expect(detailHtml).toContain('<td class="col-quantity">1</td>');
      expect(detailHtml).toContain('<td class="col-quantity">2</td>');

      // Every write response that returns the question carries hydrated times_selected totals.
      const putQ = okJson(
        await api.put(`${API_QUESTIONS}/${size.id}`, { assign_all: false }),
        QuestionEnvelope,
      ).question;
      expect(putQ.answers.map((a) => a.times_selected)).toEqual([1, 2]);

      const postAns = await addAnswerApi(api, size.id, "Medium");
      expect(postAns.answers.map((a) => a.times_selected)).toEqual([1, 2, 0]);
      const medium = postAns.answers[2]!;

      const putAns = okJson(
        await api.put(`${API_QUESTIONS}/${size.id}/answers/${medium.id}`, {
          text: "Extra large",
        }),
        QuestionEnvelope,
      ).question;
      expect(putAns.answers.map((a) => a.times_selected)).toEqual([1, 2, 0]);

      // Deleting a listing removes its booking lines while leaving the booking and its answer (`listing_ids: []`).
      // single-assignment-ignore: API DELETE request, not a Map
      const delListing = await api.delete(
        `/api/admin/listings/${secondListing.id}`,
        { confirm_identifier: "Second Show" },
      );
      expect(delListing.status).toBe(200);

      const afterDelete = okJson(
        await api.get(`${API_QUESTIONS}/${size.id}/bookings`),
        QuestionBookingsEnvelope,
      ).bookings;
      expect(
        afterDelete.find((b) => b.attendee_id === thirdId)?.listing_ids,
      ).toEqual([]);
      expect(
        afterDelete.find((b) => b.attendee_id === newerId)?.listing_ids,
      ).toEqual([firstListing.id]);
    });
  },
);
