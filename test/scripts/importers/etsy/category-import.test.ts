import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { runImport } from "#scripts/importers/etsy/listings.ts";
import {
  callBody,
  callPaths,
  scriptedTransport,
} from "#test/scripts/importers/transport-support.ts";
import {
  categoryCreateBodies,
  categoryCreateRoutes,
  categoryRow,
  existingState,
  linkRow,
  listingUpdate,
  noFetch,
  onlyRow,
  optionsOf,
  rowOf,
  run,
  siteRoutes,
  stateOf,
} from "./import-support.ts";

const categoryPath = ["Bath & Beauty", "Spa & Relaxation", "Spa Kits & Gifts"];

const storedCategories = () => [
  categoryRow(10, "Bath & Beauty"),
  categoryRow(11, "Spa & Relaxation", 10),
  categoryRow(12, "Spa Kits & Gifts", 11),
];

describe("Etsy category import", () => {
  it("creates the category tree and links a new listing", async () => {
    const { calls, report } = await run(
      stateOf(),
      optionsOf(),
      [rowOf({ categoryPath })],
      noFetch,
      categoryCreateRoutes(),
    );
    expect(categoryCreateBodies(calls)).toEqual([
      {
        description: "",
        name: "Bath & Beauty",
        parent_category_id: null,
      },
      {
        description: "",
        name: "Spa & Relaxation",
        parent_category_id: 100,
      },
      {
        description: "",
        name: "Spa Kits & Gifts",
        parent_category_id: 101,
      },
    ]);
    expect(callBody(calls, "POST /api/admin/listings")).toMatchObject({
      category_ids: [100, 101, 102],
    });
    expect(onlyRow(report).categories).toEqual(categoryPath);
    expect(report.summary.categoriesCreated).toBe(3);
  });

  it("reuses stored categories and links them to a new listing", async () => {
    const site = stateOf({
      categories: storedCategories(),
    });
    const { calls, report } = await run(site, optionsOf(), [
      rowOf({ categoryPath }),
    ]);
    expect(callPaths(calls)).not.toContain("POST /api/admin/categories");
    expect(callBody(calls, "POST /api/admin/listings")).toMatchObject({
      category_ids: [10, 11, 12],
    });
    expect(report.summary.categoriesCreated).toBe(0);
  });

  it("writes categories to an existing listing", async () => {
    const site = existingState({
      categories: storedCategories(),
      links: [linkRow("111", 9)],
    });
    const { calls } = await run(site, optionsOf(), [rowOf({ categoryPath })]);
    expect(listingUpdate(calls)).toEqual({
      category_ids: [10, 11, 12],
      description: "A calm box",
      unit_price: 1250,
    });
  });

  it("plans categories without creating them", async () => {
    const { calls, report } = await run(stateOf(), optionsOf({ plan: true }), [
      rowOf({ categoryPath }),
    ]);
    expect(callPaths(calls)).not.toContain("POST /api/admin/categories");
    expect(onlyRow(report).categories).toEqual(categoryPath);
    expect(report.summary.categoriesCreated).toBe(0);
  });

  it("creates a shop section category and links the listing", async () => {
    const { calls, report } = await run(
      stateOf(),
      optionsOf(),
      [rowOf({ shopSections: ["Skin Care"] })],
      noFetch,
      categoryCreateRoutes(),
    );
    expect(categoryCreateBodies(calls)).toEqual([
      {
        description: "",
        name: "Skin Care",
        parent_category_id: null,
      },
    ]);
    expect(callBody(calls, "POST /api/admin/listings")).toMatchObject({
      category_ids: [100],
    });
    expect(onlyRow(report).shopSections).toEqual(["Skin Care"]);
    expect(report.summary.categoriesCreated).toBe(1);
  });

  it("refuses an import when the categories feature is off", async () => {
    const { calls, transport } = scriptedTransport({
      ...siteRoutes(stateOf()),
      "GET /api/admin/categories": () => ({
        data: {
          error:
            "The categories feature is disabled. Turn it on in Settings, then try again.",
        },
        status: 403,
      }),
    });
    await expect(
      runImport({
        fetch: noFetch,
        options: optionsOf(),
        rows: [rowOf({ categoryPath })],
        transport,
      }),
    ).rejects.toThrow("The Categories feature is off");
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });
});
