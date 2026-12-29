/** The stock machines on the schema page: the place of each status on the
 *  map, and the facts that an operator reads on it. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { SCHEMA_ATLAS_MACHINES } from "#shared/schema-atlas/index.ts";
import { stockAllocationAtlas } from "#shared/schema-atlas/stock-allocation.ts";
import { stockItemAtlas } from "#shared/schema-atlas/stock-item.ts";
import { stockLocationAtlas } from "#shared/schema-atlas/stock-location.ts";
import type { AtlasMachine } from "#shared/schema-atlas/types.ts";
import {
  allowedItemEvents,
  STOCK_ITEM_MACHINE,
} from "#shared/stock/machines.ts";

/* jscpd:ignore-start -- static data, not code */
/** Each location status as the map draws it: its place, whether new stock
 *  can go in, whether stock that is out of use can go in, whether it can be
 *  deleted, and how many ways lead out. */
const LOCATIONS = [
  ["active", 140, 240, "yes", "yes", "no", 4],
  ["full", 420, 80, "no", "no", "no", 3],
  ["quarantine", 420, 240, "no", "yes", "no", 3],
  ["maintenance", 420, 400, "no", "no", "no", 3],
  ["retired", 700, 240, "no", "no", "yes", 0],
];

/** Each item status as the map draws it: its place, whether it can move,
 *  whether it is out of use, whether it can be deleted, and how many ways
 *  lead out. */
const ITEMS = [
  ["available", 140, 280, "yes", "no", "no", 6],
  ["reserved", 420, 60, "yes", "no", "no", 3],
  ["checked_out", 420, 220, "no", "no", "no", 4],
  ["in_transit", 420, 400, "no", "no", "no", 3],
  ["maintenance", 700, 100, "yes", "yes", "no", 4],
  ["damaged", 700, 280, "yes", "yes", "no", 2],
  ["missing", 700, 460, "no", "no", "no", 2],
  ["retired", 980, 280, "no", "no", "yes", 0],
];

/** Each machine: its map, its id, the statuses as drawn, and the facts. */
const MACHINES: readonly (readonly [
  AtlasMachine,
  string,
  readonly (readonly (string | number)[])[],
  readonly string[],
])[] = [
  [
    stockAllocationAtlas,
    "stock_allocations",
    [
      ["reserved", 140, 160, "no", 2],
      ["checked_out", 420, 80, "no", 2],
      ["returned", 700, 80, "yes", 0],
      ["cancelled", 420, 240, "yes", 0],
      ["lost", 700, 240, "yes", 0],
    ],
    ["deletable"],
  ],
  [
    stockLocationAtlas,
    "stock_locations",
    LOCATIONS,
    ["accepts_putaway", "holds_out_of_use", "deletable"],
  ],
  [
    stockItemAtlas,
    "stock_items",
    ITEMS,
    ["movable", "out_of_use", "deletable"],
  ],
];
/* jscpd:ignore-end */

it("draws only the moves of an available item on hold from Reserved", () => {
  const reserved = stockItemAtlas.states.find(({ id }) => id === "reserved");
  expect(reserved?.edges).toEqual(
    allowedItemEvents({ quantity: 1, status: "available" }, 1, true).map(
      (event) => ({
        actor: "owner",
        labelKey: `schema.stock_items.edge.${event}`,
        to: STOCK_ITEM_MACHINE.moveOrRefusal("available", event),
      }),
    ),
  );
});

for (const [atlas, id, drawn, facts] of MACHINES) {
  describe(`${id} atlas`, () => {
    it("joins the machines of the schema page under its own words", () => {
      expect([atlas.id, atlas.titleKey, atlas.introKey]).toEqual([
        id,
        `schema.${id}.title`,
        `schema.${id}.intro`,
      ]);
      expect(SCHEMA_ATLAS_MACHINES).toContain(atlas);
    });

    it("draws each status at its place, with its facts and its ways out", () => {
      expect(
        atlas.states.map((state) => [
          state.id,
          state.layout.x,
          state.layout.y,
          ...(state.facts ?? []).map((fact) => fact.value),
          state.edges.length,
        ]),
      ).toEqual(drawn);
    });

    it("names each status and each fact from the catalog, and starts at the first status", () => {
      const [first, ...rest] = atlas.states;
      expect([first?.labelKey, first?.start]).toEqual([
        `schema.${id}.state.${drawn[0]![0]}`,
        true,
      ]);
      expect(rest.map((state) => state.start)).toEqual(
        rest.map(() => undefined),
      );
      expect((first?.facts ?? []).map((fact) => fact.labelKey)).toEqual(
        facts.map((fact) => `schema.${id}.fact.${fact}`),
      );
    });
  });
}
