/** An edit that removes a booking line which holds answers. The save refuses,
 * unless the owner says to delete those answers. Nothing is lost by
 * accident. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import {
  addQuestion,
  attendeeIds,
  openDiscos,
  textOf,
} from "#test/blackbox/discos.ts";
import type { Fields } from "#test/blackbox/driver.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** The refusal, as the page text holds it: the page escapes each quote. */
const REFUSED =
  "A listing that you removed has answers. To remove it and delete its answers, tick &quot;Delete the answers for removed listings&quot;.";

const BOX = 'name="delete_removed_answers"';

const CREATED = v.object({ attendee: v.object({ id: v.number() }) });

const TEXTS = v.object({
  bookings: v.array(v.object({ free_text: v.nullable(v.string()) })),
});

/** A booking of two places on disco A and one on disco B, with a pupil name
 * for each listing. */
const bookedBoth = async () => {
  const shop = await openDiscos();
  const { api, discoA, discoB, owner } = shop;
  const pupil = await addQuestion(owner, "Pupil name", "listing");
  const created = await api.post("/api/admin/attendees", {
    answers: [
      { freeText: "Ava", line: { listing_id: discoA.id }, questionId: pupil },
      { freeText: "Ben", line: { listing_id: discoB.id }, questionId: pupil },
    ],
    lines: [
      { listingId: discoA.id, quantity: 2 },
      { listingId: discoB.id, quantity: 1 },
    ],
    name: "PTA Parent",
  });
  const id = v.parse(CREATED, created.body).attendee.id;
  const pupilNames = async () =>
    v
      .parse(
        TEXTS,
        (await api.get(`/api/admin/questions/${pupil}/bookings`)).body,
      )
      .bookings.map(({ free_text }) => free_text);
  return { id, pupil, pupilNames, shop };
};

/** The owner sends the edit form with disco B's line at 0. */
const removeDiscoB = async (fields: Fields) => {
  const booked = await bookedBoth();
  const { id, shop } = booked;
  const sent = await shop.owner.submit(
    `/admin/attendees/${id}/edit`,
    { qty1: "0", ...fields },
    `/admin/attendees/${id}`,
  );
  return { ...booked, sent };
};

/** An API update that keeps only disco A's line, with extra body fields. */
const updateWithoutDiscoB = async (extra: Record<string, unknown>) => {
  const booked = await bookedBoth();
  const { id, shop } = booked;
  const answer = await shop.api.put(`/api/admin/attendees/${id}`, {
    lines: [{ listingId: shop.discoA.id, quantity: 2 }],
    ...extra,
  });
  return { ...booked, answer };
};

/** Disco B has no booking, and only its answer is gone. */
const expectDiscoBRemoved = async ({
  pupilNames,
  shop,
}: Pick<Awaited<ReturnType<typeof bookedBoth>>, "pupilNames" | "shop">) => {
  expect(await attendeeIds(shop.api, shop.discoB)).toEqual([]);
  expect(await pupilNames()).toEqual(["Ava"]);
};

/** API updates that the API refuses: the extra body fields, and the reason. */
const API_REFUSALS: [string, Record<string, unknown>, string][] = [
  [
    "does not say to delete the answers",
    {},
    "A line that the update removes holds answers. Send deleteRemovedAnswers: true to remove it and delete its answers.",
  ],
  [
    "says so with a value that is not true or false",
    { deleteRemovedAnswers: "yes" },
    "deleteRemovedAnswers must be true or false",
  ],
];

describeWithEnv(
  "an edit that removes a line with answers",
  { db: true },
  () => {
    test("the edit form offers the box only when a line holds an answer", async () => {
      const { id, pupil, shop } = await bookedBoth();
      const form = async () =>
        (await shop.owner.get(`/admin/attendees/${id}/edit`)).html;
      expect(await form()).toContain(BOX);

      await shop.api.put(`/api/admin/attendees/${id}`, {
        answers: [shop.discoA, shop.discoB].map((listing) => ({
          freeText: "",
          line: { listing_id: listing.id },
          questionId: pupil,
        })),
      });

      expect(await form()).not.toContain(BOX);
    });

    test("the edit form refuses, says why, and keeps the line and its answers", async () => {
      const { pupilNames, sent } = await removeDiscoB({});

      expect(sent.status).toBe(200);
      expect(textOf(sent.html)).toContain(REFUSED);
      expect(await pupilNames()).toEqual(["Ava", "Ben"]);
    });

    test("with the box ticked, the edit form removes the line and its answer", async () => {
      const removed = await removeDiscoB({ delete_removed_answers: "1" });

      expect(removed.sent.status).toBe(302);
      await expectDiscoBRemoved(removed);
    });

    test("the box does not delete the answers of a line that stays", async () => {
      const { pupilNames } = await removeDiscoB({
        delete_removed_answers: "1",
        qty1: "1",
      });

      expect(await pupilNames()).toEqual(["Ava", "Ben"]);
    });

    for (const [name, extra, reason] of API_REFUSALS) {
      test(`an API update that removes it and ${name} is refused`, async () => {
        const { answer, pupilNames } = await updateWithoutDiscoB(extra);

        expect([answer.status, answer.body]).toEqual([400, { error: reason }]);
        expect(await pupilNames()).toEqual(["Ava", "Ben"]);
      });
    }

    test("an API update with deleteRemovedAnswers removes the line and its answer", async () => {
      const updated = await updateWithoutDiscoB({ deleteRemovedAnswers: true });

      expect(updated.answer.status).toBe(200);
      await expectDiscoBRemoved(updated);
    });
  },
);
