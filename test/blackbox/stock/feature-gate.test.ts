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
import { addPool, POOLS_LIST, POOLS_PATH } from "#test/blackbox/stock/pools.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

const COLLECTIONS = [stockItems.LIST, stockLocations.LIST, POOLS_LIST];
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

const roomWithStock = async (retired = false) => {
  const room = await stockItems.stockRoom();
  const { api, app } = room;
  const add = retired ? stockItems.addRetiredItem : stockItems.addItem;
  const item = await add(api, stockItems.itemBody(room));
  // Only retired records offer Delete. The item's own bin is not empty.
  const location = retired
    ? await stockLocations.addLocation(api, ["bin", "B2"])
    : room.bin;
  const bin = retired
    ? stockLocations.savedRow(
        await stockLocations.moveLocation(
          api,
          location.id,
          "retire",
          location.revision,
        ),
      )
    : location;
  const records = [
    {
      apiPath: `${stockItems.PATH}/${item.id}`,
      page: `${stockItems.LIST}/${item.id}`,
      row: item,
    },
    {
      apiPath: `${stockLocations.PATH}/${bin.id}`,
      page: `${stockLocations.LIST}/${bin.id}`,
      row: bin,
    },
  ];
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

    it("keeps a pool but closes its pages and writes while Warehouse is off", async () => {
      const { api, app } = await stockLocations.openWarehouse();
      const pool = await addPool(api, "Audio");
      const page = `${POOLS_LIST}/${pool.id}`;
      const path = `${POOLS_PATH}/${pool.id}`;
      const pages = [page, `${page}/edit`, `${page}/actions`, `${page}/delete`];
      await expectPages(app, pages, 200);
      const csrfToken = await formToken(app, `${page}/edit`);
      await toggleFeature(app, csrfToken, "warehouse", false);
      await expectPages(app, pages, 404);
      const edit = await app.postRaw(page, { csrfToken, name: "Speakers" });
      expect(edit.status).toBe(404);
      expect((await api.put(path, { name: "Speakers" })).status).toBe(403);
      await toggleFeature(app, csrfToken, "warehouse", true);
      expect(await api.get(path)).toEqual({ body: { pool }, status: 200 });
    });

    it("refuses stale tabs and uploads while Warehouse is off and keeps the records", async () => {
      const { api, app, csrfToken, records } = await roomWithStock(true);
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

      const readRecords = () =>
        Promise.all(records.map(({ apiPath }) => api.get(apiPath)));
      const before = await readRecords();
      expect(before.map(({ status }) => status)).toEqual([200, 200]);
      for (const record of records) {
        await expectPages(app, pathsFor(record), 200);
      }
      await toggleFeature(app, csrfToken, "warehouse", false);
      const stale = records.flatMap(pathsFor);
      await expectPages(app, [...COLLECTIONS, ...stale], 404);
      const [item] = records;
      for (const tail of ["holds", "holds/release"]) {
        const path = `${item!.page}/${tail}`;
        expect((await app.postRaw(path, { csrfToken })).status, path).toBe(404);
      }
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
      await toggleFeature(app, csrfToken, "warehouse", true);
      expect(await readRecords()).toEqual(before);
    });
  },
);
