/**
 * Black-box integration tests for shared attributes on stock items and stock
 * locations: scoped tabs, JSON API attribute_option_ids, usage tables,
 * warehouse-off hiding, and delete cleanup.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock/items.ts";
import { addLocation, moveLocation } from "#test/blackbox/stock/locations.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { createTestManagerSession, loginAsAdmin } from "#test-utils/session.ts";

describeWithEnv("blackbox > stock attributes", { db: true }, () => {
  describe("attributes on stock items and locations", () => {
    it("serves scoped Attributes tabs, JSON API attribute_option_ids, usage tables, and delete cleanup", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));

      // Feature off: Attributes tab is hidden, GET/POST return 404, and stock JSON API refuses attribute_option_ids.
      expect(
        (await room.app.get(`/admin/stock/items/${tent.id}`)).html,
      ).not.toContain(`/admin/stock/items/${tent.id}/attributes`);
      expect(
        (await room.app.get(`/admin/stock/items/${tent.id}/attributes`)).status,
      ).toBe(404);
      const { cookie, csrfToken } = await loginAsAdmin();
      expect(
        (
          await awaitTestRequest(`/admin/stock/items/${tent.id}/attributes`, {
            cookie,
            data: { csrfToken, optionIds: "1" },
            method: "POST",
          })
        ).status,
      ).toBe(404);
      const createOff = await room.api.post(
        "/api/admin/stock-items",
        itemBody(room, { attribute_option_ids: [], sku: "ATTR-OFF" }),
      );
      expect(createOff.status).toBe(400);
      expect((createOff.body as { error: string }).error).toBe(
        "attribute_option_ids needs attributes turned on",
      );
      const updateOff = await room.api.put(
        `/api/admin/stock-items/${tent.id}`,
        { attribute_option_ids: [], revision: tent.revision },
      );
      expect(updateOff.status).toBe(400);
      expect((updateOff.body as { error: string }).error).toBe(
        "attribute_option_ids needs attributes turned on",
      );
      // Missing stock item with an invalid PUT body still answers 404.
      expect(
        await room.api.statusOf("PUT", "/api/admin/stock-items/999999", {
          revision: 0,
        }),
      ).toBe(404);

      await room.app.submit("/admin/features/attributes", { enabled: "true" });

      // Manager on empty attributes tab sees empty message without Create/Manage links.
      const manager = createApp(inProcess, await createTestManagerSession());
      const mgrEmptyTab = await manager.get(
        `/admin/stock/items/${tent.id}/attributes`,
      );
      expect(mgrEmptyTab.html).toContain("No attributes created yet.");
      expect(mgrEmptyTab.html).not.toContain("Create attributes");
      expect(mgrEmptyTab.html).not.toContain('href="/admin/attributes"');

      // Create one attribute per scope: listing, stock, location, all.
      const makeAttr = async (name: string, scope: string, opt: string) => {
        const created = await room.api.post("/api/admin/attributes", {
          name,
          scope,
        });
        expect(created.status).toBe(201);
        const id = (created.body as { attribute: { id: number } }).attribute.id;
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

      // Empty usage states on stock- and location-scoped attribute and option pages.
      expectIncludesAll(
        (await room.app.get(`/admin/attributes/${stockAttr.id}`)).html,
        [
          '<th class="col-quantity">Stock items</th>',
          "No stock items have this attribute set yet.",
        ],
      );
      expectIncludesAll(
        (
          await room.app.get(
            `/admin/attributes/${stockAttr.id}/options/${stockAttr.optionId}/edit`,
          )
        ).html,
        [
          "Stock items using this option",
          "Set on 0 stock items.",
          "No stock items have this option set yet.",
        ],
      );
      expectIncludesAll(
        (await room.app.get(`/admin/attributes/${locAttr.id}`)).html,
        [
          '<th class="col-quantity">Locations</th>',
          "No locations have this attribute set yet.",
        ],
      );
      expectIncludesAll(
        (
          await room.app.get(
            `/admin/attributes/${locAttr.id}/options/${locAttr.optionId}/edit`,
          )
        ).html,
        [
          "Locations using this option",
          "Set on 0 locations.",
          "No locations have this option set yet.",
        ],
      );

      // Item Attributes tab offers stock + all only; owner sees Manage attributes.
      const itemAttrPage = await room.app.get(
        `/admin/stock/items/${tent.id}/attributes`,
      );
      expectIncludesAll(itemAttrPage.html, [
        "Power",
        "Mains",
        "Priority",
        "High",
        '<input name="revision" type="hidden" value="',
        t("attributes.listing.manage"),
      ]);
      expect(itemAttrPage.html).not.toContain("Difficulty");
      expect(itemAttrPage.html).not.toContain("Climate");

      // Manager can save stock attributes and does NOT see the owner-only Manage link.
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
      const invalidItemAttrs = await manager.submit(
        `/admin/stock/items/${tent.id}/attributes`,
        { optionIds: "not-an-id" },
      );
      expect(invalidItemAttrs.status).toBe(302);
      expect(invalidItemAttrs.location).toContain(
        `/admin/stock/items/${tent.id}/attributes`,
      );
      expect((await manager.get(invalidItemAttrs.location!)).html).toContain(
        t("attributes.record.invalid_choice"),
      );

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
      const listRead = () => room.app.get("/admin/stock/items");
      const { calls, result: list } = await measureWarmRequest(
        listRead,
        listRead,
      );
      expect(list.status).toBe(200);
      expectIncludesAll(list.html, ["Tent", "Power"]);
      expect(calls).toBeLessThanOrEqual(3);

      // JSON API returns attribute_option_ids, preserves on omitted PUT, and refuses out-of-scope ids.
      const fetchedItem = await room.api.get(
        `/api/admin/stock-items/${tent.id}`,
      );
      expect(
        (fetchedItem.body as { item: { attribute_option_ids: number[] } }).item
          .attribute_option_ids,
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

      const outOfScopeLoc = await room.api.post("/api/admin/stock-locations", {
        attribute_option_ids: [stockAttr.optionId],
        code: "B3",
        kind: "bin",
        name: "Bad attr bin",
      });
      expect(outOfScopeLoc.status).toBe(400);

      // /admin/attributes/:id shows stock items and locations using the attribute + option edit page.
      const stockAttrDetail = await room.app.get(
        `/admin/attributes/${stockAttr.id}`,
      );
      expectIncludesAll(stockAttrDetail.html, [
        t("attributes.stock_items.heading"),
        "<th>Stock item</th>",
        `href="/admin/stock/items/${tent.id}"`,
        "TENT-01 — Tent renamed",
        "<td>Mains</td>",
      ]);
      const stockOptEdit = await room.app.get(
        `/admin/attributes/${stockAttr.id}/options/${stockAttr.optionId}/edit`,
      );
      expectIncludesAll(stockOptEdit.html, [
        t("attributes.edit_option.stock_items_heading"),
        "<th>Stock item</th>",
        "Set on 1 stock item.",
        "TENT-01 — Tent renamed",
      ]);
      expectIncludesAll(
        (await room.app.get(`/admin/attributes/${locAttr.id}`)).html,
        [
          "<th>Location</th>",
          `href="/admin/stock/locations/${createdLocWithAttr.id}"`,
        ],
      );
      expectIncludesAll(
        (
          await room.app.get(
            `/admin/attributes/${locAttr.id}/options/${locAttr.optionId}/edit`,
          )
        ).html,
        [
          "Locations using this option",
          "<th>Location</th>",
          "Set on 2 locations.",
          `href="/admin/stock/locations/${createdLocWithAttr.id}"`,
        ],
      );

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

      await room.api.del(`/api/admin/stock-items/${tent.id}`, {
        confirm_identifier: "Tent renamed",
      });
      const narrowedAfter = await room.api.put(
        `/api/admin/attributes/${stockAttr.id}`,
        { scope: "listing" },
      );
      expect(narrowedAfter.status).toBe(200);

      // Retiring and deleting locations lets Warehouse turn off; attribute pages then hide warehouse usage.
      for (const [loc, revision] of [
        [createdLocWithAttr, createdLocWithAttr.revision],
        [room.bin, room.bin.revision + 1],
      ] as const) {
        expect(
          (await moveLocation(room.api, loc.id, "retire", revision)).status,
        ).toBe(200);
        if (loc.id === createdLocWithAttr.id) {
          expect(
            (await room.app.get(`/admin/attributes/${locAttr.id}`)).html,
          ).toContain(`class="muted" href="/admin/stock/locations/${loc.id}"`);
        }
        const deleted = await room.api.del(
          `/api/admin/stock-locations/${loc.id}`,
          { confirm_identifier: loc.name },
        );
        expect(deleted.status).toBe(200);
      }
      await room.app.submit("/admin/features/warehouse", {
        enabled: "false",
      });
      const allAttrOff = await room.app.get(`/admin/attributes/${allAttr.id}`);
      expect(allAttrOff.html).toContain(t("attributes.listings.heading"));
      expect(allAttrOff.html).not.toContain(
        t("attributes.stock_items.heading"),
      );
      expect(allAttrOff.html).not.toContain(
        t("attributes.stock_locations.heading"),
      );
      const locAttrOff = await room.app.get(`/admin/attributes/${locAttr.id}`);
      expect(locAttrOff.html).toContain(
        '<th class="col-quantity">Records</th>',
      );
      expect(locAttrOff.html).not.toContain(
        t("attributes.stock_locations.heading"),
      );
    });
  });
});
