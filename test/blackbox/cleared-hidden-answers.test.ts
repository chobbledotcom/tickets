/** An answer that staff clear, and whose ticket they then unbook. Its
 * original is still a hidden answer: the warning counts it, and the delete
 * removes it. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import {
  book,
  fieldFor,
  openDiscos,
  textOf,
  ticketNames,
  withPupilName,
} from "#test/blackbox/discos.ts";
import {
  confirmDelete,
  HIDDEN,
  hidden,
  tabText,
  withBooking,
} from "#test/blackbox/hidden-answers.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** A booking whose answer staff clear and whose ticket they then unbook: the
 * places and names it books, the ticket of the cleared answer, the quantity
 * fields that unbook it, and the line that the warning shows. */
const CLEARED_THEN_UNBOOKED: [
  string,
  "listing" | "quantity",
  number,
  { ticket: number },
  Record<string, string>,
  string,
][] = [
  [
    "a ticket answer",
    "quantity",
    2,
    { ticket: 2 },
    { qty0: "1" },
    "Pupil name (Disco A, ticket 2) No answer Changed. At booking: &quot;Amy&quot;.",
  ],
  [
    "a listing answer",
    "listing",
    1,
    { ticket: 1 },
    { noqty0: "1", qty0: "0" },
    "Pupil name (Disco A) No answer Changed. At booking: &quot;Ava&quot;.",
  ],
];

describeWithEnv(
  "a cleared answer on a ticket that is no longer booked",
  { db: true },
  () => {
    for (const [
      name,
      level,
      places,
      cleared,
      unbook,
      line,
    ] of CLEARED_THEN_UNBOOKED) {
      test(`${name} that staff clear and then unbook shows in the warning until the owner deletes it`, async () => {
        const shop = await withPupilName(await openDiscos(), undefined, level);
        await book(
          shop,
          [places, 0],
          ticketNames(shop, ["Ava", "Amy"].slice(0, places)),
        );
        const booked = await withBooking(shop);
        const attendeePath = `/admin/attendees/${booked.id}`;
        const listingPage = async () =>
          textOf(
            (await shop.owner.get(`/admin/listing/${shop.discoA.id}/attendees`))
              .html,
          );
        const field = `${fieldFor(shop.question, shop.discoA, cleared)}_at`;
        await shop.owner.submit(
          `${attendeePath}/edit`,
          { [field]: "" },
          attendeePath,
        );
        await shop.owner.submit(`${attendeePath}/edit`, unbook, attendeePath);

        const warned = await tabText(booked);
        const marked = await listingPage();
        const sent = await confirmDelete(booked);

        expect(warned).toContain(
          `Warning ${hidden(1)} ${line} Delete these answers`,
        );
        expect(marked).toContain("(changed)");
        expect(sent.status).toBe(302);
        expect(await tabText(booked)).not.toContain(HIDDEN);
        expect(await listingPage()).not.toContain("(changed)");
      });
    }
  },
);
