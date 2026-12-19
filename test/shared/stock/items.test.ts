/** The rules of a stock item save, and the status of each refusal. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  allowedItemEventsWithAllocations,
  itemAllocationHold,
  itemTransitionBlockedByAllocations,
  movementPlace,
  STOCK_ITEM_FAILURE_STATUS,
  type StockItemFacts,
  savedMovementOrNull,
  statusChangeOf,
  stockItemRefusalOrNull,
  stockItemValues,
} from "#shared/stock/items.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";

/** A single main item, new, in a location that is in use. */
const GOOD: StockItemFacts = {
  hasMultiUnitAccessoryLink: false,
  hasMultiUnitListingLink: false,
  location: { id: 4, status: "active" },
  poolMissing: false,
  quantity: 1,
  status: "available",
  storedLocationId: null,
  trackingMode: "unit",
};

/* jscpd:ignore-start -- static data, not code */
/** What changes in GOOD, and the verdict of the rules. */
const CASES: readonly (readonly [
  string,
  Partial<StockItemFacts>,
  ReturnType<typeof stockItemRefusalOrNull>,
])[] = [
  ["a single main item", {}, null],
  ["a single item with a quantity of 2", { quantity: 2 }, "quantity_unit"],
  ["a single item with a quantity of 0", { quantity: 0 }, "quantity_unit"],
  [
    "a single item that a kit link needs more than 1 of",
    { hasMultiUnitAccessoryLink: true },
    "accessory_quantity_unit",
  ],
  [
    "a batch that a kit link needs more than 1 of",
    { hasMultiUnitAccessoryLink: true, quantity: 4, trackingMode: "bulk" },
    null,
  ],
  [
    "a single item that a listing link needs more than 1 of",
    { hasMultiUnitListingLink: true },
    "listing_quantity_unit",
  ],
  [
    "a batch that a listing link needs more than 1 of",
    { hasMultiUnitListingLink: true, quantity: 4, trackingMode: "bulk" },
    null,
  ],
  ["a batch of 40", { quantity: 40, trackingMode: "bulk" }, null],
  ["an empty batch", { quantity: 0, trackingMode: "bulk" }, null],
  ["a location that does not exist", { location: null }, "location_missing"],
  ["a pool that does not exist", { poolMissing: true }, "pool_missing"],
  [
    "a new item in a full location",
    { location: { id: 4, status: "full" } },
    "location_closed",
  ],
  [
    "an item that moves to a location in quarantine",
    { location: { id: 4, status: "quarantine" }, storedLocationId: 9 },
    "location_closed",
  ],
  [
    "an item that stays in a location that is now full",
    { location: { id: 4, status: "full" }, storedLocationId: 4 },
    null,
  ],
  ["an item that moves to a location in use", { storedLocationId: 9 }, null],
  [
    "a reserved item that moves",
    { status: "reserved", storedLocationId: 9 },
    null,
  ],
  [
    "a damaged item that moves to a location in quarantine",
    {
      location: { id: 4, status: "quarantine" },
      status: "damaged",
      storedLocationId: 9,
    },
    null,
  ],
  [
    "an item under maintenance that moves to a location in quarantine",
    {
      location: { id: 4, status: "quarantine" },
      status: "maintenance",
      storedLocationId: 9,
    },
    null,
  ],
  [
    "a damaged item that moves to a location in use",
    { status: "damaged", storedLocationId: 9 },
    null,
  ],
  [
    "a damaged item that moves to a full location",
    {
      location: { id: 4, status: "full" },
      status: "damaged",
      storedLocationId: 9,
    },
    "location_closed",
  ],
  [
    "an item that is checked out and moves",
    { status: "checked_out", storedLocationId: 9 },
    "not_movable",
  ],
  [
    "an item in transit that moves",
    { status: "in_transit", storedLocationId: 9 },
    "not_movable",
  ],
  [
    "a missing item that moves",
    { status: "missing", storedLocationId: 9 },
    "not_movable",
  ],
  [
    "a retired item that moves",
    { status: "retired", storedLocationId: 9 },
    "not_movable",
  ],
  [
    "a retired item that stays where it is",
    { status: "retired", storedLocationId: 4 },
    null,
  ],
  [
    "an item that cannot move answers before a location that is closed",
    {
      location: { id: 4, status: "full" },
      status: "missing",
      storedLocationId: 9,
    },
    "not_movable",
  ],
  [
    "a missing location answers before an item that cannot move",
    { location: null, status: "missing", storedLocationId: 9 },
    "location_missing",
  ],
  [
    "a wrong quantity answers before a multi-unit link",
    { hasMultiUnitListingLink: true, quantity: 2 },
    "quantity_unit",
  ],
  [
    "a multi-unit accessory link answers before a multi-unit listing link",
    { hasMultiUnitAccessoryLink: true, hasMultiUnitListingLink: true },
    "accessory_quantity_unit",
  ],
  [
    "a multi-unit listing link answers before a wrong location",
    { hasMultiUnitListingLink: true, location: null },
    "listing_quantity_unit",
  ],
  [
    "a missing pool refuses before every other check",
    { location: null, poolMissing: true, quantity: 2 },
    "pool_missing",
  ],
  [
    "switching tracking mode with active allocations is refused",
    {
      activeAllocationCount: 1,
      quantity: 5,
      storedTrackingMode: "unit",
      trackingMode: "bulk",
    },
    "has_active_allocations",
  ],
  [
    "switching tracking mode without active allocations is permitted",
    {
      quantity: 5,
      storedTrackingMode: "unit",
      trackingMode: "bulk",
    },
    null,
  ],
  [
    "lowering bulk quantity below peak active allocation is refused",
    {
      peakAllocatedQuantity: 4,
      quantity: 3,
      storedTrackingMode: "bulk",
      trackingMode: "bulk",
    },
    "quantity_below_allocated",
  ],
  [
    "lowering bulk quantity to exact peak active allocation is permitted",
    {
      peakAllocatedQuantity: 4,
      quantity: 4,
      storedTrackingMode: "bulk",
      trackingMode: "bulk",
    },
    null,
  ],
];

