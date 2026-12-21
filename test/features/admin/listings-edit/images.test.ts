/**
 * The Images field on a new physical-product listing: which form shows it,
 * and how the chosen pictures attach to the listing the create writes.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getImagesForItem } from "#db/images.ts";
import { getAllListings } from "#db/listings/records.ts";
import { requireValue } from "#shared/required-value.ts";
import { listingWithImages } from "#test-utils/admin-images.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectSeeOther } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { buildCreateListingForm } from "#test-utils/db-helpers/listing-forms.ts";
import { testListingInput } from "#test-utils/factories.ts";
import { withStorageDisabled } from "#test-utils/mocks.ts";
import {
  adminFormPost,
  adminGet,
  adminMultipartPost,
} from "#test-utils/session.ts";
import { storedImage } from "./fixtures.ts";

const emptyListing = async (name: string) =>
  (await getAllListings()).find((listing) => listing.name === name);

/** A listing with two linked pictures, in the order given. */
const listingWithTwoPictures = async (
  listingName: string,
  firstPicture: string,
  secondPicture: string,
) => {
  const { images, listing } = await listingWithImages(listingName, [
    firstPicture,
    secondPicture,
  ]);
  return {
    first: requireValue(images[0], "the first picture"),
    listing,
    second: requireValue(images[1], "the second picture"),
  };
};
const createWithImages = (
  name: string,
  imageIds: readonly number[],
  templateId = "physical-product",
) => ({
  ...buildCreateListingForm(testListingInput({ name })),
  imageIds: imageIds.map(String),
  templateId,
});

/** Assert the create was refused with the named message, and that no listing
 *  was written. */
const expectRefusedCreate = async (
  response: Response,
  message = "This form sent a field it does not show",
  status = 422,
): Promise<void> => {
  await expectFormError(response, message, status);
  expect(await getAllListings()).toEqual([]);
};

describeWithEnv(
  "a physical product create's pictures",
  { db: true, storage: "cdn" },
  () => {
    it("attaches the chosen pictures in order on both forms", async () => {
      for (const templateId of ["physical-product", "custom"] as const) {
        const first = await storedImage(`First ${templateId}`);
        const second = await storedImage(`Second ${templateId}`);
        const name = `Shipped ${templateId}`;

        const { response } = await adminMultipartPost(
          "/admin/listing",
          createWithImages(name, [second.id, first.id], templateId),
        );

        expectSeeOther(response);
        const listing = requireValue(
          await emptyListing(name),
          "The created listing is missing",
        );
        const attached = await getImagesForItem("listing", listing.id);
        expect(attached.map((image) => image.id)).toEqual([
          second.id,
          first.id,
        ]);
      }
    });

    it("refuses an id the library does not hold", async () => {
      const image = await storedImage("Kept");

      const { response } = await adminMultipartPost(
        "/admin/listing",
        createWithImages("Partly Shipped", [image.id, 999_999]),
      );

      await expectRefusedCreate(
        response,
        "One of the chosen pictures is no longer available. Please choose again.",
        409,
      );
    });

    it("refuses picture ids from a form that does not show the field", async () => {
      const image = await storedImage("Refused");

      const { response } = await adminMultipartPost("/admin/listing", {
        ...buildCreateListingForm(testListingInput({ name: "Digital" })),
        imageIds: [String(image.id)],
        templateId: "online-digital",
      });

      await expectRefusedCreate(response);
    });

    it("refuses picture ids while image storage is off", async () => {
      const image = await storedImage("No Storage");

      await withStorageDisabled(async () => {
        const { response } = await adminMultipartPost(
          "/admin/listing",
          createWithImages("No Storage Listing", [image.id]),
        );
        await expectRefusedCreate(
          response,
          "File storage is not configured.",
          503,
        );
      });
    });

    it("re-renders the chosen pictures when the create is refused", async () => {
      const first = await storedImage("First Preview");
      const second = await storedImage("Second Preview");

      const { response } = await adminMultipartPost("/admin/listing", {
        ...createWithImages("", [second.id, first.id]),
      });

      expect(response.status).toBe(422);
      const html = await response.text();
      const ids = [
        ...html.matchAll(/name="imageIds" type="hidden" value="(\d+)"/g),
      ].map((match) => match[1]);
      expect(ids).toEqual([String(second.id), String(first.id)]);
      expect(html.match(/class="listing-images-item"/g)?.length).toBe(2);
      assertStringIncludes(html, 'data-image-name="First Preview"');
      assertStringIncludes(
        html,
        'data-image-thumb="/image/First Preview-thumb.webp"',
      );
    });

    it("re-renders an empty picture selection when none was chosen", async () => {
      const { response } = await adminMultipartPost(
        "/admin/listing",
        createWithImages("", []),
      );

      expect(response.status).toBe(422);
      const html = await response.text();
      assert(html.includes("data-listing-images"));
      assert(!html.includes('name="imageIds"'));
    });
  },
);

