// test-groups: run-alone
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { parentAndChildFitGroup } from "#booking/model.ts";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { sql } from "#db/sql.ts";
import {
  customerEdit,
  sharedPairEdit,
} from "#scripts/verify-models/attendee-capacity.ts";
import {
  type Hold,
  seedSlots,
  storedCapacity,
  takePlaces,
} from "#scripts/verify-models/attendee-capacity-seed.ts";
import {
  releaseWithDetachedGuard,
  removeCustomerLines,
  serviceEdit,
} from "#scripts/verify-models/attendee-capacity-service.ts";
import { withSubscriptionDb } from "#scripts/verify-models/subscriptions/environment.ts";
import { sharedGroupCapacity } from "#shared/group-capacity.ts";
import { requireValue } from "#shared/required-value.ts";
import { withDbFault } from "#test-utils/db-fault.ts";

const hold = (
  listingId: number,
  quantity: number,
  packageGroupId = 0,
): Hold => ({
  listingId,
  packageGroupId,
  quantity,
});

/** Count places, ticket lines and stored rows separately. Service holds use
 * places but never count as tickets. A zero-place ticket still has a row. */
const capacity = (held: readonly Hold[], other = 0, service = false) => {
  const bookings = held.toSorted(
    (a, b) => a.listingId - b.listingId || a.packageGroupId - b.packageGroupId,
  );
  const rows = [
    ...bookings.map((row) => ({ ...row, attendeeId: 7 })),
    ...(other > 0 ? [{ ...hold(1, other), attendeeId: 8 }] : []),
  ];
  const listings = [1, 2].map((id) => {
    const onListing = rows.filter((row) => row.listingId === id);
    return {
      id,
      places: onListing.reduce((n, row) => n + row.quantity, 0),
      tickets: onListing.filter(
        (row) => row.quantity > 0 && (!service || row.attendeeId === 8),
      ).length,
    };
  });
  return {
    listings,
    rows: rows.map((row) => ({ ...row, id: expect.any(Number) })),
  };
};

const first = hold(1, 1);
const second = hold(2, 1);
const both = [first, second];
const additions = [second, hold(1, 2)];
const bundled = hold(1, 1, 1);

const samePath = (line: Hold) => (row: Hold) =>
  row.listingId === line.listingId &&
  row.packageGroupId === line.packageGroupId;

/** Every line in these successful edits also fits alone. A refused batch can
 * contain two lines that each fit alone, so give those counts explicitly. */
const ticketEdit = (
  name: string,
  existing: Hold[],
  desired: Hold[],
  options: { inactive?: boolean; other?: number; refused?: number[] } = {},
) => ({
  affected: options.refused ?? desired.map(() => 1),
  commits: options.refused === undefined,
  desired,
  existing,
  inactive: options.inactive ?? false,
  name,
  other: options.other ?? 0,
});

const increase = [hold(1, 2)];
const edits = [
  ticketEdit("adds a new ticket below the limit", [], increase),
  ticketEdit("preserves a hold with room to spare", [first], [first]),
  ticketEdit("increases a hold below the limit", [first], increase),
  ticketEdit("preserves the last place on a full listing", [first], [first], {
    other: 2,
  }),
  ticketEdit("preserves a hold on an inactive listing", [first], [first], {
    inactive: true,
  }),
  ticketEdit("refuses an increase on an inactive listing", [first], increase, {
    inactive: true,
    refused: [0],
  }),
  ticketEdit("credits the old hold at the limit", [first], increase, {
    other: 1,
  }),
  ticketEdit("never credits another ticket's places", [first], [hold(1, 3)], {
    other: 2,
    refused: [0],
  }),
  ticketEdit(
    "counts the preserved hold against a new package line",
    [first],
    [first, hold(1, 3, 1)],
    { refused: [1, 0] },
  ),
  ticketEdit(
    "undoes an earlier insert when the next listing lacks one place",
    [],
    additions,
    { other: 2, refused: [1, 0] },
  ),
  ticketEdit(
    "undoes a deletion and an increase when the new package line fails",
    both,
    [hold(1, 2), hold(1, 2, 1)],
    { refused: [1, 1] },
  ),
  ticketEdit(
    "keeps both package paths when it also increases the second hold",
    [bundled, second],
    [bundled, hold(2, 2), first],
  ),
  ticketEdit("releases only the omitted hold", both, [first]),
  ticketEdit("stores a zero-place row on a full listing", [], [hold(1, 0)], {
    other: 3,
  }),
];

