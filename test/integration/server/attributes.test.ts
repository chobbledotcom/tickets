import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { beforeEach, describe, it } from "@std/testing/bdd";
import { setAdminFeatureEnabled } from "#db/admin-features.ts";
import { listingAttributeOptions } from "#db/attributes.ts";
import { handleRequest } from "#routes";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
  expectStatus,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  assignTestAttributeOptions,
  createTestAttributeWithOptions,
} from "#test-utils/db-helpers/attributes.ts";
import {
  createTestListing,
  duplicateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { adminGet, getTestSession } from "#test-utils/session.ts";
import { enableFeature } from "#test-utils/settings.ts";

const postRepeatedOptions = async (
  path: string,
  optionIds: number[],
): Promise<Response> => {
  const { cookie, csrfToken } = await getTestSession();
  const body = new URLSearchParams([["csrfToken", csrfToken]]);
  for (const optionId of optionIds) body.append("optionIds", String(optionId));
  return handleRequest(
    new Request(`http://localhost${path}`, {
      body: body.toString(),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie,
        host: "localhost",
      },
      method: "POST",
    }),
  );
};

describeWithEnv("server (admin attributes)", { db: true }, () => {
  describe("GET /admin/attributes", () => {
    it("shows the empty state", async () => {
      await expectHtmlResponse(
        await adminGet("/admin/attributes"),
        200,
        "Listing Attributes",
        "No listing attributes yet.",
      );
    });

    it("lists existing attributes with option counts", async () => {
      await createTestAttributeWithOptions("Difficulty", ["Easy", "Hard"]);

      await expectHtmlResponse(
        await adminGet("/admin/attributes"),
        200,
        "Difficulty",
        "col-quantity",
        ">2</td>",
      );
    });
  });

  describe("listing attributes tab", () => {
    beforeEach(() => enableFeature("attributes"));

    it("returns 404 without changing choices when Attributes is disabled", async () => {
      const listing = await createTestListing({ name: "Hidden attributes" });
      await setAdminFeatureEnabled("attributes", false);
      expectStatus(404)(
        await adminGet(`/admin/listing/${listing.id}/attributes`),
      );
      expectStatus(404)(
        await postRepeatedOptions(
          `/admin/listing/${listing.id}/attributes`,
          [1],
        ),
      );
      expect(await listingAttributeOptions.getIds(listing.id)).toEqual([]);
    });

    it("shows the empty state when no attributes exist", async () => {
      const listing = await createTestListing({ name: "No attributes" });

      await expectHtmlResponse(
        await adminGet(`/admin/listing/${listing.id}/attributes`),
        200,
        "Attributes for No attributes",
        "No attributes created yet.",
      );
    });

    it("shows no error box on a plain page load", async () => {
      const listing = await createTestListing({ name: "Calm tagged listing" });
      await createTestAttributeWithOptions("Season", ["Summer"]);

      const html = await expectHtmlResponse(
        await adminGet(`/admin/listing/${listing.id}/attributes`),
        200,
        "Season",
      );
      // The tab loader once received the framework's page-context object in
      // its `error` parameter, so every load showed an error box reading
      // "[object Object]".
      assert(!html.includes("[object Object]"));
      assert(!html.includes('class="error"'));
    });

    it("shows available options and checked selections", async () => {
      const listing = await createTestListing({ name: "Tagged listing" });
      const attribute = await createTestAttributeWithOptions("Difficulty", [
        "Easy",
        "Hard",
      ]);
      await listingAttributeOptions.setIds(listing.id, [
        attribute.options[1]!.id,
      ]);

      const html = await expectHtmlResponse(
        await adminGet(`/admin/listing/${listing.id}/attributes`),
        200,
        "Difficulty",
        "Easy",
        "Hard",
      );
      expectIncludesAll(html, [
        `checked name="optionIds" type="checkbox" value="${
          attribute.options[1]!.id
        }"`,
        // Each attribute's options render as a row-based checkbox fieldset.
        '<fieldset class="checkboxes admin-form-section">',
      ]);
    });

    it("shows attributes that do not have options yet", async () => {
      const listing = await createTestListing({ name: "No option listing" });
      await createTestAttributeWithOptions("Audience", []);

      await expectHtmlResponse(
        await adminGet(`/admin/listing/${listing.id}/attributes`),
        200,
        "Audience",
        "No options for this attribute yet.",
      );
    });

    it("saves repeated option ids and drops invalid ids", async () => {
      const listing = await createTestListing({ name: "Saved attributes" });
      const attribute = await createTestAttributeWithOptions("Format", [
        "Online",
        "In person",
      ]);

      const response = await postRepeatedOptions(
        `/admin/listing/${listing.id}/attributes`,
        [
          attribute.options[0]!.id,
          attribute.options[0]!.id,
          999_999,
          attribute.options[1]!.id,
        ],
      );

      await expectFlashRedirect(
        `/admin/listing/${listing.id}/attributes`,
        "Attributes updated",
      )(response);
      expect(await listingAttributeOptions.getIds(listing.id)).toEqual(
        attribute.options.map((option) => option.id),
      );
    });
  });

  describe("listing duplication", () => {
    it("copies attribute selections onto the duplicate", async () => {
      const source = await createTestListing({ name: "Attr Source" });
      const format = await createTestAttributeWithOptions("Format", [
        "Online",
        "In person",
      ]);
      await assignTestAttributeOptions(source.id, format.options);

      const duplicate = await duplicateTestListing(source.id, {
        name: "Attr Duplicate",
      });

      expect(await listingAttributeOptions.getIds(duplicate.id)).toEqual(
        format.options.map((option) => option.id),
      );
    });
  });
});
