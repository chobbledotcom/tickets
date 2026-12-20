import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  affectedBookings,
  itemChangesFor,
} from "#shared/stock/catalogue-impact.ts";
import {
  bookingCoverageFor,
  bookingNeedsFor,
  kitPartsFor,
} from "#shared/stock/kit-counts.ts";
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

describe("Shared kit parts", () => {
  it("keeps optional units out of the required total through a shared part", () => {
    const parts = kitPartsFor([
      stockKitLink(1, 2, { quantityRequired: 3, requiredInKit: false }),
      part(1, 3, 2),
      part(2, 3, 1),
      part(3, 4, 2),
    ]);
    expect(parts(1)).toEqual([
      { all: 3, id: 2, required: 0 },
      { all: 5, id: 3, required: 2 },
      { all: 10, id: 4, required: 4 },
    ]);
    expect(parts(4)).toEqual([]);
  });

  it("names the affected item for a loop or an unsafe count", () => {
    const loop = kitPartsFor([part(1, 2, 1), part(2, 1, 1)]);
    const large = kitPartsFor([
      part(1, 2, Number.MAX_SAFE_INTEGER),
      part(2, 3, 2),
    ]);
    expect(() => loop(1)).toThrow("The kit links of stock item 1 form a loop");
    expect(() => large(1)).toThrow(
      "The kit quantity for stock item 3 exceeds the safe integer limit",
    );
  });
});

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

const pool = {
  listingId: 10,
  poolId: 1,
  poolName: "Lights",
  quantityRequired: 1,
};
const claim = (
  id: number,
  stockItemId: number,
  quantity: number,
  poolId: number | null = pool.poolId,
) => ({ id, itemStatus: "available", poolId, quantity, stockItemId });
const assigned = (id: number, quantity: number, count: number) => ({
  ...needed(id, quantity),
  assigned: count,
});
const lights = (quantity: number, assigned: number) => ({
  assigned,
  id: pool.poolId,
  name: pool.poolName,
  quantity,
});

describe("Stock assigned to a booking", () => {
  it("keeps surplus units from an unrelated pool outside the order", () => {
    const cover = bookingCoverageFor(items, [link(1, 1)], [], [pool]);
    expect(cover(10, 1, [claim(7, 1, 2, 99)])).toEqual({
      extras: new Map([[7, 1]]),
      needs: {
        items: [assigned(1, 1, 1)],
        kind: "items",
        pools: [lights(1, 0)],
      },
    });
  });

  it("credits the same spare part when two siblings can fill the last pool slot", () => {
    const parent = { ...pool, poolId: 2, poolName: "Stage" };
    const links = [part(4, 2, 1), part(4, 1, 1)];
    const claims = [claim(4, 4, 1, 2), claim(2, 2, 2), claim(1, 1, 2)];
    for (const parts of [links, links.toReversed()]) {
      const cover = bookingCoverageFor(items, [], parts, [pool, parent]);
      expect(cover(10, 1, claims).extras).toEqual(new Map([[2, 1]]));
    }
  });

  it("counts a batch against the item first and leaves the surplus on the last reservation", () => {
    const cover = bookingCoverageFor(items, [link(1, 2)], [], [pool]);
    const last = claim(9, 1, 5);
    const claims = [last, claim(7, 1, 3), claim(2, 2, 1, null)];
    for (const rows of [claims, claims.toReversed()]) {
      expect(cover(10, 2, rows)).toEqual({
        extras: new Map([
          [9, 2],
          [2, 1],
        ]),
        needs: {
          items: [assigned(1, 4, 4)],
          kind: "items",
          pools: [lights(2, 2)],
        },
      });
    }
    expect(cover(10, 2, [last]).needs).toEqual({
      items: [assigned(1, 4, 4)],
      kind: "items",
      pools: [lights(2, 1)],
    });
  });

  it("uses a nested part for the parent kit before the same pool and expands the shared count once", () => {
    const links = [
      part(3, 2, 2),
      part(2, 1, 1),
      part(1, 4, 3),
      stockKitLink(3, 4, { requiredInKit: false }),
    ];
    const cover = bookingCoverageFor(items, [link(1, 1)], links, [
      { ...pool, quantityRequired: 2 },
    ]);
    expect(cover(10, 1, [claim(1, 1, 2), claim(2, 3, 1)])).toEqual({
      extras: new Map(),
      needs: {
        items: [assigned(1, 2, 2), assigned(2, 2, 0), assigned(4, 6, 0)],
        kind: "items",
        pools: [lights(2, 1)],
      },
    });
  });

  it("adds the kits of direct and pooled units before the minimum for a shared part", () => {
    const links = [part(1, 3, 2), part(2, 3, 1), part(3, 4, 2)];
    const direct = [link(1, 1), link(3, 3)];
    const cover = bookingCoverageFor(items, direct, links, [pool]);
    const claims = [claim(1, 1, 3), claim(2, 2, 1), claim(3, 3, 2, null)];
    expect(cover(10, 2, claims)).toEqual({
      extras: new Map(),
      needs: {
        items: [assigned(1, 2, 2), assigned(3, 7, 2), assigned(4, 14, 0)],
        kind: "items",
        pools: [lights(2, 2)],
      },
    });
  });

  it("does not fill a gap with a damaged item, an unlinked substitute or a claim for another pool", () => {
    const cover = bookingCoverageFor(
      items,
      [link(1, 1)],
      [part(2, 4, 1)],
      [pool],
    );
    const claims = [
      { ...claim(7, 1, 2), itemStatus: "damaged" },
      claim(8, 2, 3, null),
      claim(9, 3, 4, 2),
    ];
    expect(cover(10, 1, claims)).toEqual({
      extras: new Map([
        [7, 2],
        [8, 3],
        [9, 4],
      ]),
      needs: {
        items: [assigned(1, 1, 0)],
        kind: "items",
        pools: [lights(1, 0)],
      },
    });
    expect(cover(11, 1, []).needs).toEqual({
      items: [],
      kind: "items",
      pools: [],
    });
  });

  it("reports unsafe totals for either kind of requirement before it credits a claim", () => {
    const quantityRequired = Number.MAX_SAFE_INTEGER;
    const direct = bookingCoverageFor(
      items,
      [link(1, quantityRequired)],
      [],
      [],
    );
    const pooled = bookingCoverageFor(
      items,
      [],
      [],
      [{ ...pool, quantityRequired }],
    );
    for (const cover of [direct, pooled]) {
      expect(cover(10, 2, [claim(1, 1, 3)])).toEqual({
        extras: new Map(),
        needs: { kind: "broken" },
      });
    }
  });

  it("reports a broken kit only when the order uses that pool member", () => {
    const good = claim(9, 1, 1);
    const broken = claim(3, 2, 1);
    for (const links of [
      [part(2, 3, 1), part(3, 2, 1)],
      [part(2, 3, Number.MAX_SAFE_INTEGER), part(3, 4, 2)],
      [part(2, 5, 1)],
    ]) {
      const cover = bookingCoverageFor(items, [], links, [pool]);
      for (const rows of [
        [good, broken],
        [broken, good],
      ]) {
        expect(cover(10, 1, rows)).toEqual({
          extras: new Map([[3, 1]]),
          needs: { items: [], kind: "items", pools: [lights(1, 1)] },
        });
      }
      expect(cover(10, 1, [broken]).needs).toEqual({ kind: "broken" });
    }
  });
});
