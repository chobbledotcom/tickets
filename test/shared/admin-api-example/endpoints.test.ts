/**
 * Rules every documented endpoint follows, whichever one it is.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { ADMIN_API_LOADERS } from "#features/admin/api.ts";
import { apiRoutes } from "#features/api/index.ts";
import type { EndpointDoc } from "#shared/admin-api-example/endpoint-doc.ts";
import {
  PublicCategoryDetailSchema,
  PublicCategorySummarySchema,
  PublicListingDetailSchema,
  PublicListingSchema,
} from "#test-utils/api-schemas.ts";
import {
  ADMIN_API_ENDPOINTS,
  documented,
  isBlank,
  jsonLeaves,
  PUBLIC_API_ENDPOINTS,
  routeKeysOfLoaders,
} from "./helpers.ts";

describe("every documented endpoint", () => {
  const allEndpoints = [...PUBLIC_API_ENDPOINTS, ...ADMIN_API_ENDPOINTS];

  it("all endpoint responses are valid JSON", () => {
    for (const endpoint of allEndpoints) {
      expect(() => JSON.parse(endpoint.response)).not.toThrow();
    }
  });

  it("all endpoint requests (when present) are valid JSON", () => {
    for (const endpoint of allEndpoints) {
      if (endpoint.request) {
        expect(() => JSON.parse(endpoint.request!)).not.toThrow();
      }
    }
  });

  it("public listing list response uses PublicListing shape", () => {
    const listEndpoint = documented(
      PUBLIC_API_ENDPOINTS,
      "GET",
      "/api/listings",
    );
    const parsed = JSON.parse(listEndpoint.response);
    expect(() =>
      v.parse(PublicListingSchema, parsed.listings[0]),
    ).not.toThrow();
  });

  it("public category list and detail responses match their strict schemas", () => {
    const list = JSON.parse(
      documented(PUBLIC_API_ENDPOINTS, "GET", "/api/categories").response,
    );
    expect(() =>
      v.parse(
        v.strictObject({ categories: v.array(PublicCategorySummarySchema) }),
        list,
      ),
    ).not.toThrow();

    const detail = JSON.parse(
      documented(PUBLIC_API_ENDPOINTS, "GET", "/api/categories/:slug").response,
    );
    expect(() =>
      v.parse(v.strictObject({ category: PublicCategoryDetailSchema }), detail),
    ).not.toThrow();
  });

  /** The bundle the package endpoint documents in full. */
  const documentedPackageSlug = (): string =>
    JSON.parse(
      documented(PUBLIC_API_ENDPOINTS, "GET", "/api/packages/:slug").response,
    ).package.slug;

  it("the listing list also shows the packages on sale", () => {
    // A caller browsing what is for sale gets bundles as well as listings, so
    // an example showing only listings hides half the answer.
    const parsed = JSON.parse(
      documented(PUBLIC_API_ENDPOINTS, "GET", "/api/listings").response,
    );

    expect(Object.keys(parsed).toSorted()).toEqual(["listings", "packages"]);
    expect(parsed.packages.length).toBeGreaterThan(0);
    for (const bundle of parsed.packages) {
      expect(bundle.url).toBe(`/ticket/${bundle.slug}`);
      // Browsing and the package endpoint must describe the same bundle.
      expect(bundle.slug).toBe(documentedPackageSlug());
    }
  });

  it("the single listing example is one the endpoint could send", () => {
    const listing = JSON.parse(
      documented(PUBLIC_API_ENDPOINTS, "GET", "/api/listings/:slug").response,
    ).listing;

    // A listing on its own page may also carry the add-ons to choose from.
    expect(() => v.parse(PublicListingDetailSchema, listing)).not.toThrow();
  });

  it("only a listing sold by the day offers dates to choose", () => {
    const listing = JSON.parse(
      documented(PUBLIC_API_ENDPOINTS, "GET", "/api/listings/:slug").response,
    ).listing;

    // The endpoint adds the dates only for a daily listing, so a standard one
    // showing them documents an answer it never gives.
    expect("availableDates" in listing).toBe(listing.listingType === "daily");
  });

  it("toggling a listing answers with the state it was moved to", () => {
    const stateAfter = (action: string) =>
      JSON.parse(
        documented(
          ADMIN_API_ENDPOINTS,
          "POST",
          `/api/admin/listings/:listingId/${action}`,
        ).response,
      ).listing.active;

    expect(stateAfter("deactivate")).toBe(false);
    expect(stateAfter("reactivate")).toBe(true);
  });

  it("documents a bulk item, its linked units and a hold for part of the batch", () => {
    const path = "/api/admin/stock-items";
    const add = documented(ADMIN_API_ENDPOINTS, "POST", path);
    const link = documented(
      ADMIN_API_ENDPOINTS,
      "PUT",
      `${path}/:itemId/listings/:listingId`,
    );
    const quantity = JSON.parse(link.request!).quantity_required;
    const item = JSON.parse(add.request!);
    expect(quantity).toBeGreaterThan(1);
    expect(item.tracking_mode).toBe("bulk");
    expect(item.quantity).toBeGreaterThanOrEqual(quantity);
    const added = JSON.parse(add.response).item;
    expect(added).toMatchObject(item);

    const holds = "/api/admin/stock-holds";
    const create = documented(ADMIN_API_ENDPOINTS, "POST", holds);
    const release = documented(
      ADMIN_API_ENDPOINTS,
      "POST",
      `${holds}/:holdId/release`,
    );
    const list = documented(
      ADMIN_API_ENDPOINTS,
      "GET",
      `${path}/:itemId/holds`,
    );
    const { hold } = JSON.parse(create.response);
    const requested = JSON.parse(create.request!).quantity;
    expect(requested).toBeGreaterThan(0);
    expect(requested).toBeLessThan(item.quantity);
    expect(hold).toMatchObject({
      outcome: "open",
      quantity: requested,
      stock_item_id: added.id,
    });
    expect(JSON.parse(list.response)).toEqual({ holds: [hold] });
    expect(JSON.parse(release.request!)).toEqual({
      revision: hold.revision,
      stock_item_id: added.id,
    });
    expect(JSON.parse(release.response)).toEqual({
      hold: { ...hold, outcome: "released", revision: hold.revision + 1 },
    });
  });

  it("the documented create answer echoes the body created instant", () => {
    // The answer example is the booking the body example creates, so a caller
    // copying both reads one business time, not two.
    const endpoint = documented(
      ADMIN_API_ENDPOINTS,
      "POST",
      "/api/admin/attendees",
    );
    const requested = JSON.parse(endpoint.request!).created;
    const answered = JSON.parse(endpoint.response).attendee.created;
    expect(answered).toBe(requested);
  });

  it("a child rename answer changes one item's text and keeps the rest", () => {
    const renames = [
      {
        base: "/api/admin/attributes/:attributeId",
        child: "/options/:optionId",
        items: "options",
        singular: "attribute",
        textsAfter: ["Easy", "Very hard"],
      },
      {
        base: "/api/admin/questions/:questionId",
        child: "/answers/:answerId",
        items: "answers",
        singular: "question",
        textsAfter: ["Small", "Extra large"],
      },
    ] as const;
    for (const rename of renames) {
      const before = JSON.parse(
        documented(ADMIN_API_ENDPOINTS, "GET", rename.base).response,
      )[rename.singular];
      const after = JSON.parse(
        documented(ADMIN_API_ENDPOINTS, "PUT", `${rename.base}${rename.child}`)
          .response,
      )[rename.singular];
      const { [rename.items]: oldItems, ...oldRecord } = before;
      const { [rename.items]: newItems, ...newRecord } = after;
      // A child rename answers with the record exactly as the get example
      // holds it; only the renamed item's text moved.
      expect(newRecord).toEqual(oldRecord);
      expect(newItems).toEqual(
        oldItems.map((item: { text: string }, i: number) => ({
          ...item,
          text: rename.textsAfter[i],
        })),
      );
    }
  });

  it("no documented request asks for a blank or zero value", () => {
    // Every value in a request example is something a caller would copy, so an
    // empty name or a zero quantity would be a request the endpoint refuses.
    const blanks = allEndpoints
      .filter((endpoint: EndpointDoc) => endpoint.request !== undefined)
      .flatMap((endpoint: EndpointDoc) =>
        jsonLeaves(
          JSON.parse(endpoint.request!),
          `${endpoint.method} ${endpoint.path}`,
        ),
      )
      .filter(({ field, value }) => isBlank(value, field))
      .map(({ where }) => where);

    expect(blanks).toEqual([]);
  });

  it("documented JSON is indented so it can be read", () => {
    for (const endpoint of allEndpoints) {
      for (const body of [endpoint.request, endpoint.response]) {
        if (body === undefined) continue;
        assertStringIncludes(body, "\n  ");
      }
    }
  });

  it("every endpoint has a description", () => {
    for (const endpoint of allEndpoints) {
      expect(endpoint.description.length).toBeGreaterThan(0);
    }
  });

  it("every public API route has an OPTIONS preflight route", () => {
    const routes = Object.keys(apiRoutes);
    const preflights = new Set(
      routes
        .filter((key) => key.startsWith("OPTIONS "))
        .map((key) => key.slice("OPTIONS ".length)),
    );
    for (const key of routes.filter((key) => !key.startsWith("OPTIONS "))) {
      const path = key.slice(key.indexOf(" ") + 1);
      // The preflight exists for this path, and names a real one.
      expect(preflights.delete(path)).toBe(true);
    }
    // No preflight route is left without a route to answer for.
    expect([...preflights]).toEqual([]);
  });

  it("every public API route has a documented endpoint", () => {
    const documentedPaths = PUBLIC_API_ENDPOINTS.map(
      (e: EndpointDoc) => `${e.method} ${e.path}`,
    );
    // Derive expected routes from the actual apiRoutes export, excluding OPTIONS
    const expected = Object.keys(apiRoutes).filter(
      (k) => !k.startsWith("OPTIONS"),
    );
    expect(documentedPaths.sort()).toEqual(expected.sort());
  });

  it("every admin API route has a documented endpoint", async () => {
    const documentedPaths = ADMIN_API_ENDPOINTS.map(
      (e: EndpointDoc) => `${e.method} ${e.path}`,
    );
    // Every registered admin API route (listings, groups, holidays) must be
    // documented — no filter, so newly added routes fail until documented.
    const expected = await routeKeysOfLoaders(ADMIN_API_LOADERS);
    expect(documentedPaths.sort()).toEqual(expected.sort());
  });
});
