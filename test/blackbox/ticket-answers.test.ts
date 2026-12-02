/** A free-text question that asks once for each ticket. A line of quantity 2
 * owes two answers. The booking page offers a field for each ticket that a
 * line takes, the submit refuses a missing or an extra answer, and the
 * owner reads each answer under its line and ticket. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import {
  attendeeIds,
  attendeePage,
  book,
  bookAndRead,
  openDiscos,
  textOf,
  ticketNames,
  withPupilName,
} from "#test/blackbox/discos.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const HEADING = "Answers for each listing";

/** The answers that the admin API lists for a question. */
const QUESTION_BOOKINGS = v.object({
  bookings: v.array(
    v.object({ free_text: v.string(), line: v.object({ ticket: v.number() }) }),
  ),
});

const ticketShop = async () =>
  withPupilName(await openDiscos(), undefined, "quantity");

/** A parent books two tickets of disco A, named Ava and Amy. Gives back the
 * shop and the owner's edit that sets the line's quantity. */
const bookedTwo = async () => {
  const shop = await ticketShop();
  await book(shop, [2, 0], ticketNames(shop, ["Ava", "Amy"]));
  const [id] = await attendeeIds(shop.api, shop.discoA);
  const setQuantity = (quantity: string) =>
    shop.owner.submit(
      `/admin/attendees/${id}/edit`,
      { qty0: quantity },
      `/admin/attendees/${id}`,
    );
  return { setQuantity, shop };
};

/** Orders that the form refuses: the places booked on each disco, the names
 * typed for disco A, and the message the refusal shows. */
const REFUSED: [string, [number, number], string[], string][] = [
  [
    "leaves out a ticket's answer",
    [2, 0],
    ["Ava"],
    "Please answer: Pupil name (Disco A, ticket 2)",
  ],
  [
    "answers a ticket that the order does not take",
    [1, 0],
    ["Ava", "Amy"],
    "You did not book this, so clear its answer: Pupil name (Disco A, ticket 2)",
  ],
];

describeWithEnv(
  "a question that asks once for each ticket",
  { db: true },
  () => {
    test("keeps one answer for each ticket, and the attendee page shows each under its line and ticket", async () => {
      const shop = await ticketShop();

      const sent = await book(
        shop,
        [2, 1],
        ticketNames(shop, ["Ava", "Amy"], ["Ben"]),
      );

      expect(sent.status).toBe(302);
      expect(await attendeePage(shop)).toContain(
        `${HEADING} Pupil name (Disco A, ticket 1) Ava Pupil name (Disco A, ticket 2) Amy Pupil name (Disco B, ticket 1) Ben`,
      );
    });

    test("keeps two tickets that share a name", async () => {
      const shop = await ticketShop();

      await book(shop, [2, 0], ticketNames(shop, ["Sam", "Sam"]));

      expect(await attendeePage(shop)).toContain(
        "Pupil name (Disco A, ticket 1) Sam Pupil name (Disco A, ticket 2) Sam",
      );
    });

    for (const [name, counts, forA, message] of REFUSED) {
      test(`an order that ${name} is refused, names the ticket, and books nothing`, async () => {
        const shop = await ticketShop();

        const page = await bookAndRead(shop, counts, ticketNames(shop, forA));

        expect(textOf(page)).toContain(message);
        expect(await attendeeIds(shop.api, shop.discoA)).toEqual([]);
      });
    }

    test("a blank field for a ticket that the order does not take is no answer", async () => {
      const shop = await ticketShop();

      const sent = await book(
        shop,
        [1, 0],
        ticketNames(shop, ["Ava", "  "], ["", ""]),
      );

      expect(sent.status).toBe(302);
      expect(await attendeePage(shop)).toContain(
        `${HEADING} Pupil name (Disco A, ticket 1) Ava`,
      );
    });

    test("an admin who lowers a line's quantity keeps the answer of the dropped ticket, marked, and raising it shows the answer again", async () => {
      const { setQuantity, shop } = await bookedTwo();
      const dropped = "Pupil name (Disco A, ticket 2) Amy No longer booked";

      const lowered = await setQuantity("1");
      const lowPage = await attendeePage(shop);
      const raised = await setQuantity("2");

      expect([lowered.status, raised.status]).toEqual([302, 302]);
      expect(lowPage).toContain(dropped);
      expect(await attendeePage(shop)).toContain(
        "Pupil name (Disco A, ticket 2) Amy",
      );
      expect(await attendeePage(shop)).not.toContain(dropped);
    });

    test("the admin API lists only the answers of tickets that the line still books", async () => {
      const { setQuantity, shop } = await bookedTwo();
      const lowered = await setQuantity("1");
      const listed = v.parse(
        QUESTION_BOOKINGS,
        (await shop.api.get(`/api/admin/questions/${shop.question}/bookings`))
          .body,
      );

      expect(lowered.status).toBe(302);
      expect(
        listed.bookings.map(({ free_text, line }) => [line.ticket, free_text]),
      ).toEqual([[0, "Ava"]]);
    });

    test("after an admin lowers a line's quantity, the attendee table and the CSV show only the answers of tickets that the line still books", async () => {
      const { setQuantity, shop } = await bookedTwo();
      const lowered = await setQuantity("1");
      const table = textOf(
        (await shop.owner.get(`/admin/listing/${shop.discoA.id}/attendees`))
          .html,
      );
      const csv = await shop.owner.get(
        `/admin/listing/${shop.discoA.id}/export`,
      );
      const [header, row] = csv.html.trim().split("\n");

      expect(lowered.status).toBe(302);
      expect([table.includes("Ava"), table.includes("Amy")]).toEqual([
        true,
        false,
      ]);
      expect([
        header?.endsWith(",Pupil name (ticket 1)"),
        row?.endsWith(",Ava"),
      ]).toEqual([true, true]);
    });

    test("the attendee CSV adds a blank ticket column after the booked quantity increases", async () => {
      const { setQuantity, shop } = await bookedTwo();
      const raised = await setQuantity("3");
      expect(raised.status).toBe(302);

      const csv = await shop.owner.get(
        `/admin/listing/${shop.discoA.id}/export`,
      );
      const [header, row] = csv.html.trim().split("\n");

      expect(
        header?.endsWith(
          ",Pupil name (ticket 1),Pupil name (ticket 2),Pupil name (ticket 3)",
        ),
      ).toBe(true);
      expect(row?.endsWith(",Ava,Amy,")).toBe(true);
    });
  },
);
