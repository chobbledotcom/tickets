/**
 * Black-box integration tests for shared notes, attributes, and images on
 * stock items and stock locations, plus review/role/feature boundaries and
 * cleanup on delete.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { csrfTokenOrNull } from "#scripts/preview/site-client.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock-items.ts";
import { addLocation, moveLocation } from "#test/blackbox/stock-locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

/** Tiny valid 1x1 PNG encoded as base64 for image API uploads. */
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8m4AAAAASUVORK5CYII=";

const enableFeature = async (app: ReturnType<typeof createApp>, slug: string) =>
  await app.submit(`/admin/features/${slug}`, { enabled: "true" });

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

    describe("attributes on stock items and locations", () => {
      it("serves scoped Attributes tabs, JSON API attribute_option_ids, usage tables, and delete cleanup", async () => {
        const room = await stockRoom();
        const tent = await addItem(room.api, itemBody(room));

        // Feature off: Attributes tab is hidden and POST returns 404.
        expect(
          (await room.app.get(`/admin/stock/items/${tent.id}`)).html,
        ).not.toContain(`/admin/stock/items/${tent.id}/attributes`);
        expect(
          (await room.app.get(`/admin/stock/items/${tent.id}/attributes`))
            .status,
        ).toBe(404);

        await enableFeature(room.app, "attributes");

        // Create one attribute per scope: listing, stock, location, all.
        const makeAttr = async (name: string, scope: string, opt: string) => {
          const created = await room.api.post("/api/admin/attributes", {
            name,
            scope,
          });
          expect(created.status).toBe(201);
          const id = (created.body as { attribute: { id: number } }).attribute
            .id;
          const withOpt = await room.api.post(
            `/api/admin/attributes/${id}/options`,
            { text: opt },
          );
          expect(withOpt.status).toBe(201);
          const optionId = (
            withOpt.body as { attribute: { options: { id: number }[] } }
          ).attribute.options[0]!.id;
          return { id, optionId };
        };

        const listingAttr = await makeAttr("Difficulty", "listing", "Easy");
        const stockAttr = await makeAttr("Power", "stock", "Mains");
        const locAttr = await makeAttr("Climate", "location", "Dry");
        const allAttr = await makeAttr("Priority", "all", "High");

        // Item Attributes tab offers stock + all only; owner sees Manage attributes.
        const itemAttrPage = await room.app.get(
          `/admin/stock/items/${tent.id}/attributes`,
        );
        expectIncludesAll(itemAttrPage.html, [
          "Power",
          "Mains",
          "Priority",
          "High",
          t("attributes.listing.manage"),
        ]);
        expect(itemAttrPage.html).not.toContain("Difficulty");
        expect(itemAttrPage.html).not.toContain("Climate");

        // Manager can save stock attributes and does NOT see the owner-only Manage link.
        const manager = await managerApp();
        const mgrItemAttrPage = await manager.get(
          `/admin/stock/items/${tent.id}/attributes`,
        );
        expect(mgrItemAttrPage.html).toContain("Power");
        expect(mgrItemAttrPage.html).not.toContain(
          t("attributes.listing.manage"),
        );
        const savedItemAttrs = await manager.submit(
          `/admin/stock/items/${tent.id}/attributes`,
          { optionIds: [String(stockAttr.optionId), String(allAttr.optionId)] },
        );
        expect(savedItemAttrs.status).toBe(302);

        // Location Attributes tab offers location + all only.
        const locAttrPage = await room.app.get(
          `/admin/stock/locations/${room.bin.id}/attributes`,
        );
        expectIncludesAll(locAttrPage.html, ["Climate", "Dry", "Priority"]);
        expect(locAttrPage.html).not.toContain("Power");
        expect(locAttrPage.html).not.toContain("Difficulty");
        await room.app.submit(
          `/admin/stock/locations/${room.bin.id}/attributes`,
          {
            optionIds: [String(locAttr.optionId), String(allAttr.optionId)],
          },
        );

        // JSON API returns attribute_option_ids, preserves on omitted PUT, and refuses out-of-scope ids.
        const fetchedItem = await room.api.get(
          `/api/admin/stock-items/${tent.id}`,
        );
        expect(
          (fetchedItem.body as { item: { attribute_option_ids: number[] } })
            .item.attribute_option_ids,
        ).toEqual([stockAttr.optionId, allAttr.optionId]);

        const preserved = await room.api.put(
          `/api/admin/stock-items/${tent.id}`,
          { name: "Tent renamed", revision: tent.revision + 1 },
        );
        expect(preserved.status).toBe(200);
        expect(
          (preserved.body as { item: { attribute_option_ids: number[] } }).item
            .attribute_option_ids,
        ).toEqual([stockAttr.optionId, allAttr.optionId]);

        const outOfScopeItem = await room.api.put(
          `/api/admin/stock-items/${tent.id}`,
          {
            attribute_option_ids: [listingAttr.optionId],
            revision: tent.revision + 2,
          },
        );
        expect(outOfScopeItem.status).toBe(400);

        const createdLocWithAttr = await addLocation(room.api, ["bin", "B2"], {
          attribute_option_ids: [locAttr.optionId],
        });
        expect(createdLocWithAttr.attribute_option_ids).toEqual([
          locAttr.optionId,
        ]);

        const outOfScopeLoc = await room.api.post(
          "/api/admin/stock-locations",
          {
            attribute_option_ids: [stockAttr.optionId],
            code: "B3",
            kind: "bin",
            name: "Bad attr bin",
          },
        );
        expect(outOfScopeLoc.status).toBe(400);

        // /admin/attributes/:id shows stock items and locations using the attribute + option edit page.
        const stockAttrDetail = await room.app.get(
          `/admin/attributes/${stockAttr.id}`,
        );
        expectIncludesAll(stockAttrDetail.html, [
          t("attributes.stock_items.heading"),
          `href="/admin/stock/items/${tent.id}"`,
          "TENT-01 — Tent renamed",
          "<td>Mains</td>",
        ]);
        const stockOptEdit = await room.app.get(
          `/admin/attributes/${stockAttr.id}/options/${stockAttr.optionId}/edit`,
        );
        expectIncludesAll(stockOptEdit.html, [
          t("attributes.edit_option.stock_items_heading"),
          "Set on 1 stock item.",
          "TENT-01 — Tent renamed",
        ]);

        const allAttrDetail = await room.app.get(
          `/admin/attributes/${allAttr.id}`,
        );
        expectIncludesAll(allAttrDetail.html, [
          t("attributes.records_column"),
          t("attributes.listings.heading"),
          t("attributes.stock_items.heading"),
          t("attributes.stock_locations.heading"),
          `href="/admin/stock/items/${tent.id}"`,
          `href="/admin/stock/locations/${room.bin.id}"`,
          '<td class="col-quantity">2</td>',
        ]);

        // Retiring item keeps attribute_option_ids on transition response and mutes row on attribute page.
        const retired = await room.api.post(
          `/api/admin/stock-items/${tent.id}/transition`,
          { event: "retire", revision: tent.revision + 2 },
        );
        expect(retired.status).toBe(200);
        expect(
          (retired.body as { item: { attribute_option_ids: number[] } }).item
            .attribute_option_ids,
        ).toEqual([stockAttr.optionId, allAttr.optionId]);
        expect(
          (await room.app.get(`/admin/attributes/${stockAttr.id}`)).html,
        ).toContain(`class="muted" href="/admin/stock/items/${tent.id}"`);

        // Scope change is refused while stock item still uses the attribute, then succeeds after item delete.
        const narrowedBefore = await room.api.put(
          `/api/admin/attributes/${stockAttr.id}`,
          { scope: "listing" },
        );
        expect(narrowedBefore.status).toBe(400);

        // single-assignment-ignore: the API client sends a DELETE request
        await room.api.delete(`/api/admin/stock-items/${tent.id}`, {
          confirm_identifier: "Tent renamed",
        });
        const narrowedAfter = await room.api.put(
          `/api/admin/attributes/${stockAttr.id}`,
          { scope: "listing" },
        );
        expect(narrowedAfter.status).toBe(200);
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
  },
);