/** The status of each reason. This table is independent of production. */
const STATUSES = {
  accessory_quantity_unit: 400,
  has_active_allocations: 409,
  has_hold: 409,
  has_kit_links: 409,
  has_listing_links: 409,
  idempotency_conflict: 409,
  listing_quantity_unit: 400,
  location_closed: 409,
  location_missing: 400,
  not_movable: 409,
  not_retired: 409,
  notFound: 404,
  pool_missing: 400,
  quantity_below_allocated: 409,
  quantity_unit: 400,
  refused: 409,
  sku_taken: 400,
  stale: 409,
};
/* jscpd:ignore-end */

describe("stock item rules", () => {
  it("answers the verdict of each save", () => {
    expect(
      CASES.map(([what, facts]) => [
        what,
        stockItemRefusalOrNull({ ...GOOD, ...facts }),
      ]),
    ).toEqual(CASES.map(([what, , verdict]) => [what, verdict]));
  });

  it("gives each reason its HTTP status", () => {
    expect(STOCK_ITEM_FAILURE_STATUS).toEqual(STATUSES);
  });

  it("names the place of each location of a row of history", () => {
    expect([
      movementPlace(null, null),
      movementPlace(4, null),
      movementPlace(4, "B1"),
    ]).toEqual(["none", "deleted", { path: "B1" }]);
  });

  it("records the arrival of a new item at its location", () => {
    expect(savedMovementOrNull(undefined, { locationId: 4 })).toEqual({
      fromLocationId: null,
      fromStatus: null,
      kind: "receive",
      toLocationId: 4,
    });
  });

  it("records a move only when the location changes", () => {
    const stored = { locationId: 4, status: "damaged" } as const;
    expect([
      savedMovementOrNull(stored, { locationId: 4 }),
      savedMovementOrNull(stored, { locationId: 9 }),
    ]).toEqual([
      null,
      {
        fromLocationId: 4,
        fromStatus: "damaged",
        kind: "move",
        toLocationId: 9,
      },
    ]);
  });

  it("records a status change with no location", () => {
    expect(statusChangeOf({ status: "reserved" })).toEqual({
      fromLocationId: null,
      fromStatus: "reserved",
      idempotencyKey: null,
      kind: "status_change",
      toLocationId: null,
    });
    expect(statusChangeOf({ status: "reserved" }, "key-1")).toEqual({
      fromLocationId: null,
      fromStatus: "reserved",
      idempotencyKey: "key-1",
      kind: "status_change",
      toLocationId: null,
    });
  });

  it("keeps a SKU trimmed and in capitals", () => {
    expect([" tent-01 ", "TENT-01", "Tent 1"].map(stockKeyText)).toEqual([
      "TENT-01",
      "TENT-01",
      "TENT 1",
    ]);
  });

  it("fills each value that a save leaves out", () => {
    expect(stockItemValues({})).toEqual({
      itemKind: "primary",
      poolId: null,
      quantity: 1,
      trackingMode: "unit",
    });
  });

  it("keeps each value that a save names, also a zero", () => {
    const named = {
      itemKind: "accessory",
      poolId: 7,
      quantity: 0,
      trackingMode: "bulk",
    };
    expect(stockItemValues(named)).toEqual(named);
  });

  it("refuses a blank kind and a blank count mode, and fills neither", () => {
    expect(() => stockItemValues({ itemKind: "" })).toThrow();
    expect(() => stockItemValues({ trackingMode: "" })).toThrow();
  });

  const reserved = { status: "reserved" } as const;
  const checkedOut = { status: "checked_out" } as const;
  const terminal = [
    { status: "returned" },
    { status: "cancelled" },
    { status: "lost" },
  ] as const;

  it("offers manual events in button order for each allocation hold", () => {
    const cases = [
      ["checked_out", [checkedOut], []],
      ["available", [reserved, checkedOut], []],
      [
        "reserved",
        [reserved, reserved],
        ["start_maintenance", "report_damaged", "report_missing"],
      ],
      [
        "maintenance",
        [reserved],
        ["finish_maintenance", "report_damaged", "report_missing"],
      ],
      ["missing", [reserved], ["check_in"]],
      [
        "checked_out",
        [reserved],
        ["check_in", "start_maintenance", "report_damaged", "report_missing"],
      ],
      ["missing", [], ["check_in", "retire"]],
      ["missing", terminal, ["check_in", "retire"]],
    ] as const;
    for (const [status, active, events] of cases) {
      const hold = itemAllocationHold(active);
      expect(allowedItemEventsWithAllocations(status, hold)).toEqual(events);
    }
  });

  it("blocks only manual commands that conflict with an allocation", () => {
    const cases = [
      ["available", [checkedOut], "start_maintenance", true],
      ["checked_out", [reserved], "check_in", false],
      ["available", [reserved], "retire", true],
      ["missing", [checkedOut, reserved], "check_in", true],
      ["available", [], "retire", false],
      ["available", terminal, "retire", false],
    ] as const;
    for (const [status, active, event, blocked] of cases) {
      const hold = itemAllocationHold(active);
      expect(itemTransitionBlockedByAllocations(status, hold, event)).toBe(
        blocked,
      );
    }
  });

  it("allows keeping or raising quantity during a post-loss bulk deficit", () => {
    const deficit = {
      ...GOOD,
      peakAllocatedQuantity: 8,
      storedQuantity: 4,
      trackingMode: "bulk" as const,
    };
    expect(stockItemRefusalOrNull({ ...deficit, quantity: 4 })).toBe(null);
    expect(stockItemRefusalOrNull({ ...deficit, quantity: 6 })).toBe(null);
    expect(stockItemRefusalOrNull({ ...deficit, quantity: 3 })).toBe(
      "quantity_below_allocated",
    );
  });
});
