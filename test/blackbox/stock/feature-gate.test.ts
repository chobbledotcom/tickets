/** Warehouse access through the pages and forms that an operator can open. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addAttribute } from "#test/blackbox/attributes/support.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { uploadMultipart } from "#test/blackbox/images/upload.ts";
import {
  expectFeatureTab,
  formToken,
  loggedIn,
  openBareApiShop,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import * as stockItems from "#test/blackbox/stock/items.ts";
import * as stockLocations from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

const COLLECTIONS = [stockItems.LIST, stockLocations.LIST];
const SCANNER = "/admin/stock/scanner";

const expectPages = async (
  app: App,
  paths: readonly string[],
  status: number,
): Promise<void> => {
  for (const path of paths) {
    expect((await app.get(path)).status, path).toBe(status);
  }
};

const roomWithStock = async () => {
  const room = await stockItems.stockRoom();
  const item = await stockItems.addItem(room.api, stockItems.itemBody(room));
  const records = [
    {
      apiPath: `${stockItems.PATH}/${item.id}`,
      page: `${stockItems.LIST}/${item.id}`,
      row: item,
    },
    {
      apiPath: `${stockLocations.PATH}/${room.bin.id}`,
      page: `${stockLocations.LIST}/${room.bin.id}`,
      row: room.bin,
    },
  ];
  const { api, app } = room;
  return { api, app, csrfToken: await formToken(app), records };
};

describeWithEnv(
  "blackbox > warehouse HTML feature gate",
  { db: true, storage: "local" },
  () => {
    it("refuses warehouse pages and create forms before validation and saves nothing", async () => {
      const { api, app, csrfToken } = await openBareApiShop();
      const pages = [
        ...COLLECTIONS.flatMap((path) => [path, `${path}/new`]),
        "/admin/stock/labels",
        SCANNER,
        "/admin/settings/warehouse",
      ];
      const badFilter = `${stockItems.LIST}?location_id=abc`;
      await expectPages(app, [...pages, badFilter], 404);

      const location = await app.postRaw(stockLocations.LIST, {
        code: "BLK",
        csrfToken,
        kind: "bin",
        name: "Blocked Bin",
      });
      const item = await app.postRaw(stockItems.LIST, {
        csrfToken,
        locationId: "1",
        name: "Blocked Tent",
        quantity: "1",
        sku: "BLK-01",
        trackingMode: "unit",
      });
      expect([location.status, item.status]).toEqual([404, 404]);

      await toggleFeature(app, csrfToken, "warehouse", true);
      expect(await stockItems.listedItems(api)).toEqual([]);
      expect(await stockLocations.listed(api)).toEqual([]);
      await expectPages(app, pages, 200);
      expect((await app.get(badFilter)).status).toBe(400);
    });

    it("checks login, role and CSRF before the feature gate", async () => {
      const owner = await loggedIn();
      const editor = createApp(
        inProcess,
        (await createTestEditorSession()).cookie,
      );
      const manager = createApp(inProcess, await createTestManagerSession());
      const scanner = createApp(
        inProcess,
        (await createTestScannerSession()).cookie,
      );
      await expectPages(createApp(inProcess), COLLECTIONS, 302);
      await expectPages(editor, [...COLLECTIONS, SCANNER], 403);
      await expectPages(scanner, COLLECTIONS, 403);
      await expectPages(
        manager,
        COLLECTIONS.map((path) => `${path}/1/delete`),
        403,
      );
      expect((await scanner.get(SCANNER)).status).toBe(404);
      expect((await manager.get(stockItems.LIST)).status).toBe(404);

      const invalid = await owner.postRaw(stockItems.LIST, {
        csrfToken: "wrong-token",
      });
      expect(invalid.status).toBe(403);
      expect(invalid.html).toContain("Invalid CSRF token");
    });

    it("keeps both records intact until Attributes opens their tabs and forms", async () => {
      const { api, app, csrfToken, records } = await roomWithStock();
      for (const { apiPath, page, row } of records) {
        const tab = `${page}/attributes`;
        const before = await api.get(apiPath);
        expect(before.status).toBe(200);
        await expectFeatureTab(app, tab, false);
        const refused = await app.postRaw(tab, {
          csrfToken,
          optionIds: "1",
          revision: String(row.revision),
        });
        expect(refused.status, tab).toBe(404);
        expect(await api.get(apiPath)).toEqual(before);
      }

      await toggleFeature(app, csrfToken, "attributes", true);
      const { optionId } = await addAttribute(api, "Voltage", "240V", "all");
      for (const { page } of records) {
        const tab = `${page}/attributes`;
        const form = await expectFeatureTab(app, tab, true);
        const saved = await app.submitPage(form, tab, {
          optionIds: String(optionId),
        });
        expect(saved.status, tab).toBe(302);
      }
      const selection = expect.objectContaining({
        attribute_option_ids: [optionId],
      });
      expect(await stockItems.listedItems(api)).toEqual([selection]);
      expect(await stockLocations.listed(api)).toEqual([selection]);
    });

    it("refuses stale tabs and uploads after the owner empties and disables Warehouse", async () => {
      const { api, app, csrfToken, records } = await roomWithStock();
      await toggleFeature(app, csrfToken, "attributes", true);
      const { optionId } = await addAttribute(api, "Colour", "Blue", "all");
      const pathsFor = ({ page }: { page: string }) =>
        [
          "",
          "/edit",
          "/actions",
          "/delete",
          "/label",
          "/images",
          "/attributes",
          "/note",
        ].map((tail) => `${page}${tail}`);

      // Warehouse cannot turn off until the last item and location are gone.
      for (const record of records) {
        const { apiPath, row } = record;
        const retired = await api.post(`${apiPath}/transition`, {
          event: "retire",
          revision: row.revision,
        });
        expect(retired.status, apiPath).toBe(200);
        await expectPages(app, pathsFor(record), 200);
        const removed = await api.del(apiPath, {
          confirm_identifier: row.name,
        });
        expect(removed.status, apiPath).toBe(200);
      }
      await toggleFeature(app, csrfToken, "warehouse", false);
      const stale = records.flatMap(pathsFor);
      await expectPages(app, [...COLLECTIONS, ...stale], 404);
      expect((await app.get("/admin/attributes")).status).toBe(200);

      const images = await api.get("/api/admin/images");
      expect(images.status).toBe(200);
      for (const { page, row } of records) {
        const refused = await app.postRaw(`${page}/attributes`, {
          csrfToken,
          optionIds: String(optionId),
          revision: String(row.revision),
        });
        expect(refused.status, page).toBe(404);
        const upload = `${page}/images/upload`;
        const invalid = await uploadMultipart(app, upload, "wrong", row.name);
        expect(invalid.status, upload).toBe(403);
        const blocked = await uploadMultipart(app, upload, csrfToken, row.name);
        expect(blocked.status, upload).toBe(404);
      }
      expect(await api.get("/api/admin/images")).toEqual(images);
    });
  },
);