describe("ticket edits on listings with limits three and two", () => {
  for (const edit of edits) {
    it(edit.name, async () => {
      const { existing, desired, other, inactive } = edit;
      const { after, before, committed, lines } = await withSubscriptionDb(
        async () => {
          await seedSlots(existing, false, inactive);
          if (other > 0) await takePlaces(other);
          return customerEdit(desired);
        },
      );
      expect(before).toEqual(capacity(existing, other));
      expect(lines.map(({ affected }) => affected)).toEqual(edit.affected);
      expect(lines.map(({ guarded, line }) => ({ guarded, line }))).toEqual(
        desired.map((row) => {
          const previous = existing.find(samePath(row));
          return {
            guarded: previous?.quantity !== row.quantity,
            line: expect.objectContaining({ ...row, exists: !!previous }),
          };
        }),
      );
      expect(committed).toBe(edit.commits);
      expect(after).toEqual(edit.commits ? capacity(desired, other) : before);
      for (const row of before.rows) {
        if (row.attendeeId === 8 || desired.some(samePath(row))) {
          expect(after.rows).toContainEqual(
            expect.objectContaining({
              attendeeId: row.attendeeId,
              id: row.id,
              listingId: row.listingId,
              packageGroupId: row.packageGroupId,
            }),
          );
        }
      }
    });
  }

  it("does not mistake a failed insert for a capacity refusal", async () => {
    await withSubscriptionDb(async () => {
      await seedSlots([], false);
      // Only the batch has an earlier insert. Each standalone line fits.
      await withDbFault(
        sql`CREATE TRIGGER bad_second_line BEFORE INSERT ON listing_attendees
            WHEN NEW.listing_id = 1 AND EXISTS (
              SELECT 1 FROM listing_attendees WHERE listing_id = 2
            ) BEGIN
              INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
              VALUES (NULL, NEW.attendee_id, 1);
            END`,
        "bad_second_line",
        async () => {
          await expect(customerEdit(additions)).rejects.toThrow(
            "NOT NULL constraint failed: listing_attendees.listing_id",
          );
        },
      );
      expect(await storedCapacity()).toEqual(capacity([]));
    });
  });

  it("refuses to remove the last customer line and keeps the ticket", async () => {
    const { after, before, result } = await removeCustomerLines([first], false);
    expect(result).toEqual({
      listingIds: [],
      reason: "no_lines",
      success: false,
    });
    expect(before.capacity).toEqual(capacity([first]));
    expect(after).toEqual(before);
  });

  it("control: the service exception lets a customer lose the last line", async () => {
    const { after, before, result } = await removeCustomerLines([first], true);
    expect(before.capacity).toEqual(capacity([first]));
    expect(result).toEqual({ success: true });
    expect(after.capacity).toEqual(capacity([]));
  });
});

describe("shared places at the SQL boundary", () => {
  for (const [limit, other] of [
    [1, 0],
    [2, 0],
    [3, 2],
    [3, 1],
    [3, 0],
  ] as const) {
    it(`checks the whole pair with ${other} of ${limit} places taken`, async () => {
      const { after, before, result } = await sharedPairEdit(limit, other);
      const remaining = limit - other;
      const fits = remaining >= 2;
      const parent = requireValue(before.membership.get(1), "Missing parent.");
      const child = requireValue(before.membership.get(2), "Missing child.");
      expect(parent).toEqual([41]);
      expect(child.toSorted()).toEqual([41, 42]);
      const pool = sharedGroupCapacity(
        parent,
        child,
        before.staticCap,
        before.remaining,
      );
      expect(pool).toEqual({ remaining, staticCap: limit });
      expect(parentAndChildFitGroup(pool)).toBe(fits);
      expect(result.lines.map(({ affected }) => affected)).toEqual([1, 1]);
      expect(result.committed).toBe(fits);
      expect(result.before).toEqual(capacity([], other));
      expect(result.after).toEqual(
        fits ? capacity(both, other) : result.before,
      );
      expect(after.remaining).toEqual(
        new Map([
          [41, fits ? remaining - 2 : remaining],
          [42, fits ? 0 : 1],
        ]),
      );
    });
  }
});

