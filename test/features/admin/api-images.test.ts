// Contract tests for the image library's admin JSON API reads and upload: the
// list order, one image with the records that show it, and the create body's
// validation. Technical surface — direct Deno tests (docs/e2e-tests.md).

import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { toBase64 } from "#crypto/utils.ts";
import { setItemsForImage } from "#db/images.ts";
import { records } from "#db/record-table.ts";
import { t } from "#i18n";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { loggedMessages } from "#test-utils/activity-log.ts";
import {
  type ApiImageRow,
  IMAGE_API_ROOT,
  imageApiPath,
  imageOnListingAndGroup,
  imageUploadBody,
  makeImage,
} from "#test-utils/admin-images.ts";
import { assertJson, expectApiError } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withStorageDisabled, withStorageMock } from "#test-utils/mocks.ts";
import { apiRequest } from "#test-utils/session.ts";
import { PNG_SIGNATURE } from "#test-utils/test-image.ts";

describeWithEnv("Admin API - Images", { db: true, storage: "cdn" }, () => {
  describe("GET /api/admin/images", () => {
    it("lists nothing when the library is empty", async () => {
      const body = await assertJson<{
        images: unknown[];
        storage_enabled: boolean;
      }>(apiRequest(IMAGE_API_ROOT), 200);
      expect(body).toEqual({ images: [], storage_enabled: true });
    });

    it("reports disabled storage without hiding the library", async () => {
      const body = await withStorageDisabled(() =>
        assertJson<{ images: unknown[]; storage_enabled: boolean }>(
          apiRequest(IMAGE_API_ROOT),
          200,
        ),
      );
      expect(body).toEqual({ images: [], storage_enabled: false });
    });

    it("lists every image in the library order with the records that show it", async () => {
      // Uploaded out of name order: the list sorts by name, then by upload.
      const zebra = await makeImage("Zebra");
      const apple = await makeImage("Apple");
      const older = await makeImage("Same");
      const newer = await makeImage("Same");
      const listing = await createTestListing({ name: "Summer" });
      await setItemsForImage(apple.id, [{ id: listing.id, kind: "listing" }]);

      await assertJson<{ images: ApiImageRow[] }>(
        apiRequest(IMAGE_API_ROOT),
        200,
        (body) => {
          expect(body.images.map((image) => image.id)).toEqual([
            apple.id,
            older.id,
            newer.id,
            zebra.id,
          ]);
          expect(body.images[0]!.items).toEqual([
            { item_id: listing.id, item_type: "listing" },
          ]);
          expect(body.images[0]!.url).toBe("/image/apple.webp");
          expect(body.images[0]!.thumb_url).toBe("/image/apple-thumb.webp");
          expect(body.images[3]!.items).toEqual([]);
        },
      );
    });
  });

  describe("GET /api/admin/images/:imageId", () => {
    it("answers one image with every record it shows on", async () => {
      const { group, image, listing } = await imageOnListingAndGroup(
        "Shared",
        "Summer",
        "Series",
      );

      await assertJson<{ image: ApiImageRow }>(
        apiRequest(imageApiPath(image.id)),
        200,
        (body) => {
          expect(body.image).toEqual({
            alt_text: "Alt Shared",
            delete_pending: false,
            id: image.id,
            items: [
              { item_id: group.id, item_type: "group" },
              { item_id: listing.id, item_type: "listing" },
            ],
            name: "Shared",
            thumb_url: "/image/shared-thumb.webp",
            url: "/image/shared.webp",
          });
        },
      );
    });
  });

  describe("POST /api/admin/images", () => {
    it("uploads the file and answers the stored record", async () => {
      await withStorageMock(async (fetchCalls) => {
        const body = await imageUploadBody("Summer poster");
        const answered = await assertJson<{ image: ApiImageRow }>(
          apiRequest(IMAGE_API_ROOT, { body, method: "POST" }),
          201,
          (created) => {
            expect(created.image).toMatchObject({
              alt_text: "Alt Summer poster",
              items: [],
              name: "Summer poster",
            });
            // Every stored image is transcoded to WebP under a fresh name.
            expect(created.image.url).toMatch(/^\/image\/[\w-]+\.webp$/);
            expect(created.image.thumb_url).toMatch(/^\/image\/[\w-]+\.webp$/);
            expect(created.image.thumb_url).not.toBe(created.image.url);
          },
        );
        // The full-size file and its thumbnail, one upload each.
        expect(fetchCalls.filter((url) => url.endsWith(".webp")).length).toBe(
          2,
        );
        expect(await records.images.find(answered.image.id)).toMatchObject({
          altText: "Alt Summer poster",
          name: "Summer poster",
        });
        assertArrayIncludes(await loggedMessages(), [
          "Image 'Summer poster' uploaded",
        ]);
      });
    });

    it("refuses an upload when storage is off", async () => {
      const body = await imageUploadBody("No storage");
      await withStorageDisabled(() =>
        expectApiError(
          apiRequest(IMAGE_API_ROOT, { body, method: "POST" }),
          503,
          "File storage is not configured.",
        ),
      );
    });

    it("refuses a file that is not base64 text", async () => {
      const body = await imageUploadBody("Not base64", { file: "not base64!" });
      await expectApiError(
        apiRequest(IMAGE_API_ROOT, { body, method: "POST" }),
        422,
        "file must be base64 text",
      );
    });

    it("refuses a PNG signature without pixels before storage", async () => {
      await withStorageMock(async (calls) => {
        const body = {
          content_type: "image/png",
          file: toBase64(PNG_SIGNATURE),
          name: "Truncated",
        };
        await expectApiError(
          apiRequest(IMAGE_API_ROOT, { body, method: "POST" }),
          422,
          "File does not appear to be a valid image",
        );
        expect(calls).toEqual([]);
        expect(await assertJson(apiRequest(IMAGE_API_ROOT), 200)).toEqual({
          images: [],
          storage_enabled: true,
        });
      });
    });

    it("refuses a format the image pipeline cannot decode", async () => {
      const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
      const body = await imageUploadBody("Animated", {
        content_type: "image/gif",
        file: toBase64(gif),
      });
      await expectApiError(
        apiRequest(IMAGE_API_ROOT, { body, method: "POST" }),
        422,
        "Image must be a JPEG, PNG, or WebP file",
      );
    });

    it("names the required fields it is missing", async () => {
      const bodies = [
        {
          body: { content_type: "image/png", file: "AAAA" },
          error: "Image name is required",
        },
        {
          body: { file: "AAAA", name: "No type" },
          error: "content_type is required",
        },
        {
          body: { content_type: "image/png", name: "No file" },
          error: "file is required",
        },
      ];
      for (const { body, error } of bodies) {
        await expectApiError(
          apiRequest(IMAGE_API_ROOT, { body, method: "POST" }),
          422,
          error,
        );
      }
    });

    it("refuses a text field that is not text", async () => {
      const nameBody = await imageUploadBody("Not text", { name: 7 });
      const altBody = await imageUploadBody("Not text", { alt_text: 7 });
      const cases = [
        { body: nameBody, error: "name must be a string" },
        { body: altBody, error: "alt_text must be a string" },
      ];
      for (const { body, error } of cases) {
        await expectApiError(
          apiRequest(IMAGE_API_ROOT, { body, method: "POST" }),
          422,
          error,
        );
      }
    });

    it("refuses a name past the image input cap", async () => {
      const body = await imageUploadBody("x".repeat(MAX_INPUT_LENGTH + 1));
      await expectApiError(
        apiRequest(IMAGE_API_ROOT, { body, method: "POST" }),
        422,
        t("fields.validation.max_length", {
          label: t("images.field.name"),
          max: MAX_INPUT_LENGTH,
        }),
      );
    });

    it("uploads an image with no alt text", async () => {
      await withStorageMock(async () => {
        const body = await imageUploadBody("No alt", { alt_text: undefined });
        await assertJson<{ image: ApiImageRow }>(
          apiRequest(IMAGE_API_ROOT, { body, method: "POST" }),
          201,
          (created) => {
            expect(created.image.alt_text).toBe("");
            expect(created.image.name).toBe("No alt");
          },
        );
      });
    });
  });
});
