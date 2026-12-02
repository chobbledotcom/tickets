/** A question that asks once for each listing, on the page of a package that
 * hides its members. A forged answer for a hidden member is refused, and no
 * refusal names that member. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { requireValue } from "#shared/required-value.ts";
import {
  addPartyPack,
  fieldFor,
  openDiscos,
  type PupilShop,
  storedTexts,
  textOf,
  withPupilName,
} from "#test/blackbox/discos.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, type SeededListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** The name of the hidden member. No page or message can show it. */
const SECRET = "Secret Hall";

const NOT_OFFERED =
  "One answer is for something that you did not book. Reload the page and try again.";

/** A "Pupil name" shop with a hidden "Party Pack" of the Secret Hall. */
type HiddenHall = PupilShop & { hall: SeededListing; pack: SeededListing };

const hiddenHall = async (): Promise<HiddenHall> => {
  const discos = await openDiscos();
  const hall = await addListing(discos.api, {
    max_attendees: 20,
    max_quantity: 4,
    name: SECRET,
    unit_price: 0,
  });
  const pack = await addPartyPack(discos, [hall], { hidden: true });
  return { ...(await withPupilName(discos)), hall, pack };
};

/** Forged answer fields that name the hidden member. */
const FORGED: [string, (shop: HiddenHall) => string][] = [
  ["on its own", ({ hall, question }) => fieldFor(question, hall)],
  [
    "in its package",
    ({ hall, pack, question }) =>
      fieldFor(question, hall, { packageId: pack.id }),
  ],
  [
    "as a parent",
    ({ hall, question }) => fieldFor(question, hall, { parent: hall }),
  ],
];

describeWithEnv(
  "a question that asks once for each listing, on a hidden package page",
  { db: true },
  () => {
    for (const [name, field] of FORGED) {
      test(`a forged answer for the hidden member ${name} is refused, and no reply names the member`, async () => {
        const shop = await hiddenHall();
        const path = `/ticket/${shop.pack.slug}`;
        const order = {
          email: "pta@example.com",
          name: "PTA Parent",
          [`packageQuantity${shop.pack.id}`]: "1",
          [field(shop)]: "Zed",
        };
        const buyer = createApp(inProcess);

        const sent = await buyer.submit(path, order);
        const shown = textOf(
          (
            await buyer.get(
              requireValue(
                sent.location,
                "The booking form sent the parent nowhere",
              ),
            )
          ).html,
        );
        const quote = await buyer.submit(
          path,
          order,
          `/calculate/${shop.pack.slug}`,
        );

        expect(shown).toContain(NOT_OFFERED);
        expect(textOf(quote.html).trim()).toBe(NOT_OFFERED);
        expect([shown, quote.html].join(" ")).not.toContain(SECRET);
        expect(await storedTexts(shop.api, shop.question)).toEqual([]);
      });
    }
  },
);
