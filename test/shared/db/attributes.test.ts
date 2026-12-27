/**
 * Technical database invariants for `attributes`: batch grouping for multiple
 * entities (including shared options and cross-entity-type isolation) and
 * `splitOptionIds` order/duplicate preservation and scope filtering.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { queryAll, withTransaction } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  ATTRIBUTE_OPTION_LINKS,
  deleteAttribute,
  getSelectedAttributesForTargets,
  listingAttributeOptions,
  splitOptionIds,
} from "#features/attributes/db.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestAttribute,
  createTestAttributeOption,
  createTestAttributeWithOptions,
} from "#test-utils/db-helpers/attributes.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";

describeWithEnv("db > attributes", { db: true }, () => {
  it("resolves selected attributes for many listings, deduplicating shared options and isolating entity types", async () => {
    const morning = await createTestListing({ name: "Morning" });
    const evening = await createTestListing({ name: "Evening" });
    const difficulty = await createTestAttributeWithOptions("Difficulty", [
      "Easy",
      "Hard",
    ]);
    const place = await createTestAttributeWithOptions("Place", [
      "Studio",
      "Online",
    ]);
    const stockOnly = await createTestAttribute("Voltage", "stock");
    const volts = await createTestAttributeOption(stockOnly.id, "12 V");

    // Both listings select `Hard` (covers shared-option dedup in collectUniqueOptions).
    await listingAttributeOptions.setIds(morning.id, [
      difficulty.options[1]!.id,
      place.options[0]!.id,
    ]);
    await listingAttributeOptions.setIds(evening.id, [
      difficulty.options[0]!.id,
      difficulty.options[1]!.id,
    ]);
    // A stock_item link sharing morning.id must not leak into listing results.
    await ATTRIBUTE_OPTION_LINKS.stock_item.setIds(morning.id, [volts.id]);

    const byListing = await getSelectedAttributesForTargets("listing", [
      morning.id,
      evening.id,
      morning.id,
    ]);
    expect(
      (byListing.get(morning.id) ?? []).map((a) => [
        a.name,
        a.options.map((o) => o.text),
      ]),
    ).toEqual([
      ["Difficulty", ["Hard"]],
      ["Place", ["Studio"]],
    ]);
    expect(
      (byListing.get(evening.id) ?? []).map((a) => [
        a.name,
        a.options.map((o) => o.text),
      ]),
    ).toEqual([["Difficulty", ["Easy", "Hard"]]]);
    expect(byListing.has(999_999)).toBe(false);
    expect(await getSelectedAttributesForTargets("listing", [])).toEqual(
      new Map(),
    );
  });

  it("splits the submitted option ids by whether a target kind can select them", async () => {
    const food = await createTestAttributeWithOptions("Food", [
      "Vegan",
      "Halal",
    ]);
    const [vegan, halal] = food.options.map((option) => option.id);
    const voltage = await createTestAttribute("Voltage", "stock");
    const volts = (await createTestAttributeOption(voltage.id, "12 V")).id;
    const colour = await createTestAttribute("Colour", "all");
    const red = (await createTestAttributeOption(colour.id, "Red")).id;
    const submitted = [halal!, 123_456, volts, red, vegan!, vegan!, 123_456];

    expect(
      await withTransaction((tx) => splitOptionIds(tx, "listing", submitted)),
    ).toEqual({
      selectable: [halal, red, vegan, vegan],
      unselectable: [123_456, volts],
    });
    expect(
      await withTransaction((tx) =>
        splitOptionIds(tx, "stock_item", [volts, red, vegan!]),
      ),
    ).toEqual({ selectable: [volts, red], unselectable: [vegan] });
    expect(
      await withTransaction((tx) => splitOptionIds(tx, "listing", [])),
    ).toEqual({ selectable: [], unselectable: [] });
  });

  it("removes child attribute_options rows when deleting an attribute", async () => {
    const doomed = await createTestAttributeWithOptions("Doomed", [
      "One",
      "Two",
    ]);
    await deleteAttribute(doomed.id);
    expect(
      await queryAll<{ id: number }>(
        sql`SELECT id FROM attribute_options WHERE attribute_id = ${doomed.id}`,
      ),
    ).toEqual([]);
  });
});
