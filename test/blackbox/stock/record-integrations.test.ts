/**
 * Black-box integration tests for shared notes and images on stock items and
 * stock locations, plus review/role/feature boundaries and cleanup on delete.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { createSessionApi } from "#test/blackbox/api.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { uploadImage } from "#test/blackbox/seed.ts";
import { formToken } from "#test/blackbox/settings.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock/items.ts";
import { moveLocation } from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { enableFeature } from "#test-utils/settings.ts";

const managerApp = async () =>
  createApp(inProcess, await createTestManagerSession());

const editorApp = async () =>
  createApp(inProcess, (await createTestEditorSession()).cookie);

const noteCountFor = async (
  entityType: "stock_item" | "stock_location",
  entityId: number,
): Promise<number> => {
  const result = await rawDbClient().execute({
    args: [entityType, entityId],
    sql: "SELECT count(*) AS total FROM system_notes WHERE entity_type = ? AND entity_id = ?",
  });
  return Number(result.rows[0]?.total ?? 0);
};

describeWithEnv(
  "blackbox > stock record integrations",
  { db: true, storage: "local" },
  () => {
    it("lets only warehouse staff follow a location count to its stock and labels", async () => {
      const room = await stockRoom();
      const item = await addItem(room.api, itemBody(room));
      const location = `/admin/stock/locations/${room.bin.id}`;
      const query = `?location_id=${room.bin.id}&quantity=on_hand`;
      const stock = `/admin/stock/items${query}`;
      const labels = `/admin/stock/labels${query}`;
      for (const staff of [room.app, await managerApp()]) {
        expect((await staff.get(location)).html).toContain(
          `href="${stock.replaceAll("&", "&amp;")}">1</a>`,
        );
        expect((await staff.get(stock)).html).toContain(`<td>${item.sku}</td>`);
        expect((await staff.get(labels)).html).toContain(item.sku);
      }
      for (const other of [
        await editorApp(),
        createApp(inProcess, (await createTestAgentSession()).cookie),
        createApp(inProcess, (await createTestScannerSession()).cookie),
      ]) {
        for (const path of [
          location,
          stock,
          labels,
          `/admin/stock/items/${item.id}`,
        ]) {
          expect((await other.get(path)).status).toBe(403);
        }
      }
    });

    describe("notes on stock items and locations", () => {
      it("lets staff add notes, hides delete from managers, lets owner delete, and prunes notes on record delete", async () => {
        const room = await stockRoom();
        const tent = await addItem(room.api, itemBody(room));
        const manager = await managerApp();

        for (const basePath of [
          `/admin/stock/items/${tent.id}`,
          `/admin/stock/locations/${room.bin.id}`,
        ]) {
          // Manager sees Add a note link and adds a note.
          const page = await manager.get(basePath);
          expect(page.html).toContain(`${basePath}/note`);
          const posted = await manager.submit(`${basePath}/note`, {
            note: `Staff note on ${basePath}`,
          });
          expect(posted.status).toBe(302);

          const withNote = await room.app.get(basePath);
          expect(withNote.html).toContain(`Staff note on ${basePath}`);

          // Manager sees the note but NOT the owner-only delete link, and direct GET answers 403.
          const deletePath = withNote.html.match(
            new RegExp(`href="(${basePath}/note/\\d+/delete)[^"]*"`),
          )?.[1];
          expect(deletePath).toMatch(/\/note\/\d+\/delete$/);
          const managerWithNote = await manager.get(basePath);
          expect(managerWithNote.html).toContain(`Staff note on ${basePath}`);
          expect(managerWithNote.html).not.toContain(deletePath!);
          expect((await manager.get(deletePath!)).status).toBe(403);

          // Owner deletes the note.
          const deleted = await room.app.submit(deletePath!, {});
          expect(deleted.status).toBe(302);
          expect((await room.app.get(basePath)).html).not.toContain(
            `Staff note on ${basePath}`,
          );

          // Add another note so record deletion must prune it cleanly.
          const extraNote = await room.app.submit(`${basePath}/note`, {
            note: "Pruned on delete",
          });
          expect(extraNote.status).toBe(302);
          expect((await room.app.get(basePath)).html).toContain(
            "Pruned on delete",
          );
        }

        expect(await noteCountFor("stock_item", tent.id)).toBe(1);
        expect(await noteCountFor("stock_location", room.bin.id)).toBe(1);

        // Retire and delete item, then retire and delete bin cleanly.
        const retiredItem = await room.api.post(
          `/api/admin/stock-items/${tent.id}/transition`,
          { event: "retire", revision: tent.revision },
        );
        expect(retiredItem.status).toBe(200);
        expect(
          await room.api.statusOf(
            "DELETE",
            `/api/admin/stock-items/${tent.id}`,
            {
              confirm_identifier: tent.name,
            },
          ),
        ).toBe(200);
        expect(await noteCountFor("stock_item", tent.id)).toBe(0);

        const retiredBin = await moveLocation(
          room.api,
          room.bin.id,
          "retire",
          room.bin.revision,
        );
        expect(retiredBin.status).toBe(200);
        expect(
          await room.api.statusOf(
            "DELETE",
            `/api/admin/stock-locations/${room.bin.id}`,
            { confirm_identifier: room.bin.name },
          ),
        ).toBe(200);
        expect(await noteCountFor("stock_location", room.bin.id)).toBe(0);
      });
    });

    describe("images on stock items and locations", () => {
      it("supports stock Images tabs, staff/feature gating, review exclusion, hidden-link preservation, and delete cleanup", async () => {
        const room = await stockRoom();
        const tent = await addItem(room.api, itemBody(room));
        const editor = await editorApp();

        // Create a library image via API.
        const { id: imageId } = await uploadImage(room.api, "Speaker photo", {
          alt_text: "Speaker photo",
        });

        // Owner sees stock_item and stock_location in /api/admin/item-links and image edit page.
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
        const ownerImageEdit = await room.app.get(
          `/admin/images/${imageId}/edit`,
        );
        expect(ownerImageEdit.html).toContain("TENT-01");
        expect(ownerImageEdit.html).toContain(t("nav.warehouse.stock"));
        expect(ownerImageEdit.html).toContain(t("nav.warehouse.locations"));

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

        // Content-only editor cannot see warehouse targets or edit/delete a warehouse-linked image.
        const editorImageEdit = await editor.get(
          `/admin/images/${imageId}/edit`,
        );
        expect(editorImageEdit.html).not.toContain("TENT-01");
        const editorSave = await editor.submit(
          `/admin/images/${imageId}/edit`,
          { name: "Editor hijack" },
        );
        expect(editorSave.status).toBe(302);
        expect((await editor.get(editorSave.location!)).html).toContain(
          t("images.warehouse_gated"),
        );
        expect(
          (
            (await room.api.get(`/api/admin/images/${imageId}`)).body as {
              image: { name: string };
            }
          ).image.name,
        ).toBe("Speaker photo");
        const editorDelete = await editor.submit(
          `/admin/images/${imageId}/delete`,
          { confirmIdentifier: "Speaker photo" },
        );
        expect(editorDelete.status).toBe(302);
        expect((await editor.get(editorDelete.location!)).html).toContain(
          t("images.warehouse_gated"),
        );

        // Editor cannot attach a warehouse target via API (nor HTML form), while allowed PUTs work.
        const { id: freeImageId } = await uploadImage(room.api, "Free photo", {
          alt_text: "Free photo",
        });
        const editorApi = createSessionApi(
          editor.target,
          editor.cookieHeader(),
          await formToken(editor, `/admin/images/${freeImageId}/edit`),
        );
        const editorApiAttach = await editorApi.put(
          `/api/admin/images/${freeImageId}`,
          { items: [{ item_id: tent.id, item_type: "stock_item" }] },
        );
        expect(editorApiAttach).toEqual({
          body: { error: t("images.warehouse_target_gated") },
          status: 403,
        });
        expect(
          (
            (await room.api.get(`/api/admin/images/${freeImageId}`)).body as {
              image: { items: unknown[] };
            }
          ).image.items,
        ).toEqual([]);
        // Same PUT without warehouse target succeeds for editor; owner can attach stock_item.
        expect(
          (
            await editorApi.put(`/api/admin/images/${freeImageId}`, {
              name: "Free photo renamed",
            })
          ).status,
        ).toBe(200);
        expect(
          (
            await room.api.put(`/api/admin/images/${freeImageId}`, {
              items: [{ item_id: tent.id, item_type: "stock_item" }],
            })
          ).status,
        ).toBe(200);
        expect(
          (
            await room.api.put(`/api/admin/images/${freeImageId}`, {
              items: [],
            })
          ).status,
        ).toBe(200);

        // With warehouse disabled while stock rows exist, link options hide warehouse targets,
        // API refuses attaching them, and HTML metadata edits preserve hidden warehouse links.
        await runWrite(
          sql`UPDATE settings SET value = '{}' WHERE key = 'enabled_features'`,
        );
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
        expect(editOff.html).not.toContain("TENT-01");
        const apiAttachOff = await room.api.put(
          `/api/admin/images/${freeImageId}`,
          { items: [{ item_id: tent.id, item_type: "stock_item" }] },
        );
        expect(apiAttachOff.status).toBe(403);
        const editWhileOff = await room.app.submit(
          `/admin/images/${imageId}/edit`,
          { altText: "Speaker photo", name: "Speaker photo updated" },
        );
        expect(editWhileOff.status).toBe(302);
        const preserved = (await room.api.get(`/api/admin/images/${imageId}`))
          .body as { image: { items: unknown[]; name: string } };
        expect(preserved.image.name).toBe("Speaker photo updated");
        expect(preserved.image.items).toEqual([
          { item_id: tent.id, item_type: "stock_item" },
          { item_id: room.bin.id, item_type: "stock_location" },
        ]);
        await enableFeature("warehouse");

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
        expect(
          await room.api.statusOf(
            "DELETE",
            `/api/admin/stock-items/${tent.id}`,
            {
              confirm_identifier: tent.name,
            },
          ),
        ).toBe(200);
        const afterDelete = await room.api.get(`/api/admin/images/${imageId}`);
        expect(
          (afterDelete.body as { image: { items: unknown[] } }).image.items,
        ).toEqual([{ item_id: room.bin.id, item_type: "stock_location" }]);

        // Retiring and deleting bin prunes its image_uses row too, allowing warehouse to turn off.
        await moveLocation(room.api, room.bin.id, "retire", room.bin.revision);
        expect(
          await room.api.statusOf(
            "DELETE",
            `/api/admin/stock-locations/${room.bin.id}`,
            { confirm_identifier: room.bin.name },
          ),
        ).toBe(200);
        const afterBinDelete = await room.api.get(
          `/api/admin/images/${imageId}`,
        );
        expect(
          (afterBinDelete.body as { image: { items: unknown[] } }).image.items,
        ).toEqual([]);
        const disabled = await room.app.submit("/admin/features/warehouse", {
          enabled: "false",
        });
        expect(disabled.status).toBe(302);
        const featuresPage = await room.app.get(disabled.location!);
        expect(featuresPage.html).not.toContain('href="/admin/stock"');
        expect(featuresPage.html).toContain(
          t("features.disabled_success", {
            feature: t("features.warehouse.name"),
          }),
        );
      });
    });
  },
);
