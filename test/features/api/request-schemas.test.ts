import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  ApiQuantitySchema,
  ListingBookingBodySchema,
  PackageBookingBodySchema,
  PackageChildrenSchema,
} from "#features/api/request-schemas.ts";

const accepts = (schema: v.GenericSchema, input: unknown): boolean =>
  v.safeParse(schema, input).success;
const outputOf = (schema: v.GenericSchema, input: unknown): unknown =>
  v.parse(schema, input);

/** The message the booking route answers for a body. */
const refusalOf = (body: Record<string, unknown>): string => {
  const parsed = v.safeParse(ListingBookingBodySchema, body);
  expect(parsed.success).toBe(false);
  return parsed.issues![0].message;
};

/** The `children` value that one booking body reads to. */
const listingChildren = (children: unknown) =>
  v.parse(ListingBookingBodySchema, { children, quantity: 1 }).children;
const packageChildren = (children: unknown) =>
  v.parse(PackageBookingBodySchema, { children, quantity: 1 }).children;

describe("ApiQuantitySchema", () => {
  it("accepts positive integers as numbers or digit strings", () => {
    for (const input of [1, 2, 100, "2", "10", " 2 "]) {
      expect(accepts(ApiQuantitySchema, input)).toBe(true);
    }
  });

  it("coerces a digit string to a number", () => {
    // The transform must run: "2" becomes the number 2, not the string "2".
    expect(outputOf(ApiQuantitySchema, "2")).toBe(2);
    expect(outputOf(ApiQuantitySchema, " 07 ")).toBe(7);
    expect(outputOf(ApiQuantitySchema, 3)).toBe(3);
  });

  it("rejects zero and negatives (minimum is 1)", () => {
    for (const input of [0, -0, -1, -5, "0"]) {
      expect(accepts(ApiQuantitySchema, input)).toBe(false);
    }
  });

  it("rejects non-integer and unsafe numbers", () => {
    for (const input of [1.5, 2.0001, 0.5, 1e21, "99999999999999999999"]) {
      expect(accepts(ApiQuantitySchema, input)).toBe(false);
    }
  });

  it("rejects non-digit and empty strings", () => {
    for (const input of ["", " ", "abc", "2.5", "2px", "+2"]) {
      expect(accepts(ApiQuantitySchema, input)).toBe(false);
    }
  });
});

describe("the booking body quantity", () => {
  it("requires the quantity key", () => {
    expect(refusalOf({ name: "Ada" })).toBe("Quantity is required");
  });

  it("refuses a malformed, fractional, null or non-scalar quantity", () => {
    // A JSON null stringifies to "null" and an array to its first element,
    // so neither may reach the digit check.
    for (const quantity of [
      "not-a-number",
      "2x",
      "2.5",
      -1,
      null,
      [3],
      { quantity: 3 },
      true,
    ]) {
      expect(refusalOf({ quantity })).toBe(
        "Quantity must be a whole number of 1 or more",
      );
    }
  });

  it("refuses an explicit zero with its own message", () => {
    expect(refusalOf({ quantity: 0 })).toBe("Quantity must be at least 1");
    expect(refusalOf({ quantity: "0" })).toBe("Quantity must be at least 1");
  });

  it("reads the quantity as a number and keeps other keys as sent", () => {
    expect(
      v.parse(PackageBookingBodySchema, {
        dayCount: "3",
        email: "alice@example.com",
        quantity: "2",
        specialInstructions: "Ground floor",
      }),
    ).toEqual({
      children: [],
      date: null,
      dayCount: "3",
      email: "alice@example.com",
      quantity: 2,
      specialInstructions: "Ground floor",
    });
  });

  it("refuses non-string contact fields", () => {
    expect(refusalOf({ email: 7, quantity: 1 })).toBe("email must be text");
    expect(refusalOf({ name: { bad: 1 }, quantity: 1 })).toBe(
      "name must be text",
    );
  });
});

describe("the booking body date", () => {
  it("reads a real calendar day, trimmed", () => {
    for (const schema of [ListingBookingBodySchema, PackageBookingBodySchema]) {
      expect(v.parse(schema, { date: " 2026-03-01 ", quantity: 1 }).date).toBe(
        "2026-03-01",
      );
    }
  });

  it("reads an absent or unusable date as null", () => {
    const unusable = [null, "2026-02-30", "soon", 20260301, ["2026-03-01"]];
    for (const date of unusable) {
      expect(
        v.parse(ListingBookingBodySchema, { date, quantity: 1 }).date,
      ).toBe(null);
    }
    expect(v.parse(ListingBookingBodySchema, { quantity: 1 }).date).toBe(null);
  });
});

describe("the listing booking children", () => {
  it("reads an absent selection as an empty array", () => {
    expect(listingChildren(undefined)).toEqual([]);
    expect(listingChildren(null)).toEqual([]);
    expect(v.parse(ListingBookingBodySchema, { quantity: 1 }).children).toEqual(
      [],
    );
  });

  it("parses a minimal valid entry (slug + quantity)", () => {
    expect(listingChildren([{ quantity: "2", slug: "gig" }])).toEqual([
      { quantity: 2, slug: "gig" },
    ]);
  });

  it("reads a malformed selection as null", () => {
    for (const children of [
      "nope",
      [{ quantity: 2, slug: "" }],
      [{ quantity: 2 }],
      [{ quantity: 0, slug: "gig" }],
      [{ quantity: 1.5, slug: "gig" }],
      [{ customPrice: -1, quantity: 1, slug: "g" }],
      [{ customPrice: Number.NaN, quantity: 1, slug: "g" }],
      [{ customPrice: Number.POSITIVE_INFINITY, quantity: 1, slug: "g" }],
    ]) {
      expect(listingChildren(children)).toBe(null);
    }
  });

  it("accepts a customPrice of zero or more and drops a parent", () => {
    // Only a package entry names a parent member. A listing reads none.
    expect(
      listingChildren([
        { customPrice: 0, quantity: 1, slug: "g" },
        { customPrice: 12.5, parent: "", quantity: 1, slug: "h" },
      ]),
    ).toEqual([
      { customPrice: 0, quantity: 1, slug: "g" },
      { customPrice: 12.5, quantity: 1, slug: "h" },
    ]);
  });
});

describe("the package booking children", () => {
  it("requires a non-empty parent on every entry", () => {
    expect(
      packageChildren([{ parent: "pkg", quantity: 1, slug: "g" }]),
    ).toEqual([{ parent: "pkg", quantity: 1, slug: "g" }]);
    // Missing or empty parent — the one field the package entry adds.
    expect(packageChildren([{ quantity: 1, slug: "g" }])).toBe(null);
    expect(packageChildren([{ parent: "", quantity: 1, slug: "g" }])).toBe(
      null,
    );
  });

  it("still reads an absent selection as an empty array", () => {
    expect(packageChildren(undefined)).toEqual([]);
    expect(packageChildren(null)).toEqual([]);
    expect(outputOf(PackageChildrenSchema, undefined)).toEqual([]);
  });

  it("still enforces the shared entry rules (slug, quantity)", () => {
    expect(packageChildren([{ parent: "pkg", quantity: 0, slug: "g" }])).toBe(
      null,
    );
    expect(packageChildren([{ parent: "pkg", quantity: 1, slug: "" }])).toBe(
      null,
    );
  });
});
