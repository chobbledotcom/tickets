import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { documented, PUBLIC_API_ENDPOINTS } from "./helpers.ts";

/** The routes the public API documents, as they read on the page — a change
 *  to any method, path, or route description updates what operators integrate
 *  against, so it lands here with the change. */
const ROUTES = PUBLIC_API_ENDPOINTS.map(({ description, method, path }) => ({
  description,
  method,
  path,
}));

describe("documented public endpoints", () => {
  it("expose exactly the browsing, booking, and package routes", () => {
    expect(ROUTES).toEqual([
      {
        description: "List all active, non-hidden listings",
        method: "GET",
        path: "/api/listings",
      },
      {
        description: "Get a single listing by slug",
        method: "GET",
        path: "/api/listings/:slug",
      },
      {
        description:
          "Check if spots are available (optional query: quantity, date)",
        method: "GET",
        path: "/api/listings/:slug/availability",
      },
      {
        description: expect.stringContaining("Create a booking."),
        method: "POST",
        path: "/api/listings/:slug/book",
      },
      {
        description:
          "Get a package bundle by slug: its whole-bundle price (per day count for customisable-days bundles), capacity, dates, and members with their required children",
        method: "GET",
        path: "/api/packages/:slug",
      },
      {
        description: expect.stringContaining("Book whole package bundles"),
        method: "POST",
        path: "/api/packages/:slug/book",
      },
      {
        description:
          "List all categories in tree order (requires Categories feature)",
        method: "GET",
        path: "/api/categories",
      },
      {
        description:
          "Get a single category by slug with its child categories and public listings (requires Categories feature)",
        method: "GET",
        path: "/api/categories/:slug",
      },
    ]);
  });

  it("distinguishes invalid input from a booking conflict", () => {
    for (const kind of ["listings", "packages"]) {
      const { description } = documented(
        PUBLIC_API_ENDPOINTS,
        "POST",
        `/api/${kind}/:slug/book`,
      );
      expectIncludesAll(description, [
        "The name is always required.",
        "email, phone, address and special_instructions",
        "customPrice in major units",
        "400 for malformed JSON",
        "404 for an unknown slug",
        "409 for",
        "415 for a content type other than application/json",
        "422 for invalid fields",
        "429 for too many attempts",
        "502 if checkout fails",
        ...(kind === "listings"
          ? ["registration is closed", "needs date"]
          : ["dayCount", "children", "hidden members"]),
      ]);
    }
  });

  it("document their booking request bodies exactly", () => {
    expect(
      JSON.parse(
        documented(PUBLIC_API_ENDPOINTS, "POST", "/api/listings/:slug/book")
          .request!,
      ),
    ).toEqual({
      email: "alice@example.com",
      name: "Alice Smith",
      quantity: 2,
    });
    expect(
      JSON.parse(
        documented(PUBLIC_API_ENDPOINTS, "POST", "/api/packages/:slug/book")
          .request!,
      ),
    ).toEqual({
      children: [{ parent: "tent-pitch", quantity: 1, slug: "extra-bedding" }],
      email: "alice@example.com",
      name: "Alice Smith",
      phone: "+447700900123",
      quantity: 1,
    });
  });

  it("state the whole documented package bundle", () => {
    const response = JSON.parse(
      documented(PUBLIC_API_ENDPOINTS, "GET", "/api/packages/:slug").response,
    );

    expect(response).toEqual({
      package: {
        description: "Two nights' camping with firepit hire",
        fields: "email,phone",
        maxPurchasable: 5,
        members: [
          {
            children: [
              {
                canPayMore: false,
                customisableDays: false,
                date: null,
                description: "A duvet and pillows for the tent.",
                fields: "email",
                imageAltText: null,
                imageUrl: null,
                isClosed: false,
                isSoldOut: false,
                listingType: "standard",
                location: null,
                maxPrice: 1200,
                maxPurchasable: 5,
                name: "Extra Bedding",
                nonTransferable: false,
                purchaseOnly: false,
                slug: "extra-bedding",
                unitPrice: 1200,
              },
            ],
            name: "Tent Pitch",
            quantity: 1,
            slug: "tent-pitch",
          },
          { name: "Firepit", quantity: 1, slug: "firepit" },
        ],
        minimum: 1,
        name: "Camping Weekend",
        priceMinor: 5500,
        slug: "camping-weekend",
      },
    });
  });

  it("name the fields of each booking body, and no booking has an update", () => {
    const listing = documented(
      PUBLIC_API_ENDPOINTS,
      "POST",
      "/api/listings/:slug/book",
    ).fields!;
    const bundle = documented(
      PUBLIC_API_ENDPOINTS,
      "POST",
      "/api/packages/:slug/book",
    ).fields!;

    expect(listing.map((row) => row.key)).toEqual([
      "address",
      "children",
      "customPrice",
      "date",
      "email",
      "name",
      "phone",
      "quantity",
      "special_instructions",
    ]);
    expect(bundle.map((row) => row.key)).toEqual([
      "address",
      "children",
      "date",
      "dayCount",
      "email",
      "name",
      "phone",
      "quantity",
      "special_instructions",
    ]);
    expect(listing.filter((row) => row.required).map((row) => row.key)).toEqual(
      ["name", "quantity"],
    );
    expect(bundle.filter((row) => row.required).map((row) => row.key)).toEqual([
      "name",
      "quantity",
    ]);
  });

  it("document a children entry with the keys the server reads", () => {
    /** The documented entry keys of one booking path's `children`. */
    const childKeysOf = (path: string) =>
      documented(PUBLIC_API_ENDPOINTS, "POST", path).fields!.find(
        (row) => row.key === "children",
      )?.value;
    const listOfEntries = (names: string[]) => ({
      form: "list_of",
      of: { form: "object", names },
    });

    // Only a package entry names the member it chooses an add-on for.
    expect(childKeysOf("/api/packages/:slug/book")).toEqual(
      listOfEntries(["customPrice", "parent", "quantity", "slug"]),
    );
    expect(childKeysOf("/api/listings/:slug/book")).toEqual(
      listOfEntries(["customPrice", "quantity", "slug"]),
    );
  });

  it("every key of a booking example is a documented field", () => {
    for (const path of [
      "/api/listings/:slug/book",
      "/api/packages/:slug/book",
    ]) {
      const endpoint = documented(PUBLIC_API_ENDPOINTS, "POST", path);
      const keys = endpoint.fields!.map((row) => row.key);

      expect(
        Object.keys(JSON.parse(endpoint.request!)).filter(
          (key) => !keys.includes(key),
        ),
      ).toEqual([]);
    }
  });
});
