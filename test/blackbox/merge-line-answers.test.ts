/** A merge of two attendees who booked the same listing keeps the answer of
 * the booking that the operator chooses. A replaced target row keeps its
 * original answer as history. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import { addQuestion, openDiscos, textOf } from "#test/blackbox/discos.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const CREATED = v.object({ attendee: v.object({ id: v.number() }) });

const CHOICES: [string, string, string][] = [
  ["keep_target", "Ava", "Ben"],
  ["take_source", "Ben", "Ava, Ben"],
];

describeWithEnv("listing answers in a merge", { db: true }, () => {
  for (const [choice, kept, dropped] of CHOICES) {
    test(`keeps only the answer of the booking that ${choice} keeps`, async () => {
      const { api, discoA, owner } = await openDiscos();
      const line = await addQuestion(owner, "Listing note", "listing");
      const book = async (name: string, freeText: string) =>
        v.parse(
          CREATED,
          (
            await api.post("/api/admin/attendees", {
              answers: [
                { freeText, line: { listing_id: discoA.id }, questionId: line },
              ],
              lines: [{ listingId: discoA.id, quantity: 1 }],
              name,
              ticketToken: `token-${name}`,
            })
          ).body,
        ).attendee.id;
      const target = await book("Target", "Ava");
      await book("Source", "Ben");
      const attendee = `/admin/attendees/${target}`;

      const merged = await owner.submit(
        `${attendee}/actions?token=token-Source`,
        { [`booking${discoA.id}:null:0:0`]: choice },
        `${attendee}/merge`,
      );

      expect(merged.status).toBe(302);
      const page = textOf((await owner.get(attendee)).html);
      expect(page).toContain(`Listing note (Disco A) ${kept}`);
      expect(page).not.toContain(dropped);
      expect(page).not.toContain("Changed");
    });
  }
});
