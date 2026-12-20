import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  affectedBookings,
  itemChangesFor,
} from "#shared/stock/catalogue-impact.ts";
import { bookingNeedsFor } from "#shared/stock/kit-counts.ts";
import { stockKitLink } from "#test/shared/stock/stock-measure-fixtures.ts";

const item = (id: number) => ({ id, name: `Part ${id}`, sku: `P${id}` });
const link = (
  stockItemId: number,
  quantityRequired: number,
  listingId = 10,
) => ({
  listingId,
  quantityRequired,
  stockItemId,
});
const part = (parent: number, child: number, quantityRequired: number) =>
  stockKitLink(parent, child, { quantityRequired });
const needed = (id: number, quantity: number) => ({ ...item(id), quantity });
const items = [4, 2, 3, 1].map(item);

describe("Stock needed for a booking", () => {
  it("adds required paths before the direct minimum and expands the shared part once", () => {
    const kits = [part(1, 3, 3), part(2, 3, 1), part(3, 4, 2)];
    const direct = [link(1, 2), link(2, 1), link(3, 5), link(4, 1)];
    const needs = bookingNeedsFor(items, direct, kits, []);
    const expected = {
      items: [needed(1, 4), needed(2, 2), needed(3, 14), needed(4, 28)],
      kind: "items",
      pools: [],
    };
    expect(needs(10, 2)).toEqual(expected);
    const reverse = bookingNeedsFor(
      items,
      direct.toReversed(),
      kits.toReversed(),
      [],
    );
    expect(reverse(10, 2)).toEqual(expected);
    expect(needs(10, 1)).toEqual({
      items: [needed(1, 2), needed(2, 1), needed(3, 7), needed(4, 14)],
      kind: "items",
      pools: [],
    });
  });

  it("uses the larger direct count for the next level and skips optional branches", () => {
    const needs = bookingNeedsFor(
      items,
      [link(1, 1), link(2, 3)],
      [
        part(1, 2, 2),
        part(2, 3, 4),
        stockKitLink(1, 4, { requiredInKit: false }),
        part(4, 3, 20),
      ],
      [],
    );
    expect(needs(10, 3)).toEqual({
      items: [needed(1, 3), needed(2, 9), needed(3, 36)],
      kind: "items",
      pools: [],
    });
    expect(needs(11, 3)).toEqual({ items: [], kind: "items", pools: [] });
  });

  it("isolates a broken kit or absent item from a second listing", () => {
    const direct = [link(1, 1), link(4, 2, 11)];
    for (const kits of [
      [part(1, 2, 1), part(2, 1, 1)],
      [part(1, 5, 1)],
      [part(1, 2, 1_000), part(2, 3, 1_000), part(3, 4, 1_000)],
    ]) {
      const needs = bookingNeedsFor(items, direct, kits, []);
      expect(needs(10, 10_000_000)).toEqual({ kind: "broken" });
      expect(needs(11, 2)).toEqual({
        items: [needed(4, 4)],
        kind: "items",
        pools: [],
      });
    }
  });

  it("stops a proposed link when its nested kit count exceeds the safe integer limit", () => {
    const chain = [1, 2, 3, 4, 5].map((id) => part(id, id + 1, 1_000));
    const changes = itemChangesFor(
      {
        childId: 10,
        parentId: 1,
        quantityRequired: 10,
        table: "stock_item_listings",
      },
      [[...items, item(5), item(6)], [], chain],
    );
    expect(changes(10)).toBe("count_overflow");
  });

  it("refuses an unsafe booking total on either side of a change", () => {
    const booking = {
      attendeeId: 2,
      date: "",
      endAt: null,
      listingAttendeeId: 3,
      listingId: 10,
      listingName: "Tent",
      quantity: 10,
      startAt: null,
    };
    const large = 1_000 ** 5;
    for (const [beforeRequired, afterRequired] of [
      [large, 1],
      [1, large],
    ] as const) {
      const changes = () => [
        {
          afterRequired,
          beforeRequired,
          resourceId: 4,
          resourceKind: "item" as const,
          resourceName: "Pins",
        },
      ];
      expect(affectedBookings([booking], [10], changes)).toBe("count_overflow");
    }
  });

  it("keeps a pool separate from a kit with the same id and rejects an unsafe total", () => {
    const pool = { id: 1, name: "Speakers" };
    const linkToPool = { poolId: pool.id, poolName: pool.name };
    const quantityRequired = Number.MAX_SAFE_INTEGER;
    const needs = bookingNeedsFor(
      items,
      [link(1, 3)],
      [part(1, 2, 2)],
      [
        { ...linkToPool, listingId: 10, quantityRequired },
        { ...linkToPool, listingId: 11, quantityRequired: 4 },
      ],
    );
    expect(needs(10, 2)).toEqual({ kind: "broken" });
    expect(needs(10, 1)).toEqual({
      items: [needed(1, 3), needed(2, 6)],
      kind: "items",
      pools: [{ ...pool, quantity: quantityRequired }],
    });
    expect(needs(11, 3)).toEqual({
      items: [],
      kind: "items",
      pools: [{ ...pool, quantity: 12 }],
    });
  });

  it("reports an unsafe booking total even when the part has no children", () => {
    const needs = bookingNeedsFor(
      items,
      [link(2, Number.MAX_SAFE_INTEGER)],
      [],
      [],
    );
    expect(needs(10, 1)).toEqual({
      items: [needed(2, Number.MAX_SAFE_INTEGER)],
      kind: "items",
      pools: [],
    });
    expect(needs(10, 2)).toEqual({ kind: "broken" });
  });
});
