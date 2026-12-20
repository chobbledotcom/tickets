/** An edit that removes a booking line which holds answers. The save refuses,
 * unless the owner ticks the box that deletes those answers. Nothing is lost
 * by accident. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { requireValue } from "#shared/required-value.ts";
import { checkAdminPage } from "#test/blackbox/admin-reads/shop.ts";
import {
  attendeeIds,
  attendeePage,
  book,
  openDiscos,
  textOf,
  ticketNames,
  withPupilName,
} from "#test/blackbox/bookings/discos.ts";
import type { Fields } from "#test/blackbox/driver.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** The refusal, as the page text holds it: the page escapes each quote. */
const REFUSED =
  "A listing that you removed has answers. To remove it and delete its answers, tick &quot;Delete the answers for removed listings&quot;.";

/** A parent books two places on disco A and one on disco B, with a name for
 * each. */
const bookedBoth = async () => {
  const shop = await withPupilName(await openDiscos(), undefined, "quantity");
  await book(shop, [2, 1], ticketNames(shop, ["Ava", "Amy"], ["Ben"]));
  const id = requireValue(
    (await attendeeIds(shop.api, shop.discoA))[0],
    "Disco A has no booking",
  );
  return { id, shop };
};

/** The owner sends the edit form with disco B's line at 0. */
const removeDiscoB = async (fields: Fields) => {
  const { id, shop } = await bookedBoth();
  const sent = await shop.owner.submit(
    `/admin/attendees/${id}/edit`,
    { qty1: "0", ...fields },
    `/admin/attendees/${id}`,
  );
  return { id, sent, shop };
};

/** An API update that keeps only disco A's line, with extra body fields. */
const updateWithoutDiscoB = async (extra: Record<string, unknown>) => {
  const { id, shop } = await bookedBoth();
  const answer = await shop.api.put(`/api/admin/attendees/${id}`, {
    lines: [{ listingId: shop.discoA.id, quantity: 2 }],
    ...extra,
  });
  return { answer, shop };
};

/** API updates that the API refuses: the extra body fields, and the reason. */
const API_REFUSALS: [string, Record<string, unknown>, number, string][] = [
  [
    "does not say to delete the answers",
    {},
    409,
    "A line that the update removes holds answers. Send deleteRemovedAnswers: true to remove it and delete its answers.",
  ],
  [
    "says so with a value that is not true or false",
    { deleteRemovedAnswers: "yes" },
    422,
    "deleteRemovedAnswers must be true or false",
  ],
];

describeWithEnv(
  "an edit that removes a line with answers",
  { db: true },
  () => {
    it("is refused, says why, and keeps the line and its answers", async () => {
      const { sent, shop } = await removeDiscoB({});

      expect(sent.status).toBe(409);
      expect(textOf(sent.html)).toContain(REFUSED);
      expect(await attendeePage(shop)).toContain(
        "Pupil name (Disco B, item 1) Ben",
      );
    });

    it("with the box ticked, removes the line but keeps the original answer in history", async () => {
      const { id, sent, shop } = await removeDiscoB({
        delete_removed_answers: "1",
      });

      expect(sent.status).toBe(303);
      const html = await checkAdminPage(shop.owner)(
        `/admin/attendees/${id}`,
        3,
        "Ben",
      );
      const page = textOf(html);
      expect(page).toContain(
        "Pupil name (Disco A, item 1) Ava Pupil name (Disco A, item 2) Amy",
      );
      expect(page).toContain(
        "Pupil name (Disco B, item 1) Ben No longer in the order",
      );
    });

    it("the box does not delete the answers of a line that stays", async () => {
      const { shop } = await removeDiscoB({
        delete_removed_answers: "1",
        qty1: "1",
      });

      expect(await attendeePage(shop)).toContain(
        "Pupil name (Disco B, item 1) Ben",
      );
    });

    for (const [name, extra, status, reason] of API_REFUSALS) {
      it(`an API update that removes it and ${name} is refused`, async () => {
        const { answer, shop } = await updateWithoutDiscoB(extra);

        expect([answer.status, answer.body]).toEqual([
          status,
          { error: reason },
        ]);
        expect(await attendeePage(shop)).toContain(
          "Pupil name (Disco B, item 1) Ben",
        );
      });
    }

    it("an API update with deleteRemovedAnswers removes the line but keeps the original answer in history", async () => {
      const { answer, shop } = await updateWithoutDiscoB({
        deleteRemovedAnswers: true,
      });

      expect(answer.status).toBe(200);
      expect(await attendeeIds(shop.api, shop.discoB)).toEqual([]);
      expect(await attendeePage(shop)).toContain(
        "Pupil name (Disco B, item 1) Ben No longer in the order",
      );
    });
  },
);
