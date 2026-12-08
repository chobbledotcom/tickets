/** The stock machines on the schema page: the place of each status on the
 *  map, and the facts that an operator reads on it. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { SCHEMA_ATLAS_MACHINES } from "#shared/schema-atlas/index.ts";
import { stockItemAtlas } from "#shared/schema-atlas/stock-item.ts";
import { stockLocationAtlas } from "#shared/schema-atlas/stock-location.ts";
import type { AtlasMachine } from "#shared/schema-atlas/types.ts";

/* jscpd:ignore-start -- static data, not code */
/** Each location status as the map draws it: its place, whether new stock
 *  can go in, whether it can be deleted, and how many ways lead out. */
const LOCATIONS = [
  ["active", 140, 240, "yes", "no", 4],
  ["full", 420, 80, "no", "no", 3],
  ["quarantine", 420, 240, "no", "no", 3],
  ["maintenance", 420, 400, "no", "no", 3],
  ["retired", 700, 240, "no", "yes", 0],
];

/** Each item status as the map draws it: its place, whether it can be
 *  deleted, and how many ways lead out. */
const ITEMS = [
  ["available", 140, 280, "no", 7],
  ["reserved", 420, 60, "no", 5],
  ["checked_out", 420, 220, "no", 4],
  ["in_transit", 420, 400, "no", 3],
  ["maintenance", 700, 100, "no", 4],
  ["damaged", 700, 280, "no", 2],
  ["missing", 700, 460, "no", 2],
  ["retired", 980, 280, "yes", 0],
];

/** Each machine: its map, its id, the statuses as drawn, and the facts. */
const MACHINES: readonly (readonly [
  AtlasMachine,
  string,
  readonly (readonly (string | number)[])[],
  readonly string[],
])[] = [
  [
    stockLocationAtlas,
    "stock_locations",
    LOCATIONS,
    ["accepts_putaway", "deletable"],
  ],
  [stockItemAtlas, "stock_items", ITEMS, ["deletable"]],
];
/* jscpd:ignore-end */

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
