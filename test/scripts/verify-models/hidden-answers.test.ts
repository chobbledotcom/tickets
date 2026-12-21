import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { seedTicketAnswers } from "#scripts/verify-models/hidden-answers.ts";
import { withSubscriptionDb } from "#scripts/verify-models/subscriptions/environment.ts";

const storedCopies = (
  current: { id: number } | null,
  original: { textIndex: string } | null,
) => [
  ...(current ? [{ source: "current", unit: 1, value: current.id }] : []),
  ...(original
    ? [{ source: "original", unit: 1, value: original.textIndex }]
    : []),
];

const ticketAnswer = (
  unit: number,
  current: { id: number; text: string } | null,
  original: { text: string } | null,
  hidden: boolean,
) => ({
  answer: current?.text ?? null,
  answerAtBooking: original?.text ?? null,
  hidden,
  stringId: current?.id ?? null,
  unit,
});

it("counts each hidden ticket answer once and deletes only the confirmed version", async () => {
  await withSubscriptionDb(async () => {
    const { amy, ben, confirm, page, setAnswers, stored } =
      await seedTicketAnswers();
    const firstTicket = ticketAnswer(0, ben, ben, false);
    const keep = [
      { source: "current", unit: 0, value: ben.id },
      { source: "original", unit: 0, value: ben.textIndex },
    ];
    const texts = [null, amy, ben];
    const states = [1, 2].flatMap((quantity) =>
      [null, amy].flatMap((original) =>
        texts.map((current) => ({ current, original, quantity })),
      ),
    );
    const expectedPage = (state: (typeof states)[number], hidden: boolean) => {
      const { current, original } = state;
      const detail =
        current || original ? [ticketAnswer(1, current, original, hidden)] : [];
      if (hidden) {
        return {
          booked: [firstTicket],
          counts: new Map([[1, 1]]),
          hidden: detail,
        };
      }
      return {
        booked: [firstTicket, ...detail],
        counts: new Map(),
        hidden: [],
      };
    };
    for (const state of states) {
      const { current, original, quantity } = state;
      await setAnswers(quantity, current, original);
      const copies = storedCopies(current, original);
      const before = [...keep, ...copies];
      const hidden = quantity === 1 && copies.length > 0;
      expect(await page()).toEqual(expectedPage(state, hidden));

      // Try each stale confirmation first. None can remove either copy.
      for (const snapshot of texts.filter((text) => text !== current)) {
        expect(await confirm(snapshot)).toBe(0);
        expect(await stored()).toEqual(before);
      }
      const after = hidden ? keep : before;
      expect(await confirm(current)).toBe(hidden ? copies.length : 0);
      expect(await stored()).toEqual(after);
      expect(await confirm(current)).toBe(0);
      expect(await stored()).toEqual(after);
    }
  });
});

it("restores the original when the current answer delete fails", async () => {
  await withSubscriptionDb(async () => {
    const { amy, ben, confirm, failSecondDelete, setAnswers, stored } =
      await seedTicketAnswers();
    await setAnswers(1, ben, amy);
    const before = await stored();
    expect(before).toContainEqual({
      source: "original",
      unit: 1,
      value: amy.textIndex,
    });
    await failSecondDelete();
    await expect(confirm(ben)).rejects.toThrow("current answer is locked");
    expect(await stored()).toEqual(before);
  });
});
