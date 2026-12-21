import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { decideScan } from "#routes/admin/scan-decision.ts";
import { testTokenEntry } from "#test-utils/factories.ts";

const scope = new Set([1, 2]);
const guest = testTokenEntry({
  attendee: { listing_id: 2 },
  listing: { id: 2 },
});

it("admits one at a time until all three places are in", () => {
  for (const checked of [0, 1, 2, 3]) {
    const rows = [
      testTokenEntry({ attendee: { checked_in: checked, quantity: 3 } }),
    ];
    const ask = { entries: rows, force: false, scope };
    const decision = decideScan(ask, false, false, 1);
    if (checked === 3) {
      expect(decision).toEqual({ kind: "already_checked_in", live: rows });
    } else {
      expect(decision).toEqual({
        kind: "admit",
        remaining: 2 - checked,
        rows,
        units: [{ rows, tickets: 1 }],
      });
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
      const rows = [pair, single];
      const ask = { entries: [pair, guest, single], force: false, scope };
      const places = ["first", "second", "third"].slice(first + last);
      if (places.length > 1) {
        expect(decideScan(ask, false, false)).toEqual({
          kind: "select_quantity",
          max: places.length,
          rows,
        });
      }
      for (const count of [1, 2, 3, 4, 5]) {
        const partyPicks = places.slice(0, count);
        const atParty = { rows, tickets: partyPicks.length };
        const atGuest = { rows: [guest], tickets: 1 };
        for (const checkEvery of [false, true]) {
          const includeGuest = checkEvery || places.length === 0;
          const units = [
            ...(places.length === 0 ? [] : [atParty]),
            ...(includeGuest ? [atGuest] : []),
          ];
          expect(decideScan(ask, checkEvery, false, count)).toEqual({
            kind: "admit",
            remaining: places.slice(count).length + Number(!includeGuest),
            rows: units.flatMap((unit) => unit.rows),
            units,
          });
        }
      }
    });
  }
}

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
