// Contract tests for the image library's admin JSON API writes: the metadata
// and link update, the roles that may change a Site image, and the delete.
// Technical surface — direct Deno tests (docs/e2e-tests.md).

import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { execute, getDb } from "#db/client.ts";
import {
  getImagesForItem,
  getImageUsesForImage,
  imageLinks,
} from "#db/images.ts";
import { records } from "#db/record-table.ts";
import type { SqlStatement } from "#db/sql.ts";
import { imageRecord } from "#features/images/record.ts";
import { apiDeleteAs, apiPutAs } from "#test/features/admin/parity/helpers.ts";
import { loggedMessages } from "#test-utils/activity-log.ts";
import {
  type ApiImageRow,
  expectImageDeleteError,
  expectImageName,
  expectStorageFilesDeleted,
  imageApiPath,
  imageOnListing,
  imageOnPage,
  makeImage,
  putImage,
} from "#test-utils/admin-images.ts";
import { assertApiDeleteOk } from "#test-utils/assertions/requests.ts";
import { assertJson, expectApiError } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { emptyResultSet } from "#test-utils/db-helpers/result-set.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  withCdnRejecting,
  withStorageDisabled,
  withStorageMock,
} from "#test-utils/mocks.ts";
import { racedBy } from "#test-utils/record-queries.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { featureSetting, testWithSetting } from "#test-utils/settings.ts";

