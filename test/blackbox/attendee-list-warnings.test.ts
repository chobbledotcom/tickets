/** The warnings summary on the lists of attendees: the attendees page and a
 * listing's attendees tab name each attendee with warnings, and what is
 * wrong. The summary covers the whole booking of each attendee. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import {
  addGlowPack,
  book,
  type Discos,
  openDiscos,
  textOf,
} from "#test/blackbox/discos.ts";
import {
  bookedThree,
  hidden,
  type Shop,
  setQuantity,
} from "#test/blackbox/hidden-answers.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createPaidTestAttendee } from "#test-utils/db-helpers/attendee-payments.ts";

/** The lists of attendees that sum up their warnings, and their paths. */
const LIST_PAGES: [string, (shop: Shop) => string, string][] = [
  [
    "the attendees page",
    () => "/admin/attendees",
    "1 attendee on this page has warnings about their whole booking",
  ],
  [
    "a listing's attendees tab",
    (shop) => `/admin/listing/${shop.discoA.id}/attendees`,
    "1 attendee has warnings about their whole booking",
  ],
];

/** The summary words on a listing's attendees tab. */
const ROSTER_SUMMARY = "attendee has warnings about their whole booking";

/** The text of a listing's attendees tab, with the query `query`. */
const rosterText = async (
  { owner }: Discos,
  listing: { id: number },
  query = "",
) =>
  textOf(
    (await owner.get(`/admin/listing/${listing.id}/attendees${query}`)).html,
  );

/** The warning about a listing booked without its Glow Pack. */
const withoutGlowPack = (parent: string) =>
  `${parent} needs one of its child listings booked too (Glow Pack). Add one on the attendee's Edit tab.`;

describeWithEnv(
  "the warnings summary on a list of attendees",
  { db: true },
  () => {
    for (const [list, path, summary] of LIST_PAGES) {
      test(`${list} names each attendee with warnings, and what is wrong`, async () => {
        const shop = await bookedThree();
        await setQuantity(shop, 2);

        const page = textOf((await shop.owner.get(path(shop))).html);

        expect(page).toContain(`${summary} PTA Parent ${hidden(1)}`);
      });

      test(`${list} shows no warnings summary when no attendee has one`, async () => {
        const shop = await bookedThree();

        const page = textOf((await shop.owner.get(path(shop))).html);

        expect(page).not.toContain("has warnings");
      });
    }

    test("the listing warning summary names an attendee whatever the check-in choice shows", async () => {
      const shop = await bookedThree();
      await setQuantity(shop, 2);

      const checkedIn = await rosterText(shop, shop.discoA, "?filter=in");

      expect(checkedIn).toContain(
        `1 ${ROSTER_SUMMARY} PTA Parent ${hidden(1)}`,
      );
    });

    test("a listing's warning summary names a warning about another listing in the booking", async () => {
      const shop = await openDiscos();
      await book(shop, [1, 1], {});

      await addGlowPack(shop, [shop.discoA]);

      expect(await rosterText(shop, shop.discoB)).toContain(
        `1 ${ROSTER_SUMMARY} PTA Parent ${withoutGlowPack("Disco A")}`,
      );
    });

    test("a listing's warning summary names only the attendees of the chosen date", async () => {
      const shop = await openDiscos();
      const fair = await addListing(shop.api, {
        listing_type: "daily",
        max_attendees: 10,
        name: "Daily Fair",
      });
      for (const [date, name] of [
        ["2027-01-02", "Day One Buyer"],
        ["2027-01-04", "Day Two Buyer"],
      ]) {
        await shop.api.post("/api/admin/attendees", {
          lines: [{ date, listingId: fair.id, quantity: 1 }],
          name,
        });
      }
      await addGlowPack(shop, [fair]);

      const firstDay = await rosterText(shop, fair, "?date=2027-01-02");

      expect(firstDay).toContain(
        `1 ${ROSTER_SUMMARY} Day One Buyer ${withoutGlowPack("Daily Fair")}`,
      );
      expect(firstDay).not.toContain("Day Two Buyer");
    });

    test("a listing's warning summary names an attendee under Failed Payments", async () => {
      const shop = await openDiscos();
      const paid = await addListing(shop.api, {
        max_attendees: 10,
        name: "Paid Disco",
        unit_price: 300,
      });
      await createPaidTestAttendee(paid.id, "Unpaid", "u@example.com", "", 300);

      await addGlowPack(shop, [paid]);

      const page = await rosterText(shop, paid);
      expect(page).toContain("Failed Payments");
      expect(page).toContain(
        `1 ${ROSTER_SUMMARY} Unpaid ${withoutGlowPack("Paid Disco")}`,
      );
    });
  },
);
