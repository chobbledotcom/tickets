import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { runImport } from "#scripts/importers/etsy/listings.ts";
import {
  existingState,
  imageRow,
  linkRow,
  listingRow,
  listingUpdate,
  manualRun,
  noFetch,
  onlyRow,
  optionsOf,
  refusalOf,
  rowOf,
  run,
  siteRoutes,
  sourceRow,
  stateOf,
  usdRow,
} from "./import-support.ts";
import { callBody, callPaths, scriptedTransport } from "./transport-support.ts";

const fail = (message: string) => () => {
  throw new Error(message);
};

describe("Etsy import", () => {
  test("plans a new listing without a source or a write", async () => {
    const { calls, report } = await run(stateOf(), optionsOf({ plan: true }));
    expect(onlyRow(report)).toMatchObject({
      action: "would-create",
      listingId: null,
      price: "updated",
      via: "create",
    });
    expect(callPaths(calls)).toEqual([
      "GET /api/admin/listings",
      "GET /api/admin/external-sources",
      "GET /api/admin/images",
    ]);
    expect(report.summary.wouldCreate).toBe(1);
  });

  test("creates a hidden listing, source, link, and price", async () => {
    const { calls, report } = await run(stateOf());
    expect(onlyRow(report)).toMatchObject({
      action: "created",
      listingId: 100,
      price: "updated",
      via: "create",
    });
    expect(callBody(calls, "POST /api/admin/listings")).toEqual({
      description: "A calm box",
      fields: "email",
      hidden: true,
      listing_type: "standard",
      max_attendees: 100,
      max_quantity: 10,
      name: "Organic Face Cream",
      unit_price: 1250,
    });
    expect(callPaths(calls)).toContain("POST /api/admin/external-sources");
    expect(callBody(calls, "POST /api/admin/external-sources/2/links")).toEqual(
      {
        exclusive_target: true,
        external_id: "111",
        link_id: 100,
        link_type: "listing",
      },
    );
    expect(report.summary.created).toBe(1);
  });

  test("updates the price of a linked listing and links no image twice", async () => {
    const site = existingState({
      images: [
        imageRow(50, "etsy-111-1", [{ item_id: 9, item_type: "listing" }]),
      ],
      links: [linkRow("111", 9)],
    });
    const { calls, report } = await run(site, optionsOf(), [
      rowOf({ images: ["https://i.etsystatic.com/1.jpg"] }),
    ]);
    expect(onlyRow(report)).toMatchObject({
      action: "updated",
      images: { created: 0, failed: 0, linked: 0, skipped: 1 },
      listingId: 9,
      via: "link",
    });
    expect(
      calls.find((call) => call.path === "/api/admin/listings/9"),
    ).toMatchObject({
      body: { description: "A calm box", unit_price: 1250 },
      method: "PUT",
    });
    expect(callPaths(calls)).not.toContain("POST /api/admin/listings");
    expect(callPaths(calls)).not.toContain("POST /api/admin/images");
  });

  test("links a manual match and updates its price", async () => {
    const { calls, report } = await manualRun();
    expect(onlyRow(report)).toMatchObject({
      action: "linked",
      listingId: 9,
      via: "manual",
    });
    expect(callBody(calls, "POST /api/admin/external-sources/2/links")).toEqual(
      {
        exclusive_target: true,
        external_id: "111",
        link_id: 9,
        link_type: "listing",
      },
    );
    expect(listingUpdate(calls)).toEqual({
      description: "A calm box",
      unit_price: 1250,
    });
  });

  for (const plan of [true, false]) {
    test(`refuses both claims on one listing with plan=${plan}`, async () => {
      const { calls, report } = await run(
        existingState({ links: [linkRow("111", 9)] }),
        optionsOf({ plan }),
        [rowOf(), rowOf({ id: "222" })],
      );
      expect(report.rows.map((row) => row.errors)).toEqual([
        ["Etsy links 111, 222 point at listing 9. Keep one."],
        ["Etsy links 111, 222 point at listing 9. Keep one."],
      ]);
      expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    });
  }

  test("refuses two new matches on one listing before either can write", async () => {
    const { calls, report } = await run(existingState(), optionsOf(), [
      rowOf({ id: "222" }),
      rowOf({ id: "111" }),
    ]);
    expect(report.rows.map((row) => row.action)).toEqual(["error", "error"]);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  test("refuses a foreign currency before the first write", async () => {
    const { calls, transport } = scriptedTransport(siteRoutes(stateOf()));
    await expect(
      runImport({
        fetch: noFetch,
        options: optionsOf({ currency: "USD" }),
        rows: [usdRow()],
        transport,
      }),
    ).rejects.toThrow("The site stores prices in GBP, not USD.");
    expect(callPaths(calls)).toEqual(["GET /api/admin/listings"]);
  });

  test("leaves a price in another currency alone and updates the description", async () => {
    const { calls, report } = await manualRun([usdRow()]);
    expect(onlyRow(report).price).toBe("pending");
    expect(listingUpdate(calls)).toEqual({
      description: "A calm box",
    });
    expect(report.summary.pricePending).toBe(1);
  });

  test("updates a price without writing an empty description", async () => {
    const { calls, report } = await manualRun([rowOf({ description: "" })]);
    expect(listingUpdate(calls)).toEqual({
      unit_price: 1250,
    });
    expect(onlyRow(report).price).toBe("updated");
  });

  test("skips an empty description and a price in another currency", async () => {
    const { calls, report } = await manualRun([
      rowOf({ description: "", price: { amount: 12.5, currency: "USD" } }),
    ]);
    expect(callPaths(calls)).not.toContain("PUT /api/admin/listings/9");
    expect(onlyRow(report).price).toBe("pending");
  });

  test("reports a broken link and an ambiguous name", async () => {
    const broken = await run(existingState({ links: [linkRow("111", 99)] }));
    expect(onlyRow(broken.report).action).toBe("error");
    expect(onlyRow(broken.report).errors[0]).toMatch(/listing 99/);

    const ambiguous = await run(
      existingState({
        listings: [
          listingRow(1, "Organic Face Cream"),
          listingRow(2, "organic face cream"),
        ],
      }),
    );
    expect(onlyRow(ambiguous.report).errors[0]).toMatch(/Use --link/);
  });

  test("stops before a write when the site has two Etsy sources", async () => {
    const { calls, transport } = scriptedTransport(
      siteRoutes(stateOf({ sources: [sourceRow(), sourceRow(3)] })),
    );
    const error = await refusalOf(
      runImport({
        fetch: noFetch,
        options: optionsOf(),
        rows: [rowOf()],
        transport,
      }),
    );
    expect(error).toContain("more than one Etsy source");
    expect(callPaths(calls)).toEqual([
      "GET /api/admin/listings",
      "GET /api/admin/external-sources",
    ]);
  });

  test("reports an image failure and keeps the created listing", async () => {
    const failingFetch = (() => {
      throw new Error("image failed");
    }) as typeof fetch;
    const { report } = await run(
      stateOf(),
      optionsOf({ imageLimit: 1 }),
      [rowOf({ images: ["https://i.etsystatic.com/1.jpg"] })],
      failingFetch,
    );
    const row = onlyRow(report);
    expect(row.action).toBe("created");
    expect(row.errors[0]).toMatch(/image failed/);
    expect(row.images.failed).toBe(1);
    expect(report.summary.imageFailures).toBe(1);
  });

  test("creates a listing at zero when the price is in another currency", async () => {
    const { calls, report } = await run(stateOf(), optionsOf(), [usdRow()]);
    expect(onlyRow(report).action).toBe("created");
    expect(onlyRow(report).price).toBe("pending");
    expect(callBody(calls, "POST /api/admin/listings")).toMatchObject({
      unit_price: 0,
    });
  });

  test("reports external link conflicts", async () => {
    const two = await refusalOf(
      run(existingState({ links: [linkRow("111", 9), linkRow("111", 10)] })),
    );
    expect(two).toContain("more than one link");

    const wrong = await run(
      existingState({ links: [linkRow("111", 9, "group")] }),
    );
    expect(onlyRow(wrong.report).errors[0]).toContain("points at a group");

    const lookup = await refusalOf(
      run(existingState(), optionsOf(), [rowOf()], noFetch, {
        "GET /api/admin/external-sources/2/links": fail("lookup failed"),
      }),
    );
    expect(lookup).toContain("lookup failed");
  });

  test("ignores a link without an external id", async () => {
    const { report } = await run(
      existingState({ links: [linkRow(null, 9)] }),
      optionsOf({ plan: true }),
    );
    expect(onlyRow(report).action).toBe("would-link");
  });

  test("reports a manual miss and a row without a title", async () => {
    const manual = await run(
      existingState(),
      optionsOf({ links: new Map([["111", 99]]) }),
    );
    expect(onlyRow(manual.report).errors[0]).toContain("listing 99");

    const untitled = await run(existingState(), optionsOf(), [
      rowOf({ title: " " }),
    ]);
    expect(onlyRow(untitled.report).errors[0]).toContain("no title");
  });

  test("reports create, link, and price failures", async () => {
    const created = await run(stateOf(), optionsOf(), [rowOf()], noFetch, {
      "POST /api/admin/listings": fail("create failed"),
    });
    expect(onlyRow(created.report).errors[0]).toContain("create failed");

    const linked = await run(stateOf(), optionsOf(), [rowOf()], noFetch, {
      "POST /api/admin/external-sources/2/links": fail("link failed"),
    });
    expect(onlyRow(linked.report)).toMatchObject({
      action: "created",
      errors: ["link failed"],
    });

    const manual = await run(
      existingState(),
      optionsOf({ links: new Map([["111", 9]]) }),
      [rowOf()],
      noFetch,
      { "POST /api/admin/external-sources/2/links": fail("link failed") },
    );
    expect(onlyRow(manual.report).errors[0]).toContain("link failed");

    const price = await run(
      existingState({ links: [linkRow("111", 9)] }),
      optionsOf(),
      [rowOf()],
      noFetch,
      { "PUT /api/admin/listings/9": fail("price failed") },
    );
    expect(onlyRow(price.report)).toMatchObject({
      action: "error",
      errors: ["price failed"],
      price: "pending",
    });
  });

  test("skips images when the site does not serve the library", async () => {
    const skipped = await run(
      stateOf(),
      optionsOf(),
      [rowOf({ images: ["https://i.etsystatic.com/1.jpg"] })],
      noFetch,
      {
        "GET /api/admin/images": () => ({
          data: { error: "no library" },
          status: 404,
        }),
      },
    );
    expect(skipped.report.imageError).toContain("image library");
    expect(onlyRow(skipped.report)).toMatchObject({
      action: "created",
      errors: [],
    });
    expect(callPaths(skipped.calls)).not.toContain("POST /api/admin/images");

    const failed = await refusalOf(
      run(stateOf(), optionsOf({ plan: true }), [], noFetch, {
        "GET /api/admin/images": () => ({
          data: { error: "no library" },
          status: 500,
        }),
      }),
    );
    expect(failed).toContain("status 500");
  });

  test("imports listings without images when storage is off", async () => {
    const { calls, report } = await run(
      stateOf(),
      optionsOf(),
      [rowOf({ images: ["https://i.etsystatic.com/1.jpg"] })],
      noFetch,
      {
        "GET /api/admin/images": () => ({ images: [], storage_enabled: false }),
      },
    );
    expect(report.imageError).toBe(
      "The site has no image storage. Images were skipped.",
    );
    expect(onlyRow(report)).toMatchObject({ action: "created", errors: [] });
    expect(callPaths(calls)).not.toContain("POST /api/admin/images");
  });
});
