import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { computeCatalogEditImpact } from "#shared/stock/forecast/catalog-impact.ts";
import type {
  DemandCatalog,
  DemandItem,
} from "#shared/stock/forecast/demand.ts";
import {
  JUNE_SAT,
  stockAllocation,
  stockDemandItem,
  stockKitLink,
} from "#test-utils/stock-fixtures.ts";

const poolNames = new Map([[10, "Speakers"]]);

describe("catalog edit impact calculator", () => {
  it("detects credit loss when removing an assigned item from a pool and requirement growth on kit edits", () => {
    const spkA = stockDemandItem(1, {
      name: "Speaker A",
      poolId: 10,
      sku: "SPK-A",
      status: "reserved",
    });
    const cables = stockDemandItem(2, {
      name: "Cables",
      quantity: 5,
      sku: "CBL-01",
      trackingMode: "bulk",
    });
    const beforeCatalog: DemandCatalog<DemandItem> = {
      itemLinks: [],
      items: [spkA, cables],
      kitLinks: [stockKitLink(1, 2, { quantityRequired: 2 })],
      poolLinks: [{ listingId: 1, poolId: 10, quantityRequired: 1 }],
    };
    const bookings = [
      {
        attendeeId: 101,
        attendeeName: "Alice",
        listingAttendeeId: 1,
        listingId: 1,
        listingName: "PA Hire",
        quantity: 1,
        refunded: false,
        window: JUNE_SAT,
      },
    ];
    const allocations = [stockAllocation(1, 1, { quantity: 1 })];

    // No-op edit -> zero affected orders.
    expect(
      computeCatalogEditImpact({
        afterCatalog: beforeCatalog,
        allocations,
        beforeCatalog,
        bookings,
        poolNames,
      }).affected,
    ).toEqual([]);

    // Removing SPK-A from pool 10 drops Alice's pool credit from 1 -> 0!
    const afterPoolRemoval: DemandCatalog<DemandItem> = {
      ...beforeCatalog,
      items: [{ ...spkA, poolId: null }, cables],
    };
    const poolImpact = computeCatalogEditImpact({
      afterCatalog: afterPoolRemoval,
      allocations,
      beforeCatalog,
      bookings,
      poolNames,
    });
    expect(poolImpact.affected).toHaveLength(1);
    expect(poolImpact.affected[0]?.changes).toContainEqual({
      afterAllocated: 0,
      afterRequired: 1,
      beforeAllocated: 1,
      beforeRequired: 1,
      resourceId: 10,
      resourceKind: "pool",
      resourceName: "Speakers",
    });

    // Increasing SPK-A's required cables from 2 -> 4 increases Alice's cable requirement!
    const afterKitEdit: DemandCatalog<DemandItem> = {
      ...beforeCatalog,
      kitLinks: [stockKitLink(1, 2, { quantityRequired: 4 })],
    };
    const kitImpact = computeCatalogEditImpact({
      afterCatalog: afterKitEdit,
      allocations,
      beforeCatalog,
      bookings,
      poolNames,
    });
    expect(kitImpact.affected).toHaveLength(1);
    expect(kitImpact.affected[0]?.changes).toEqual([
      {
        afterAllocated: 0,
        afterRequired: 4,
        beforeAllocated: 0,
        beforeRequired: 2,
        resourceId: 2,
        resourceKind: "item",
        resourceName: "CBL-01 — Cables",
      },
    ]);
    expect(kitImpact.fingerprint).not.toBe(poolImpact.fingerprint);
  });
});
