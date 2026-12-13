/**
 * The work of the location capacity calculator must grow with the locations
 * and the items, not with one multiplied by the other.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  locationCapacities,
  type StockCapacityLocation,
} from "#shared/stock/calculators.ts";
import { stockMeasureItem } from "#test/shared/stock/stock-measure-fixtures.ts";

const SITES = 10;
const BINS_PER_SITE = 9;
const ITEMS_PER_BIN = 3;

describe("location capacity at scale", () => {
  it("reads the tree and the place of each item one time, and adds each bin into its site", () => {
    const reads = { locationId: 0, parentId: 0 };
    const location = (id: number, parent: number | null) => ({
      id,
      innerHeightMm: null,
      innerLengthMm: null,
      innerWidthMm: null,
      maxVolumeCm3: null,
      maxWeightG: null,
      get parentId() {
        // single-assignment-ignore: counts reads of the location's parent
        reads.parentId += 1;
        return parent;
      },
    });
    // Site s has the id s * 100. Its bins have the ids s * 100 + 1 to + 9.
    const siteIds = Array.from(
      { length: SITES },
      (_, site) => (site + 1) * 100,
    );
    const binIds = siteIds.flatMap((siteId) =>
      Array.from({ length: BINS_PER_SITE }, (_, bin) => siteId + bin + 1),
    );
    const locations: StockCapacityLocation[] = [
      ...siteIds.map((id) => location(id, null)),
      ...binIds.map((id) => location(id, id - (id % 100))),
    ];
    const items = binIds.flatMap((binId) =>
      Array.from({ length: ITEMS_PER_BIN }, (_, index) => {
        const item = stockMeasureItem(binId * 10 + index, { weightG: 1000 });
        return {
          ...item,
          get locationId() {
            // single-assignment-ignore: counts reads of the item's place
            reads.locationId += 1;
            return binId;
          },
        };
      }),
    );

    const capacities = locationCapacities(locations, items, []);

    expect(reads).toEqual({
      locationId: items.length,
      parentId: locations.length,
    });
    expect(
      siteIds.map((id) => [
        capacities.get(id)?.itemCount,
        capacities.get(id)?.weightG.used,
      ]),
    ).toEqual(
      siteIds.map(() => [
        BINS_PER_SITE * ITEMS_PER_BIN,
        BINS_PER_SITE * ITEMS_PER_BIN * 1000,
      ]),
    );
    expect(
      binIds.map((id) => [
        capacities.get(id)?.itemCount,
        capacities.get(id)?.weightG.used,
      ]),
    ).toEqual(binIds.map(() => [ITEMS_PER_BIN, ITEMS_PER_BIN * 1000]));
  });
});