describeWithEnv(
  "the Images tab on a saved listing",
  { db: true, storage: "cdn" },
  () => {
    it("renders the saved pictures in the shared picker field", async () => {
      const {
        listing,
        first: second,
        second: first,
      } = await listingWithTwoPictures("Pictured", "Second", "First");

      const html = await (
        await adminGet(`/admin/listing/${listing.id}/images`)
      ).text();

      assertStringIncludes(html, "data-listing-images");
      assertStringIncludes(html, "Choose images");
      assertStringIncludes(html, "Save Changes");
      assertStringIncludes(
        html,
        `action="/admin/listing/${listing.id}/images"`,
      );
      assertStringIncludes(html, `data-image-thumb="/image/second-thumb.webp"`);
      const secondPosition = html.indexOf(`value="${second.id}"`);
      const firstPosition = html.indexOf(`value="${first.id}"`);
      expect(secondPosition).toBeGreaterThan(-1);
      expect(firstPosition).toBeGreaterThan(secondPosition);
      assert(!html.includes('name="imageIds" type="checkbox"'));
      assert(!html.includes(`/admin/listing/${listing.id}/images/upload`));
    });

    it("writes the order the picker posts", async () => {
      const { listing, first, second } = await listingWithTwoPictures(
        "Reordered",
        "Order first",
        "Order second",
      );

      const { response } = await adminFormPost(
        `/admin/listing/${listing.id}/images`,
        { imageIds: [String(second.id), String(first.id)] },
      );

      expectRedirectWithFlash(
        `/admin/listing/${listing.id}/images`,
        "Images updated",
      )(response);
      expect(
        (await getImagesForItem("listing", listing.id)).map(
          (image) => image.id,
        ),
      ).toEqual([second.id, first.id]);
    });

    it("clears every link when the picker sends no pictures", async () => {
      const { listing } = await listingWithImages("Cleared", ["Remove me"]);

      await adminFormPost(`/admin/listing/${listing.id}/images`, {});

      expect(await getImagesForItem("listing", listing.id)).toEqual([]);
    });
  },
);

describeWithEnv(
  "the Images field on the new listing page",
  { db: true, storage: "cdn" },
  () => {
    const pageAt = async (path: string): Promise<string> => {
      const response = await adminGet(path);
      expect(response.status).toBe(200);
      return await response.text();
    };

    it("shows for the physical product and custom templates", async () => {
      for (const template of ["physical-product", "custom"]) {
        const html = await pageAt(`/admin/listing/new?template=${template}`);
        assertStringIncludes(html, "data-listing-images");
      }

      const digital = await pageAt(
        "/admin/listing/new?template=online-digital",
      );
      assert(!digital.includes("data-listing-images"));
    });

    it("is absent while image storage is off", async () => {
      await withStorageDisabled(async () => {
        for (const template of ["physical-product", "custom"]) {
          const html = await pageAt(`/admin/listing/new?template=${template}`);
          assert(!html.includes("data-listing-images"));
        }
      });
    });
  },
);
