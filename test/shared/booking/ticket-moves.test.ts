import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  linePair,
  movesThatMoved,
  pairBookingsOf,
  rosterBookings,
  type StoredTicketLine,
  spreadTicketMoves,
  ticketCount,
} from "#booking/ticket-moves.ts";
import { pairKey } from "#shared/keys.ts";

/** One stored line for person 1 on listing 10 unless the test says otherwise. */
const line = (
  id: number,
  quantity: number,
  checkedIn: number,
  extra: Partial<StoredTicketLine> = {},
): StoredTicketLine => ({
  attendee_id: 1,
  checked_in: checkedIn,
  id,
  listing_id: 10,
  quantity,
  ...extra,
});

const move = (count: number) => ({ attendeeId: 1, count, listingId: 10 });

/** The answer one move expects: its count and its pair's post-write owed. */
const answer = (count: number, owedAfter: number) => ({
  ...move(count),
  owedAfter,
});

describe("booking > ticket moves", () => {
  it("admitting fills the first line before the next", () => {
    expect(
      spreadTicketMoves("admit", [line(1, 2, 1), line(2, 3, 0)], [move(3)]),
    ).toEqual({
      changed: [
        { checked_in: 2, id: 1 },
        { checked_in: 2, id: 2 },
      ],
      moved: [answer(3, 1)],
    });
  });

  it("releasing empties the first line before the next", () => {
    expect(
      spreadTicketMoves("release", [line(1, 2, 1), line(2, 3, 3)], [move(2)]),
    ).toEqual({
      changed: [
        { checked_in: 0, id: 1 },
        { checked_in: 2, id: 2 },
      ],
      moved: [answer(2, 3)],
    });
  });
  it("a move answers only what the lines had room for", () => {
    const admitted = spreadTicketMoves("admit", [line(1, 2, 1)], [move(5)]);
    expect(admitted.moved).toEqual([answer(1, 0)]);
    const released = spreadTicketMoves("release", [line(1, 2, 1)], [move(5)]);
    expect(released.moved).toEqual([answer(1, 2)]);
  });

  it("a full line is not changed", () => {
    expect(spreadTicketMoves("admit", [line(1, 2, 2)], [move(1)])).toEqual({
      changed: [],
      moved: [answer(0, 0)],
    });
  });

  it("two moves on the same lines see each other's tickets", () => {
    const { changed, moved } = spreadTicketMoves(
      "admit",
      [line(1, 2, 0), line(2, 2, 0)],
      [move(2), move(2)],
    );
    expect(moved).toEqual([answer(2, 0), answer(2, 0)]);
    expect(changed).toEqual([
      { checked_in: 2, id: 1 },
      { checked_in: 2, id: 2 },
    ]);
  });

  it("a move touches only its own person and listing", () => {
    const lines = [
      line(1, 2, 0, { attendee_id: 2 }),
      line(2, 2, 0, { listing_id: 11 }),
      line(3, 2, 0),
    ];
    const { changed, moved } = spreadTicketMoves("admit", lines, [move(1)]);
    expect(moved).toEqual([answer(1, 1)]);
    expect(changed).toEqual([{ checked_in: 1, id: 3 }]);
  });

  it("a move with no lines answers zero moved and zero owed", () => {
    expect(spreadTicketMoves("admit", [], [move(2)]).moved).toEqual([
      answer(0, 0),
    ]);
  });

  it("a negative count throws instead of writing it", () => {
    expect(() =>
      spreadTicketMoves("admit", [line(1, 2, 0)], [move(-1)]),
    ).toThrow("Invalid ticket count: -1");
  });

  it("a fractional count throws instead of writing it", () => {
    expect(() =>
      spreadTicketMoves("admit", [line(1, 2, 0)], [move(0.5)]),
    ).toThrow("Invalid ticket count: 0.5");
  });

  it("a zero count stays valid and moves nothing", () => {
    const { changed, moved } = spreadTicketMoves(
      "admit",
      [line(1, 2, 0)],
      [move(0)],
    );
    expect(changed).toEqual([]);
    expect(moved).toEqual([answer(0, 2)]);
  });

  it("counts the tickets a set of moves covers", () => {
    expect(ticketCount([move(2), move(0), move(3)])).toBe(5);
  });

  it("keeps only the moves that moved some tickets", () => {
    const zero = answer(0, 2);
    const one = answer(1, 1);
    const two = answer(2, 0);
    expect(movesThatMoved([zero, one, two])).toEqual([one, two]);
  });
});

describe("booking > pair bookings", () => {
  it("keeps zero counts for rows with no live tickets", () => {
    const rows = [
      { checked_in: 0, id: 1, listing_id: 10, quantity: 0, refunded: false },
      { checked_in: 1, id: 1, listing_id: 11, quantity: 2, refunded: true },
    ];
    expect(rosterBookings(rows)).toEqual(
      new Map([
        [pairKey(1, 10), { checked_in: 0, quantity: 0 }],
        [pairKey(1, 11), { checked_in: 0, quantity: 0 }],
      ]),
    );
  });

  it("adds up each asked pair's lines, and only that pair's", () => {
    const bookings = pairBookingsOf(
      [
        { attendeeId: 1, listingId: 10 },
        { attendeeId: 2, listingId: 10 },
      ],
      [
        line(1, 2, 1),
        line(2, 3, 2),
        line(3, 4, 4, { attendee_id: 2 }),
        line(4, 9, 9, { listing_id: 11 }),
      ],
    );
    expect([...bookings]).toEqual([
      [pairKey(1, 10), { checked_in: 3, quantity: 5 }],
      [pairKey(2, 10), { checked_in: 4, quantity: 4 }],
    ]);
  });

  it("answers an empty booking for a pair with no line", () => {
    expect(pairBookingsOf([{ attendeeId: 7, listingId: 10 }], [])).toEqual(
      new Map([[pairKey(7, 10), { checked_in: 0, quantity: 0 }]]),
    );
  });

  it("keys a pair by person, then listing", () => {
    expect(pairKey(3, 12)).toBe("3:12");
  });

  it("reads a booking line's person and listing", () => {
    expect(linePair({ id: 3, listing_id: 12 })).toEqual({
      attendeeId: 3,
      listingId: 12,
    });
  });
});
