/**
 * Black-box integration tests for shared notes and images on stock items and
 * stock locations, plus review/role/feature boundaries and cleanup on delete.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { csrfTokenOrNull } from "#scripts/preview/site-client.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock-items.ts";
import { moveLocation } from "#test/blackbox/stock-locations.ts";
import { postImageUpload } from "#test-utils/admin-images.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";
import { runWrite } from "#test-utils/raw-db.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
  loginAsAdmin,
} from "#test-utils/session.ts";

/** Tiny valid 1x1 PNG encoded as base64 for image API uploads. */
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8m4AAAAASUVORK5CYII=";

const managerApp = async () =>
  createApp(inProcess, await createTestManagerSession());

const editorApp = async () =>
  createApp(inProcess, (await createTestEditorSession()).cookie);

describeWithEnv(
  "blackbox > stock record integrations",
  { db: true, storage: "local" },
  () => {
    describe("notes on stock items and locations", () => {
      it("lets staff add notes, owner delete them, and prunes them on record delete", async () => {
        const room = await stockRoom();
        const tent = await addItem(room.api, itemBody(room));
        const manager = await managerApp();

        for (const basePath of [
          `/admin/stock/items/${tent.id}`,
          `/admin/stock/locations/${room.bin.id}`,
        ]) {
          // Manager sees Add note link and adds a note.
          const page = await manager.get(basePath);
          expect(page.html).toContain(`${basePath}/note`);
          const posted = await manager.submit(`${basePath}/note`, {
            note: `Staff note on ${basePath}`,
          });
          expect(posted.status).toBe(302);

          const withNote = await room.app.get(basePath);
          expect(withNote.html).toContain(`Staff note on ${basePath}`);

          // Staff sees the note in the banner, and owner deletes it.
          const managerWithNote = await manager.get(basePath);
          expect(managerWithNote.html).toContain(`Staff note on ${basePath}`);
          const deletePath = withNote.html.match(
            new RegExp(`href="(${basePath}/note/\\d+/delete)[^"]*"`),
          )?.[1];
          expect(deletePath).toMatch(/\/note\/\d+\/delete$/);
          expect((await manager.get(deletePath!)).status).toBe(403);
          const deleted = await room.app.submit(deletePath!, {});
          expect(deleted.status).toBe(302);
          expect((await room.app.get(basePath)).html).not.toContain(
            `Staff note on ${basePath}`,
          );

          // Add another note so record deletion must prune it cleanly.
          await room.app.submit(`${basePath}/note`, {
            note: "Pruned on delete",
          });
        }

        // Retire and delete item, then retire and delete bin cleanly.
        const retiredItem = await room.api.post(
          `/api/admin/stock-items/${tent.id}/transition`,
          { event: "retire", revision: tent.revision },
        );
        expect(retiredItem.status).toBe(200);
        // single-assignment-ignore: the API client sends a DELETE request
        const deletedItem = await room.api.delete(
          `/api/admin/stock-items/${tent.id}`,
          { confirm_identifier: tent.name },
        );
        expect(deletedItem.status).toBe(200);

        const retiredBin = await moveLocation(
          room.api,
          room.bin.id,
          "retire",
          room.bin.revision,
        );
        expect(retiredBin.status).toBe(200);
        // single-assignment-ignore: the API client sends a DELETE request
        const deletedBin = await room.api.delete(
          `/api/admin/stock-locations/${room.bin.id}`,
          { confirm_identifier: room.bin.name },
        );
        expect(deletedBin.status).toBe(200);
      });
    });

    describe("images on stock items and locations", () => {
      it("supports stock Images tabs, staff/feature gating, review exclusion, and delete cleanup", async () => {
        const room = await stockRoom();
        const tent = await addItem(room.api, itemBody(room));
        const editor = await editorApp();

        // Create a library image via API.
        const uploaded = await room.api.post("/api/admin/images", {
          alt_text: "Speaker photo",
          content_type: "image/png",
          file: TINY_PNG_BASE64,
          name: "Speaker photo",
        });
        expect(uploaded.status).toBe(201);
        const imageId = (uploaded.body as { image: { id: number } }).image.id;

        // Owner sees stock_item and stock_location in /api/admin/item-links.
        const links = await room.api.get("/api/admin/item-links");
        expect(links.status).toBe(200);
        const options = (
          links.body as { "item-links": { id: number; type: string }[] }
        )["item-links"];
        expect(options).toContainEqual(
          expect.objectContaining({ id: tent.id, type: "stock_item" }),
        );
        expect(options).toContainEqual(
          expect.objectContaining({ id: room.bin.id, type: "stock_location" }),
        );

        // Attach image on stock item and location via their Images tabs.
        for (const basePath of [
          `/admin/stock/items/${tent.id}`,
          `/admin/stock/locations/${room.bin.id}`,
        ]) {
          const imagesPage = await room.app.get(`${basePath}/images`);
          expect(imagesPage.html).toContain("Speaker photo");
          const saved = await room.app.submit(`${basePath}/images`, {
            imageIds: [String(imageId)],
          });
          expect(saved.status).toBe(302);
        }

        const afterAttach = await room.api.get(`/api/admin/images/${imageId}`);
        expect(
          (afterAttach.body as { image: { items: unknown[] } }).image.items,
        ).toEqual([
          { item_id: tent.id, item_type: "stock_item" },
          { item_id: room.bin.id, item_type: "stock_location" },
        ]);

        // Content-only editor cannot edit/delete a warehouse-linked image or see warehouse options.
        const editorImageEdit = await editor.get(
          `/admin/images/${imageId}/edit`,
        );
        expect(editorImageEdit.html).not.toContain("TENT-01");
        const editorSave = await editor.submit(
          `/admin/images/${imageId}/edit`,
          {
            name: "Editor hijack",
          },
        );
        expect(editorSave.status).toBe(302);
        expect((await editor.get(editorSave.location!)).html).toContain(
          t("images.warehouse_gated"),
        );
        const editorDelete = await editor.submit(
          `/admin/images/${imageId}/delete`,
          { confirmIdentifier: "Speaker photo" },
        );
        expect(editorDelete.status).toBe(302);
        expect((await editor.get(editorDelete.location!)).html).toContain(
          t("images.warehouse_gated"),
        );

        // Editor also cannot attach a warehouse target to an unlinked image via API.
        const freeUpload = await room.api.post("/api/admin/images", {
          alt_text: "Free photo",
          content_type: "image/png",
          file: TINY_PNG_BASE64,
          name: "Free photo",
        });
        const freeImageId = (freeUpload.body as { image: { id: number } }).image
          .id;
        const editorCsrf =
          csrfTokenOrNull(
            (await editor.get(`/admin/images/${freeImageId}/edit`)).html,
          ) ?? "";
        expect(editorCsrf).not.toBe("");
        const editorApiAttach = await editor.target(
          new Request(`http://localhost/api/admin/images/${freeImageId}`, {
            body: JSON.stringify({
              items: [{ item_id: tent.id, item_type: "stock_item" }],
            }),
            headers: {
              "content-type": "application/json",
              cookie: editor.cookieHeader(),
              origin: "http://localhost",
              "x-csrf-token": editorCsrf,
            },
            method: "PUT",
          }),
        );
        expect(editorApiAttach.status).toBe(403);
        expect(
          ((await editorApiAttach.json()) as { error: string }).error,
        ).toBe(t("images.warehouse_target_gated"));

        // Reviews do NOT offer or accept stock_item or stock_location targets.
        const newReviewPage = await room.app.get("/admin/site/reviews/new");
        expect(newReviewPage.html).not.toContain(`stock_item:${tent.id}`);
        expect(newReviewPage.html).not.toContain(
          `stock_location:${room.bin.id}`,
        );
        const badReviewApi = await room.api.post("/api/admin/reviews", {
          date: "2026-01-01",
          items: [{ item_id: tent.id, item_type: "stock_item" }],
          name: "Bob",
          rating: 5,
          text: "Nice shelf",
        });
        expect(badReviewApi.status).toBe(400);

        // Retiring and deleting item prunes its image_uses row while keeping bin's image_uses row.
        await room.api.post(`/api/admin/stock-items/${tent.id}/transition`, {
          event: "retire",
          revision: tent.revision,
        });
        // single-assignment-ignore: the API client sends a DELETE request
        await room.api.delete(`/api/admin/stock-items/${tent.id}`, {
          confirm_identifier: tent.name,
        });
        const afterDelete = await room.api.get(`/api/admin/images/${imageId}`);
        expect(
          (afterDelete.body as { image: { items: unknown[] } }).image.items,
        ).toEqual([{ item_id: room.bin.id, item_type: "stock_location" }]);

        // Retiring and deleting bin prunes its image_uses row too, allowing warehouse to turn off.
        await moveLocation(room.api, room.bin.id, "retire", room.bin.revision);
        // single-assignment-ignore: the API client sends a DELETE request
        await room.api.delete(`/api/admin/stock-locations/${room.bin.id}`, {
          confirm_identifier: room.bin.name,
        });
        const afterBinDelete = await room.api.get(
          `/api/admin/images/${imageId}`,
        );
        expect(
          (afterBinDelete.body as { image: { items: unknown[] } }).image.items,
        ).toEqual([]);

        // When warehouse feature is off, warehouse targets disappear from link options and the image edit page.
        await room.app.submit("/admin/features/warehouse", {
          enabled: "false",
        });
        const linksOff = await room.api.get("/api/admin/item-links");
        expect(linksOff.status).toBe(200);
        const optionsOff = (
          linksOff.body as { "item-links": { type: string }[] }
        )["item-links"];
        expect(
          optionsOff.some(
            (opt) => opt.type === "stock_item" || opt.type === "stock_location",
          ),
        ).toBe(false);
        const editOff = await room.app.get(`/admin/images/${imageId}/edit`);
        expect(editOff.html).not.toContain(t("nav.warehouse.stock"));
        expect(editOff.html).not.toContain(t("nav.warehouse.locations"));
      });
    });

    describe("form validation and concurrent deletion", () => {
      it("redirects invalid or unavailable image choices and answers 404 when the record or note vanishes before the write", async () => {
        const { api, app, bin } = await stockRoom();
        const { cookie, csrfToken } = await loginAsAdmin();

        // Invalid and unavailable imageIds on the HTML form redirect with a flash.
        const item = await addItem(api, itemBody({ bin }));
        const imagesPage = await app.get(
          `/admin/stock/items/${item.id}/images`,
        );
        expect(
          (
            await app.submitPage(
              imagesPage,
              `/admin/stock/items/${item.id}/images`,
              { imageIds: "not-an-id" },
            )
          ).status,
        ).toBe(302);
        expect(
          (
            await app.submitPage(
              imagesPage,
              `/admin/stock/items/${item.id}/images`,
              { imageIds: "999999" },
            )
          ).status,
        ).toBe(302);

        // Deleting a note that already left answers 404.
        expect(
          (
            await app.submit(`/admin/stock/items/${item.id}/note`, {
              note: "Vanishing note",
            })
          ).status,
        ).toBe(302);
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

        // Concurrent delete of the stock item before image save answers 404.
        {
          using _delItem = writeBeforeTransaction(
            sql`DELETE FROM stock_items WHERE id = ${item.id}`,
          );
          expect(
            (
              await app.submitPage(
                imagesPage,
                `/admin/stock/items/${item.id}/images`,
                { imageIds: null },
              )
            ).status,
          ).toBe(404);
        }

        // Adding a note to a stock item that already left answers 404.
        const itemForNote = await addItem(
          api,
          itemBody({ bin }, { sku: "VANISH-NOTE" }),
        );
        const addNotePage = await app.get(
          `/admin/stock/items/${itemForNote.id}/note`,
        );
        await runWrite(
          sql`DELETE FROM stock_items WHERE id = ${itemForNote.id}`,
        );
        expect(
          (
            await app.submitPage(
              addNotePage,
              `/admin/stock/items/${itemForNote.id}/note`,
              { note: "Late note" },
            )
          ).status,
        ).toBe(404);

        // Concurrent delete of the stock item before multipart image upload answers 404.
        const itemForUpload = await addItem(
          api,
          itemBody({ bin }, { sku: "VANISH-UPLOAD" }),
        );
        {
          using _delItem = writeBeforeTransaction(
            sql`DELETE FROM stock_items WHERE id = ${itemForUpload.id}`,
          );
          expect(
            (
              await postImageUpload(
                `/admin/stock/items/${itemForUpload.id}/images/upload`,
                cookie,
                csrfToken,
                "Orphan",
              )
            ).status,
          ).toBe(404);
        }
      });
    });
  },
);