describeWithEnv(
  "Admin API - Image writes",
  { db: true, storage: "cdn" },
  () => {
    describe("PUT /api/admin/images/:imageId", () => {
      it("renames the image and replaces the records that show it", async () => {
        const { image, listingId } = await imageOnListing("Before");
        const group = await createTestGroup({ name: "Series" });

        await assertJson<{ image: ApiImageRow }>(
          putImage(image.id, {
            alt_text: "A poster",
            items: [{ item_id: group.id, item_type: "group" }],
            name: "After",
          }),
          200,
          (body) => {
            expect(body.image).toMatchObject({
              alt_text: "A poster",
              items: [{ item_id: group.id, item_type: "group" }],
              name: "After",
            });
          },
        );
        expect(await records.images.find(image.id)).toMatchObject({
          altText: "A poster",
          name: "After",
        });
        expect(await getImageUsesForImage(image.id)).toEqual([
          {
            imageId: image.id,
            itemId: group.id,
            itemType: "group",
            sortOrder: 0,
          },
        ]);
        // The listing lost the image when the links were replaced.
        expect(await getImagesForItem("listing", listingId)).toEqual([]);
        assertArrayIncludes(await loggedMessages(), ["Image 'After' updated"]);
      });

      it("leaves the links alone when the body names none", async () => {
        const { image, listingId } = await imageOnListing("Keeps links");

        await assertJson(
          putImage(image.id, { name: "Renamed only" }),
          200,
          (body) => {
            expect(body.image.items).toEqual([
              { item_id: listingId, item_type: "listing" },
            ]);
          },
        );
        expect(await getImageUsesForImage(image.id)).toHaveLength(1);
      });

      it("clears every link when the body names an empty list", async () => {
        const { image } = await imageOnListing("Unlinked");

        await assertJson(putImage(image.id, { items: [] }), 200, (body) =>
          expect(body.image.items).toEqual([]),
        );
        expect(await getImageUsesForImage(image.id)).toEqual([]);
      });

      it("answers with the links the primary holds, not a lagging replica", async () => {
        const { image, listingId } = await imageOnListing("Replica lag");

        using _env = withEnv({ DB_URL: "libsql://replica.test" });
        const db = getDb();
        const realExecute = db.execute.bind(db);
        // A replica that has not caught up with the links the write replaced.
        using _replica = stub(db, "execute", (statement: SqlStatement) =>
          statement.sql.includes("FROM image_uses")
            ? Promise.resolve(emptyResultSet())
            : realExecute(statement),
        );
        await assertJson<{ image: ApiImageRow }>(
          putImage(image.id, {
            items: [{ item_id: listingId, item_type: "listing" }],
          }),
          200,
          (body) => {
            expect(body.image.items).toEqual([
              { item_id: listingId, item_type: "listing" },
            ]);
          },
        );
      });

      it("refuses an image a page shows, for a manager", async () => {
        const image = await imageOnPage("On a page", "visit", "Visit");

        const response = await apiPutAs(
          imageApiPath(image.id),
          { name: "Manager rename" },
          await createTestManagerSession(),
        );
        expect(response.status).toBe(403);
        expect((await response.json()).error).toBe(
          "This image is used by public site content — only site editors can manage it.",
        );
        await expectImageName(image.id, "On a page");
        assertArrayIncludes(await loggedMessages(), [
          "Image 'On a page' denied",
        ]);
      });

      it("refuses a manager update when a page gains the image before the write", async () => {
        const image = await makeImage("New page image");
        const page = await createTestSitePage("race", { name: "Race" });
        const manager = await createTestManagerSession();
        const reply = await racedBy(
          () =>
            execute(
              imageLinks.linkStatement(
                image.id,
                { id: page.id, kind: "page" },
                { sortOrder: 0 },
              ),
            ),
          () => apiPutAs(imageApiPath(image.id), { name: "Changed" }, manager),
        );
        expect(reply.status).toBe(403);
        await expectImageName(image.id, "New page image");
      });

      it("lets a manager rename an image not on site content without changing links", async () => {
        const { image, listingId } = await imageOnListing("Manager ok");

        await assertJson<{ image: ApiImageRow }>(
          apiPutAs(
            imageApiPath(image.id),
            { name: "Manager renamed" },
            await createTestManagerSession(),
          ),
          200,
          (body) => {
            expect(body.image).toMatchObject({
              items: [{ item_id: listingId, item_type: "listing" }],
              name: "Manager renamed",
            });
          },
        );
        await expectImageName(image.id, "Manager renamed");
      });

      it("refuses a manager's news post link", async () => {
        const image = await makeImage("Manager link");

        const response = await apiPutAs(
          imageApiPath(image.id),
          { items: [{ item_id: 1, item_type: "news" }] },
          await createTestManagerSession(),
        );
        expect(response.status).toBe(403);
        expect((await response.json()).error).toBe(
          "Only an owner or editor can link an image to a news post or a page.",
        );
        expect(await getImageUsesForImage(image.id)).toEqual([]);
      });

      testWithSetting(
        "lets an editor link a page",
        featureSetting("site"),
        async () => {
          const image = await makeImage("Editor link");
          const page = await createTestSitePage("plan", { name: "Plan" });
          const { cookie } = await createTestEditorSession();

          await assertJson(
            apiPutAs(
              imageApiPath(image.id),
              { items: [{ item_id: page.id, item_type: "page" }] },
              cookie,
            ),
            200,
            (body) => {
              expect(body.image.items).toEqual([
                { item_id: page.id, item_type: "page" },
              ]);
            },
          );
        },
      );

      it("refuses a link that names no stored record and keeps the row as it was", async () => {
        const image = await makeImage("Kept");
        const missingId = 4242;

        await expectApiError(
          putImage(image.id, {
            items: [{ item_id: missingId, item_type: "listing" }],
            name: "Renamed",
          }),
          400,
          `items must name existing records: listing:${missingId}`,
        );
        await expectImageName(image.id, "Kept");
        expect(await getImageUsesForImage(image.id)).toEqual([]);
      });

      it("refuses a malformed link", async () => {
        const image = await makeImage("Malformed");

        await expectApiError(
          putImage(image.id, {
            items: [{ item_id: 4, item_type: "attendee" }],
          }),
          400,
          "Each link needs an item_type of listing, group, news, page, stock_item, stock_location, and a whole item_id",
        );
      });

      it("refuses an empty name", async () => {
        const image = await makeImage("Named");
        await expectApiError(
          putImage(image.id, { name: " " }),
          400,
          "Image name is required",
        );
      });

      it("refuses a body field of the wrong type", async () => {
        const image = await makeImage("Wrong type");
        const cases = [
          { body: { name: 7 }, error: "name must be a string" },
          { body: { alt_text: 7 }, error: "alt_text must be a string" },
          { body: { items: "listing:1" }, error: "items must be an array" },
        ];
        for (const { body, error } of cases) {
          await expectApiError(putImage(image.id, body), 400, error);
        }
      });
      it("answers 404 when the image vanished before the update committed", async () => {
        const image = await makeImage("Vanished");
        using _update = stub(imageRecord, "update", () =>
          Promise.resolve({ kind: "not-found" as const }),
        );

        await expectApiError(
          putImage(image.id, { name: "Renamed" }),
          404,
          "Image not found",
        );
      });
    });

    describe("DELETE /api/admin/images/:imageId", () => {
      it("deletes the stored files, the links, and the record", async () => {
        const { image } = await imageOnListing("Discard");

        await withStorageMock(async (fetchCalls) => {
          await assertApiDeleteOk(imageApiPath(image.id), "Discard");
          expectStorageFilesDeleted(fetchCalls, [
            "discard.webp",
            "discard-thumb.webp",
          ]);
        });
        expect(await records.images.find(image.id)).toBeNull();
        expect(await getImageUsesForImage(image.id)).toEqual([]);
        assertArrayIncludes(await loggedMessages(), [
          "Image 'Discard' deleted",
        ]);
      });

      it("refuses a confirmation that is not the image name", async () => {
        const image = await makeImage("Keep me");
        await expectImageDeleteError(
          image,
          400,
          "Image name does not match. Please provide the exact image name in confirm_identifier.",
          "wrong",
        );
        await expectImageName(image.id, "Keep me");
      });

      it("refuses deleting an image when storage is off", async () => {
        const image = await makeImage("No storage");
        await withStorageDisabled(() =>
          expectImageDeleteError(image, 400, "File storage is not configured."),
        );
        await expectImageName(image.id, "No storage");
      });

      it("removes an image from use while deletion waits for storage", async () => {
        const { image, listingId } = await imageOnListing("Storage failure");
        await withCdnRejecting(new Error("delete down"), async () => {
          await expectImageDeleteError(
            image,
            500,
            "Could not delete the image files from storage. The image was kept so you can try again.",
          );
        });
        await expectImageName(image.id, "Storage failure");
        expect(await getImagesForItem("listing", listingId)).toEqual([]);
        await expectApiError(
          putImage(image.id, { name: "Cannot rename" }),
          409,
          "This image is waiting to be deleted.",
        );
        await withStorageMock(() =>
          assertApiDeleteOk(imageApiPath(image.id), image.name),
        );
        expect(await records.images.find(image.id)).toBeNull();
      });

      it("refuses deleting an image a page shows, for a manager", async () => {
        const image = await imageOnPage("Page image", "visit", "Visit");

        const response = await apiDeleteAs(
          imageApiPath(image.id),
          { confirm_identifier: image.name },
          await createTestManagerSession(),
        );
        expect(response.status).toBe(403);
        await expectImageName(image.id, "Page image");
      });

      it("answers 404 when the row vanished before the delete committed", async () => {
        const { image } = await imageOnListing("Vanishes");
        using _remove = stub(imageRecord, "remove", () =>
          Promise.resolve({ kind: "not-found" as const }),
        );

        await withStorageMock(async () => {
          await expectImageDeleteError(image, 404, "Image not found");
        });
        await expectImageName(image.id, "Vanishes");
      });
    });
  },
);
