import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  getAllAttributesWithOptions,
  getAttributeWithOptions,
  listingAttributeOptions,
} from "#db/attributes.ts";
import { records } from "#db/record-table.ts";
import { handleRequest } from "#routes";
import {
  assertApiDeleteOk,
  expectRejectsEmptyName,
} from "#test-utils/assertions/requests.ts";
import { assertJson } from "#test-utils/assertions.ts";
import {
  createTestAttribute,
  createTestAttributeOption,
} from "#test-utils/db-helpers/attributes.ts";
import { describeWithAttributes } from "#test-utils/feature-suites.ts";
import {
  apiRequest,
  createTestManagerSession,
  requestAsSession,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";

describeWithAttributes("Admin API - Attributes", { db: true }, () => {
  describe("GET /api/admin/attributes", () => {
    it("lists attributes with their options", async () => {
      const attribute = await createTestAttribute("Guest Capacity");
      await createTestAttributeOption(attribute.id, "20-200 guests", 0);
      await createTestAttributeOption(attribute.id, "50-300 guests", 1);

      await assertJson(apiRequest("/api/admin/attributes"), 200, (body) => {
        expect(body.attributes.length).toBe(1);
        expect(body.attributes[0].name).toBe("Guest Capacity");
        expect(
          body.attributes[0].options.map((o: { text: string }) => o.text),
        ).toEqual(["20-200 guests", "50-300 guests"]);
      });
    });

    it("returns empty array when no attributes exist", async () => {
      await assertJson(apiRequest("/api/admin/attributes"), 200, (body) => {
        expect(body.attributes).toEqual([]);
      });
    });
  });

  describe("GET /api/admin/attributes/:attributeId", () => {
    it("returns one attribute with its options", async () => {
      const attribute = await createTestAttribute("Player Count");
      const option = await createTestAttributeOption(
        attribute.id,
        "1-4 players",
        0,
      );

      await assertJson(
        apiRequest(`/api/admin/attributes/${attribute.id}`),
        200,
        (body) => {
          expect(body.attribute.name).toBe("Player Count");
          expect(body.attribute.options).toEqual([
            {
              attribute_id: attribute.id,
              id: option.id,
              sort_order: 0,
              text: "1-4 players",
            },
          ]);
        },
      );
    });
  });

  describe("POST /api/admin/attributes", () => {
    it("creates an attribute with an empty option list", async () => {
      await assertJson(
        apiRequest("/api/admin/attributes", {
          body: { name: "Game Length" },
          method: "POST",
        }),
        201,
        (body) => {
          expect(body.attribute.name).toBe("Game Length");
          expect(body.attribute.options).toEqual([]);
          expect(body.attribute.id).toBeGreaterThan(0);
        },
      );
      const all = await getAllAttributesWithOptions();
      expect(all.map((attribute) => attribute.name)).toEqual(["Game Length"]);
    });

    it("places each new attribute after the stored ones", async () => {
      const first = await assertJson(
        apiRequest("/api/admin/attributes", {
          body: { name: "First" },
          method: "POST",
        }),
        201,
      );
      const second = await assertJson(
        apiRequest("/api/admin/attributes", {
          body: { name: "Second" },
          method: "POST",
        }),
        201,
      );
      expect(second.attribute.sort_order).toBeGreaterThan(
        first.attribute.sort_order,
      );
    });

    it("returns error when name is missing", async () => {
      await assertJson(
        apiRequest("/api/admin/attributes", { body: {}, method: "POST" }),
        400,
        (body) => {
          expect(body.error).toBe("name is required");
        },
      );
    });
  });

  describe("PUT /api/admin/attributes/:attributeId", () => {
    it("renames an attribute and keeps its options", async () => {
      const attribute = await createTestAttribute("Old Name");
      await createTestAttributeOption(attribute.id, "Kept", 0);

      await assertJson(
        apiRequest(`/api/admin/attributes/${attribute.id}`, {
          body: { name: "New Name" },
          method: "PUT",
        }),
        200,
        (body) => {
          expect(body.attribute.name).toBe("New Name");
          expect(
            body.attribute.options.map((o: { text: string }) => o.text),
          ).toEqual(["Kept"]);
        },
      );
    });

    it("rejects a supplied non-string name instead of coercing it", async () => {
      // The shared update parser stringifies whatever it finds; the declared
      // body type promises a string, so a number, an object, and null are a
      // 400 rather than a stored "[object Object]".
      const attribute = await createTestAttribute("Unchanged");
      for (const name of [42, {}, null]) {
        await assertJson(
          apiRequest(`/api/admin/attributes/${attribute.id}`, {
            body: { name },
            method: "PUT",
          }),
          400,
          (body) => {
            expect(body.error).toBe("name must be a string");
          },
        );
      }
    });

    it("returns 404 for a non-existent attribute", async () => {
      await assertJson(
        apiRequest("/api/admin/attributes/99999", {
          body: { name: "Nope" },
          method: "PUT",
        }),
        404,
        (body) => {
          expect(body.error).toBe("Attribute not found");
        },
      );
    });

    it("rejects an empty name", async () => {
      const attribute = await createTestAttribute();
      await expectRejectsEmptyName(`/api/admin/attributes/${attribute.id}`);
    });

    it("reads a stored empty name as an update, not a create", async () => {
      // Only a write outside this API can store an empty name, but the update
      // path must still treat such a row as existing: an absent name falls back
      // to the stored value (and fails as "cannot be empty"), not to the
      // create path's "is required".
      const row = await records.attributes.insert({ name: "" });
      await assertJson(
        apiRequest(`/api/admin/attributes/${row.id}`, {
          body: {},
          method: "PUT",
        }),
        400,
        (body) => {
          expect(body.error).toBe("name cannot be empty");
        },
      );
    });
  });

  describe("DELETE /api/admin/attributes/:attributeId", () => {
    it("deletes an attribute, its options, and the listing links", async () => {
      const attribute = await createTestAttribute("To Delete");
      const option = await createTestAttributeOption(attribute.id, "Used", 0);
      const listing = await createListingWithOption(option.id);

      await assertApiDeleteOk(
        `/api/admin/attributes/${attribute.id}`,
        "To Delete",
      );

      expect(await getAttributeWithOptions(attribute.id)).toBeNull();
      expect(await listingAttributeOptions.getIds(listing.id)).toEqual([]);
    });
  });

  // Attribute management is owner-only in the dashboard, so the JSON API must
  // reject managers too (a cookie-authenticated manager would otherwise reach
  // owner-gated operations through the API).
  describe("owner-only authorization", () => {
    it("rejects a manager listing attributes with 403 Forbidden", async () => {
      const res = await handleRequest(
        requestAsSession("/api/admin/attributes", {
          cookie: await createTestManagerSession(),
          csrfToken: await testCsrfToken(),
        }),
      );
      expect(res.status).toBe(403);
    });

    it("accepts an owner cookie session", async () => {
      await assertJson(
        handleRequest(
          requestAsSession("/api/admin/attributes", {
            cookie: await testCookie(),
            csrfToken: await testCsrfToken(),
          }),
        ),
        200,
      );
    });
  });

  /** One listing linked to one attribute option, through the API's own write
   * path, so delete-cascade tests exercise the real link rows. */
  async function createListingWithOption(optionId: number) {
    const body = await assertJson(
      apiRequest("/api/admin/listings", {
        body: {
          attribute_option_ids: [optionId],
          max_attendees: 1,
          name: "Linked listing",
        },
        method: "POST",
      }),
      201,
    );
    return body.listing as { id: number };
  }
});
