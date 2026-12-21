import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  checkBookingRateLimit,
  rawBodyField,
  readBookingBody,
  resolveCustomPrice,
  validateApiContact,
  withActiveListing,
  withApiBody,
  withSlugLoaded,
} from "#routes/api/helpers.ts";
import { ListingBookingBodySchema } from "#routes/api/request-schemas.ts";
import { MAX_BOOKING_ATTEMPTS } from "#shared/limits.ts";
import { storedListingFields } from "#shared/listing-fields.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const expectError = async (
  result: unknown,
  status: number,
  error: string,
): Promise<void> => {
  expect(result).toBeInstanceOf(Response);
  const response = result as Response;
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
};

describe("readBookingBody", () => {
  it("answers each refused quantity with a 422 and its message", async () => {
    const refusals: [Record<string, unknown>, string][] = [
      [{}, "Quantity is required"],
      [{ quantity: "2.5" }, "Quantity must be a whole number of 1 or more"],
      [{ quantity: 0 }, "Quantity must be at least 1"],
    ];
    for (const [body, error] of refusals) {
      await expectError(
        readBookingBody(ListingBookingBodySchema, body),
        422,
        error,
      );
    }
  });

  it("returns the read body", () => {
    expect(
      readBookingBody(ListingBookingBodySchema, { name: "Ada", quantity: "3" }),
    ).toEqual({ children: [], date: null, name: "Ada", quantity: 3 });
  });
});

describeWithEnv("API booking helper inputs", { db: true }, () => {
  it("loads only an active listing and returns the exact missing error", async () => {
    const active = await createTestListing({ name: "Active listing" });
    const inactive = await createTestListing({ name: "Inactive listing" });
    await deactivateTestListing(inactive.id);
    const wrapped = withActiveListing((_request, listing) =>
      Promise.resolve(Response.json({ id: listing.id })),
    );

    const activeResponse = await wrapped(new Request("http://localhost"), {
      slug: active.slug,
    });
    expect(await activeResponse.json()).toEqual({ id: active.id });
    await expectError(
      await wrapped(new Request("http://localhost"), { slug: inactive.slug }),
      404,
      "Listing not found",
    );
    await expectError(
      await wrapped(new Request("http://localhost"), { slug: "missing" }),
      404,
      "Listing not found",
    );
  });

  it("parses a custom price only for a pay-more listing", async () => {
    const fixed = await createTestListing({ unitPrice: 1000 });
    const flexible = await createTestListing({
      canPayMore: true,
      maxPrice: 2000,
      unitPrice: 1000,
    });

    // A fixed-price listing ignores the posted price; only a pay-more listing reads it.
    expect([
      resolveCustomPrice(fixed, "15.00"),
      resolveCustomPrice(flexible, "15.00"),
      resolveCustomPrice(flexible, 15),
    ]).toEqual([undefined, 1500, 1500]);
  });

  it("returns the custom-price validation message", async () => {
    const listing = await createTestListing({
      canPayMore: true,
      maxPrice: 2000,
      unitPrice: 1000,
    });
    const result = resolveCustomPrice(listing, "9.99");

    expect(result).toBeInstanceOf(Response);
    expect(await (result as Response).json()).toEqual({
      error: "Price must be at least the minimum ticket price",
    });
  });

  it("records attempts per client IP and returns the exact rate-limit response", async () => {
    await withRequestContext(
      async () => {
        for (let attempt = 0; attempt < MAX_BOOKING_ATTEMPTS; attempt++) {
          expect(await checkBookingRateLimit()).toBeNull();
        }
      },
      { clientIp: "192.0.2.25" },
    );
    expect(
      await withRequestContext(() => checkBookingRateLimit(), {
        clientIp: "192.0.2.26",
      }),
    ).toBeNull();
    const limited = await withRequestContext(() => checkBookingRateLimit(), {
      clientIp: "192.0.2.25",
    });
    expect(limited).toBeInstanceOf(Response);
    expect((limited as Response).status).toBe(429);
    expect((limited as Response).headers.get("retry-after")).toBe("600");
    expect(await (limited as Response).json()).toEqual({
      error: "Too many booking attempts. Please try again later.",
    });
  });
});

describe("API helper composition", () => {
  it("passes a valid body to its handler", async () => {
    const response = await withApiBody(
      new Request("http://localhost/api", {
        body: '{"quantity":2}',
        method: "POST",
      }),
      (body) => Promise.resolve(Response.json({ body }, { status: 201 })),
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ body: { quantity: 2 } });
  });

  it("distinguishes malformed JSON from a body of the wrong shape", async () => {
    for (const [raw, status] of [
      ["{", 400],
      ["null", 422],
      ["[]", 422],
    ] as const) {
      const response = await withApiBody(
        new Request("http://localhost/api", { body: raw, method: "POST" }),
        () => Promise.resolve(Response.json({ ok: true })),
      );
      await expectError(response, status, "Invalid JSON body");
    }
  });

  it("passes a loader response through without calling the handler", async () => {
    const failure = Response.json({ error: "Gone" }, { status: 404 });
    let handled = false;
    const wrapped = withSlugLoaded(() => Promise.resolve(failure))(() => {
      handled = true;
      return Promise.resolve(Response.json({ ok: true }));
    });

    expect(
      await wrapped(new Request("http://localhost"), { slug: "gone" }),
    ).toBe(failure);
    expect(handled).toBe(false);
  });

  it("passes the loaded value to the handler", async () => {
    const wrapped = withSlugLoaded((slug: string) =>
      Promise.resolve({ slug: `${slug}-loaded` }),
    )((_request, loaded) => Promise.resolve(Response.json({ loaded })));

    const response = await wrapped(new Request("http://localhost"), {
      slug: "item",
    });
    expect(await response.json()).toEqual({ loaded: { slug: "item-loaded" } });
  });

  it("reads raw JSON body values as trimmed strings or empty when nullish", () => {
    expect(rawBodyField(null)).toBe("");
    expect(rawBodyField(undefined)).toBe("");
    expect(rawBodyField(2)).toBe("2");
    expect(rawBodyField(false)).toBe("false");
    expect(rawBodyField("  Ground floor  ")).toBe("Ground floor");
  });

  it("validates public API contact fields directly from the JSON body", async () => {
    const contact = validateApiContact(
      {
        email: " ada@example.com ",
        name: " Ada ",
        special_instructions: " Ground floor ",
      },
      storedListingFields("email,special_instructions"),
      false,
    );
    expect(contact).toEqual({
      address: "",
      email: "ada@example.com",
      name: "Ada",
      phone: "",
      special_instructions: "Ground floor",
    });

    const missing = validateApiContact(
      { name: "Ada" },
      storedListingFields("email"),
      false,
    );
    await expectError(missing, 422, "Your Email is required");
  });
});
