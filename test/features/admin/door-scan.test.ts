import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { decideScan } from "#features/admin/scan-decision.ts";
import { testTokenEntry } from "#test-utils/factories.ts";

const scope = new Set([1, 2]);
const guest = testTokenEntry({
  attendee: { listing_id: 2 },
  listing: { id: 2 },
});

const checkedGuest = testTokenEntry({
  attendee: { checked_in: 1, listing_id: 2 },
  listing: { id: 2 },
});

type Party = (typeof guest)[];

const expectedPick = (
  party: Party,
  entries: Party,
  places: string[],
  rows: Party,
  includeGuest: boolean,
  later: number,
  count: number | undefined,
) => {
  if (rows.length === 0) return { kind: "already_checked_in", live: entries };
  if (count === undefined && places.length > 1)
    return { kind: "select_quantity", max: places.length, rows };
  const pick = count ?? 1;
  const tickets = places.slice(0, pick).length;
  return {
    kind: "admit",
    remaining: places.slice(pick).length + later,
    rows,
    units: [
      ...(tickets ? [{ rows: party, tickets }] : []),
      ...(includeGuest ? [{ rows: [guest], tickets: 1 }] : []),
    ],
  };
};

/** Put the guest between split rows. A fully admitted first row must not
 * move the party behind the guest. */
const expectPicks = (
  party: (typeof guest)[],
  checked: number,
  other: typeof guest | null,
) => {
  const entries = other === null ? party : party.toSpliced(1, 0, other);
  for (const row of entries) Object.freeze(row.attendee);
  const ask = { entries, force: false, scope };
  const places = ["first", "second", "third"].slice(checked);
  for (const checkEvery of [false, true]) {
    const includeGuest = other === guest && (checkEvery || places.length === 0);
    const later = Number(other === guest && !includeGuest);
    const rows = [
      ...(places.length === 0 ? [] : party),
      ...(includeGuest ? [guest] : []),
    ];
    for (const count of [undefined, 1, 2, 3, 4, 5]) {
      const decision = decideScan(ask, checkEvery, false, count);
      expect(decision).toEqual(
        expectedPick(party, entries, places, rows, includeGuest, later, count),
      );
    }
  }
};

it("caps each pick on a three-place ticket before and after the guest enters", () => {
  for (const checked of [0, 1, 2, 3]) {
    const row = testTokenEntry({
      attendee: { checked_in: checked, quantity: 3 },
    });
    for (const other of [null, guest, checkedGuest]) {
      expectPicks([row], checked, other);
    }
  }
});

for (const first of [0, 1, 2]) {
  for (const last of [0, 1]) {
    it(`caps every pick with ${first} of the pair and ${last} of the single ticket already in`, () => {
      const pair = testTokenEntry({
        attendee: { checked_in: first, quantity: 2 },
      });
      const single = testTokenEntry({
        attendee: { checked_in: last, parent_listing_id: 2 },
        parentListingId: 2,
      });
      for (const other of [null, guest, checkedGuest]) {
        expectPicks([pair, single], first + last, other);
      }
    });
  }
}

it("checks the refund, door and ID rules before it asks for a quantity", () => {
  const attendee = { quantity: 3 };
  const held = testTokenEntry({ attendee, listing: { nonTransferable: true } });
  const item = testTokenEntry({ attendee, listing: { purchaseOnly: true } });
  const refunded = testTokenEntry({
    attendee: { ...attendee, refunded: true },
  });
  const ask = (row: typeof guest) => ({ entries: [row], force: false, scope });
  expect(decideScan(ask(refunded), false, false)).toEqual({ kind: "refunded" });
  expect(decideScan(ask(item), false, false)).toEqual({
    kind: "wrong_listing",
  });
  expect(decideScan(ask(held), false, false)).toEqual({
    kind: "verify_id",
    rows: [held],
  });
  expect(decideScan(ask(held), false, true, 1)).toEqual({
    kind: "admit",
    remaining: 2,
    rows: [held],
    units: [{ rows: [held], tickets: 1 }],
  });
});

it("holds the entire group for ID and excludes a refunded row from its pick", () => {
  const listing = { id: 1, nonTransferable: true };
  const held = testTokenEntry({
    attendee: { checked_in: 2, quantity: 3 },
    listing,
  });
  const refunded = testTokenEntry({
    attendee: { parent_listing_id: 2, refunded: true },
    listing,
    parentListingId: 2,
  });
  const ask = { entries: [guest, held, refunded], force: true, scope };
  const rows = [guest, held];
  expect(decideScan(ask, true, false, 5)).toEqual({ kind: "verify_id", rows });
  expect(decideScan(ask, true, true, 5)).toEqual({
    kind: "admit",
    remaining: 0,
    rows,
    units: [
      { rows: [guest], tickets: 1 },
      { rows: [held], tickets: 1 },
    ],
  });
});
