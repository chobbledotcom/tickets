/**
 * Black-box tests for HTML attachment form validation and concurrent deletion
 * races on stock records, checking errors and the absence of orphan rows
 * or leftover storage files.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { createdId } from "#test/blackbox/seed.ts";
import { refusedPage } from "#test/blackbox/settings.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock/items.ts";
import {
  expectUploadCleanedOnConcurrentDelete,
  imageUploadBody,
  postImageUpload,
} from "#test-utils/admin-images.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";
import { withStorageMock } from "#test-utils/mocks.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";
import { loginAsAdmin } from "#test-utils/session.ts";

describeWithEnv(
  "blackbox > stock attachment form validation and concurrent deletion",
  { db: true, storage: "cdn" },
  () => {
    it("preserves images on invalid/unavailable choices and leaves no orphans or storage files when records vanish", async () => {
      const { api, app, bin } = await stockRoom();
      const { cookie, csrfToken } = await loginAsAdmin();

      // Upload a real image and attach it to a stock item so invalid submits must preserve it.
      const item = await addItem(api, itemBody({ bin }));
      const upload = await imageUploadBody("Attached photo");
      const uploadImage = async (): Promise<number> => {
        const ids: number[] = [];
        await withStorageMock(async () => {
          // single-assignment-ignore: collect created image id inside void mock callback
          ids.push(await createdId(api, "/api/admin/images", "image", upload));
        });
        return ids[0]!;
      };
      const imageId = await uploadImage();
      const imagesPage = await app.get(`/admin/stock/items/${item.id}/images`);
      const attached = await app.submitPage(
        imagesPage,
        `/admin/stock/items/${item.id}/images`,
        { imageIds: [String(imageId)] },
      );
      expect(attached.status).toBe(303);

      // Invalid and unavailable choices preserve existing links.
      for (const [badIds, status] of [
        ["not-an-id", 422],
        ["999999", 409],
      ] as const) {
        const refused = await app.submitPage(
          imagesPage,
          `/admin/stock/items/${item.id}/images`,
          { imageIds: badIds },
        );
        expect(refusedPage(refused, status).html).toContain(
          t("images.item.unavailable"),
        );
        expect(refused.html).not.toContain(t("images.item.saved"));
        expect(
          (
            (await api.get(`/api/admin/images/${imageId}`)).body as {
              image: { items: unknown[] };
            }
          ).image.items,
        ).toEqual([{ item_id: item.id, item_type: "stock_item" }]);
      }

      // Deleting a note that already left answers 404.
      expect(
        (
          await app.submit(`/admin/stock/items/${item.id}/note`, {
            note: "Vanishing note",
          })
        ).status,
      ).toBe(303);
      const withNote = await app.get(`/admin/stock/items/${item.id}`);
      const noteDeletePath = withNote.html.match(
        new RegExp(
          `href="(/admin/stock/items/${item.id}/note/(\\d+)/delete)[^"]*"`,
        ),
      );
      expect(noteDeletePath?.[1]).toMatch(/\/note\/\d+\/delete$/);
      const noteId = Number(noteDeletePath![2]);
      const noteDeletePage = await app.get(noteDeletePath![1]!);
      await runWrite(sql`DELETE FROM system_notes WHERE id = ${noteId}`);
      expect(
        (await app.submitPage(noteDeletePage, noteDeletePath![1]!)).status,
      ).toBe(404);

      // Concurrent delete of the stock item before image save answers 404 and leaves no link on a second image.
      const secondId = await uploadImage();
      {
        using _delItem = writeBeforeTransaction(
          sql`DELETE FROM stock_items WHERE id = ${item.id}`,
        );
        expect(
          (
            await app.submitPage(
              imagesPage,
              `/admin/stock/items/${item.id}/images`,
              { imageIds: [String(secondId)] },
            )
          ).status,
        ).toBe(404);
      }
      expect(
        (
          (await api.get(`/api/admin/images/${secondId}`)).body as {
            image: { items: unknown[] };
          }
        ).image.items,
      ).toEqual([]);

      // Adding a note to a stock item that already left answers 404 and writes no note row.
      const itemForNote = await addItem(
        api,
        itemBody({ bin }, { sku: "VANISH-NOTE" }),
      );
      const addNotePage = await app.get(
        `/admin/stock/items/${itemForNote.id}/note`,
      );
      await runWrite(sql`DELETE FROM stock_items WHERE id = ${itemForNote.id}`);
      expect(
        (
          await app.submitPage(
            addNotePage,
            `/admin/stock/items/${itemForNote.id}/note`,
            { note: "Late note" },
          )
        ).status,
      ).toBe(404);
      const orphanNotes = await rawDbClient().execute({
        args: ["stock_item", itemForNote.id],
        sql: "SELECT count(*) AS total FROM system_notes WHERE entity_type = ? AND entity_id = ?",
      });
      expect(Number(orphanNotes.rows[0]?.total ?? 0)).toBe(0);

      // Concurrent delete before multipart image upload answers 404, creates no image row, and deletes both uploaded files.
      const itemForUpload = await addItem(
        api,
        itemBody({ bin }, { sku: "VANISH-UPLOAD" }),
      );
      await expectUploadCleanedOnConcurrentDelete(
        sql`DELETE FROM stock_items WHERE id = ${itemForUpload.id}`,
        async () =>
          (
            await postImageUpload(
              `/admin/stock/items/${itemForUpload.id}/images/upload`,
              cookie,
              csrfToken,
              "Orphan",
            )
          ).status,
      );
      const allImages = (await api.get("/api/admin/images")).body as {
        images: { name: string }[];
      };
      expect(allImages.images.some((img) => img.name === "Orphan")).toBe(false);
    });
  },
);
