/** The stock location machine on the schema page: its place on the map, and
 *  the two facts that an operator reads on each status. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { SCHEMA_ATLAS_MACHINES } from "#shared/schema-atlas/index.ts";
import { stockLocationAtlas } from "#shared/schema-atlas/stock-location.ts";

/* jscpd:ignore-start -- static data, not code */
/** Each status as the map draws it: its place, whether new stock can go in,
 *  whether it can be deleted, and how many ways lead out. */
const DRAWN = [
  ["active", 140, 240, "yes", "no", 4],
  ["full", 420, 80, "no", "no", 3],
  ["quarantine", 420, 240, "no", "no", 3],
  ["maintenance", 420, 400, "no", "no", 3],
  ["retired", 700, 240, "no", "yes", 0],
];
/* jscpd:ignore-end */

describe("stock locations atlas", () => {
  it("joins the machines of the schema page under its own words", () => {
    const { id, introKey, titleKey } = stockLocationAtlas;
    expect([id, titleKey, introKey]).toEqual([
      "stock_locations",
      "schema.stock_locations.title",
      "schema.stock_locations.intro",
    ]);
    expect(SCHEMA_ATLAS_MACHINES).toContain(stockLocationAtlas);
  });

  it("draws each status at its place, with its facts and its ways out", () => {
    const drawn = stockLocationAtlas.states.map((state) => [
      state.id,
      state.layout.x,
      state.layout.y,
      ...(state.facts ?? []).map((fact) => fact.value),
      state.edges.length,
    ]);
    expect(drawn).toEqual(DRAWN);
  });

  it("names each status and each fact from the catalog, and starts at In use", () => {
    const [active] = stockLocationAtlas.states;
    expect([active?.labelKey, active?.start]).toEqual([
      "schema.stock_locations.state.active",
      true,
    ]);
    expect((active?.facts ?? []).map((fact) => fact.labelKey)).toEqual([
      "schema.stock_locations.fact.accepts_putaway",
      "schema.stock_locations.fact.deletable",
    ]);
  });
});
