/** A free order that answers a question for the whole booking and a question
 * for each listing keeps both kinds of answer. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import {
  addQuestion,
  book,
  openDiscos,
  pupilNames,
  storedTexts,
  withPupilName,
} from "#test/blackbox/discos.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("answers of a free order", { db: true }, () => {
  test("keeps the booking note and the answer for each listing", async () => {
    const shop = await withPupilName(await openDiscos());
    const note = await addQuestion(shop.owner, "Booking note", "booking");

    const sent = await book(shop, [1, 1], {
      ...pupilNames(shop, "Ava", "Ben"),
      [`question${note}`]: "Call first",
    });

    expect(sent.status).toBe(302);
    expect((await storedTexts(shop.api, shop.question)).toSorted()).toEqual([
      "Ava",
      "Ben",
    ]);
    expect(await storedTexts(shop.api, note)).toEqual(["Call first"]);
  });
});