describe("service event saves after the first read", () => {
  const visibleHolds = (holds: readonly Hold[]) =>
    holds
      .map(({ listingId, quantity }) => ({ date: null, listingId, quantity }))
      .toSorted((a, b) => a.listingId - b.listingId);

  const saves: [string, Hold[], Hold[]][] = [
    ["release", both, []],
    ["add", [], additions],
    ["resize", both, [hold(1, 3), second]],
  ];
  for (const [action, existing, desired] of saves) {
    it(`saves the new date, name and exact holds on ${action}`, async () => {
      const { after, before, original, outcome } = await serviceEdit(
        existing,
        desired,
      );
      expect(outcome).toBe("saved");
      expect(before).toEqual(original);
      expect(before.details?.date).toBe("2026-04-01");
      expect(before.capacity).toEqual(capacity(existing, 0, true));
      expect(after.capacity).toEqual(capacity(desired, 0, true));
      expect(after.details?.blob).not.toBe(before.details?.blob);
      expect(after.details?.date).toBe("2026-04-03");
      expect(after.event).toMatchObject({
        bookings: visibleHolds(desired),
        date: "2026-04-03",
        name: "Draft",
      });
    });
  }

  for (const [change, winner, date, holds] of [
    ["changed", "Winner", "2026-04-02", [hold(2, 2)]],
    ["date", "Original", "2026-04-02", both],
    ["holds", "Original", "2026-04-01", [hold(1, 2), second]],
    ["no-op", "Original", "2026-04-01", both],
    ["aba", "Original", "2026-04-01", both],
  ] as const) {
    it(`rejects a stale release after ${change} and keeps the winner`, async () => {
      const { after, before, original, outcome } = await serviceEdit(
        both,
        [],
        change,
      );
      expect(outcome).toBe("stale");
      expect(before.details?.date).toBe(date);
      expect(before.event).toMatchObject({
        bookings: visibleHolds(holds),
        date,
        name: winner,
      });
      expect(before.capacity).toEqual(capacity(holds, 0, true));
      expect(before.details?.blob === original.details?.blob).toBe(
        change === "date" || change === "holds",
      );
      const saved = requireValue(before.event, "Missing saved event.");
      const initial = requireValue(original.event, "Missing initial event.");
      const revision = servicingStateRevision(initial);
      if (change === "no-op" || change === "aba") {
        expect(servicingStateRevision(saved)).toBe(revision);
      } else {
        expect(servicingStateRevision(saved)).not.toBe(revision);
      }
      expect(after).toEqual(before);
    });
  }

  it("control: a separate revision check lets a stale tab erase both holds", async () => {
    const { after, before, original, outcome } =
      await releaseWithDetachedGuard(both);
    expect(before.event).toEqual(original.event);
    expect(before.details?.blob).not.toBe(original.details?.blob);
    expect(before.capacity).toEqual(capacity(both, 0, true));
    expect(outcome).toBe("saved");
    expect(after.event?.name).toBe("Draft");
    expect(after.capacity).toEqual(capacity([]));
  });

  it("guards a new hold that no original line write can detect", async () => {
    const { after, before, original, outcome } = await serviceEdit(
      [first],
      [],
      "extra-hold",
    );
    expect(outcome).toBe("stale");
    expect(before.details).toEqual(original.details);
    expect(before.capacity).toEqual(capacity(both, 0, true));
    expect(after).toEqual(before);
  });

  it("keeps a concurrent deletion and releases both places", async () => {
    const { after, before, outcome } = await serviceEdit(both, [], "deleted");
    expect(outcome).toBe("deleted");
    expect(before).toEqual({
      capacity: capacity([]),
      details: null,
      event: null,
    });
    expect(after).toEqual(before);
  });

  for (const change of ["capacity", "stale-full"] as const) {
    it(`keeps the rival ticket and rolls back the first insert on ${change}`, async () => {
      const { after, before, original, outcome } = await serviceEdit(
        [],
        additions,
        change,
      );
      expect(outcome).toBe(change === "capacity" ? "capacity" : "stale");
      expect(before.event).toEqual(original.event);
      expect(before.details?.blob === original.details?.blob).toBe(
        change === "capacity",
      );
      expect(before.capacity).toEqual(capacity([], 2, true));
      expect(after).toEqual(before);
    });
  }
});
