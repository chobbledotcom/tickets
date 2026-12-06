/** A question that asks once for each listing or once for each ticket, on the
 * page of a package that hides its members. A forged answer for a hidden
 * member is refused, and no refusal names that member. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { requireValue } from "#shared/required-value.ts";
import {
  type AnswerLevel,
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
  "One answer is for something that you did not order. Reload the page and try again.";

/** A "Pupil name" shop with a hidden "Party Pack" of the Secret Hall. */
type HiddenHall = PupilShop & { hall: SeededListing; pack: SeededListing };

const hiddenHall = async (level: AnswerLevel): Promise<HiddenHall> => {
  const discos = await openDiscos();
  const hall = await addListing(discos.api, {
    max_attendees: 20,
    max_quantity: 4,
    name: SECRET,
    unit_price: 0,
  });
  const pack = await addPartyPack(discos, [hall], {
    hidden: true,
    quantity: 2,
  });
  return { ...(await withPupilName(discos, undefined, level)), hall, pack };
};

/** Forged answer fields that name the hidden member, for one ticket. */
const FORGED: [string, (shop: HiddenHall, ticket: number) => string][] = [
  [
    "on its own",
    ({ hall, question }, ticket) => fieldFor(question, hall, { ticket }),
  ],
  [
    "in its package",
    ({ hall, pack, question }, ticket) =>
      fieldFor(question, hall, { packageId: pack.id, ticket }),
  ],
  [
    "as a parent",
    ({ hall, question }, ticket) =>
      fieldFor(question, hall, { parent: hall, ticket }),
  ],
];

/** Each question level, and the ticket that its forged field names. A field
 * for each ticket names the second ticket of the member's two. */
const LEVELS: [string, AnswerLevel, number][] = [
  ["for each listing", "listing", 1],
  ["for each ticket", "quantity", 2],
];

/** Each forged field at each question level. */
const CASES = LEVELS.flatMap(([levelName, level, ticket]) =>
  FORGED.map(([name, field]) => ({ field, level, levelName, name, ticket })),
);

describeWithEnv(
  "a question that asks once for each line, on a hidden package page",
  { db: true },
  () => {
    for (const { field, level, levelName, name, ticket } of CASES) {
      test(`a forged answer ${levelName} for the hidden member ${name} is refused, and no reply names the member`, async () => {
        const shop = await hiddenHall(level);
        const path = `/ticket/${shop.pack.slug}`;
        const order = {
          email: "pta@example.com",
          name: "PTA Parent",
          [`packageQuantity${shop.pack.id}`]: "1",
          [field(shop, ticket)]: "Zed",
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
