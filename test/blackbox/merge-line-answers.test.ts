/** A merge of two attendees who booked the same listing keeps the answer of
 * the booking that the operator chooses. A replaced target row keeps its
 * original answer as history, and so does a line the source no longer books. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import type { Api } from "#test/blackbox/api.ts";
import {
  addQuestion,
  type Discos,
  openDiscos,
  textOf,
} from "#test/blackbox/discos.ts";
import type { SeededListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const CREATED = v.object({ attendee: v.object({ id: v.number() }) });

const CHOICES: [string, string, string][] = [
  ["keep_target", "Ava", "Ben"],
  ["take_source", "Ben", "Ava, Ben"],
];

/** A listing that a booking takes one place on, with its "Listing note". */
type NotedLine = [listing: SeededListing, note: string];

/** The API books one place on each line for `name`, with a "Listing note" for
 * each. The ticket token is `token-<name>`. Gives back the attendee number. */
const bookNoted = async (
  api: Api,
  question: number,
  name: string,
  lines: NotedLine[],
): Promise<number> =>
  v.parse(
    CREATED,
    (
      await api.post("/api/admin/attendees", {
        answers: lines.map(([listing, freeText]) => ({
          freeText,
          line: { listing_id: listing.id },
          questionId: question,
        })),
        lines: lines.map(([listing]) => ({
          listingId: listing.id,
          quantity: 1,
        })),
        name,
        ticketToken: `token-${name}`,
      })
    ).body,
  ).attendee.id;

/** The owner merges the attendee with `token-Source` into `target`, with
 * these booking choices, and reads the target's page. */
const mergeSourceInto = async (
  { owner }: Discos,
  target: number,
  choices: Record<string, string>,
) => {
  const attendee = `/admin/attendees/${target}`;
  const merged = await owner.submit(
    `${attendee}/actions?token=token-Source`,
    choices,
    `${attendee}/merge`,
  );
  expect(merged.status).toBe(302);
  return textOf((await owner.get(attendee)).html);
};

describeWithEnv("listing answers in a merge", { db: true }, () => {
  for (const [choice, kept, dropped] of CHOICES) {
    test(`keeps only the answer of the booking that ${choice} keeps`, async () => {
      const shop = await openDiscos();
      const { api, discoA, owner } = shop;
      const line = await addQuestion(owner, "Listing note", "listing");
      const target = await bookNoted(api, line, "Target", [[discoA, "Ava"]]);
      await bookNoted(api, line, "Source", [[discoA, "Ben"]]);

      const page = await mergeSourceInto(shop, target, {
        [`booking${discoA.id}:null:0:0`]: choice,
      });

      expect(page).toContain(`Listing note (Disco A) ${kept}`);
      expect(page).not.toContain(dropped);
      expect(page).not.toContain("Changed");
    });
  }

  test("keeps the original answer of a line that the source no longer books", async () => {
    const shop = await openDiscos();
    const { api, discoA, discoB, owner } = shop;
    const line = await addQuestion(owner, "Listing note", "listing");
    const target = await bookNoted(api, line, "Target", [[discoB, "Cara"]]);
    const source = await bookNoted(api, line, "Source", [
      [discoA, "Ava"],
      [discoB, "Ben"],
    ]);
    const removed = await api.put(`/api/admin/attendees/${source}`, {
      deleteRemovedAnswers: true,
      lines: [{ listingId: discoA.id, quantity: 1 }],
    });
    expect(removed.status).toBe(200);

    const page = await mergeSourceInto(shop, target, {});

    expect(page).toContain("Listing note (Disco A) Ava");
    expect(page).toContain("Listing note (Disco B) Cara");
    expect(page).toContain("Listing note (Disco B) Ben No longer booked");
  });
});
