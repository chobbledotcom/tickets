import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { formToken, toggleFeature } from "#test/blackbox/settings.ts";
import * as stockItems from "#test/blackbox/stock/items.ts";
import * as stockLocations from "#test/blackbox/stock/locations.ts";
import { POOLS_LIST, tentInPool } from "#test/blackbox/stock/pools.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestEditorSession, testCsrfToken } from "#test-utils/session.ts";

describeWithEnv(
  "warehouse HTML pages when feature is off",
  { db: true },
  () => {
    it("answers 404 to staff and keeps 403 and login gates for outsiders", async () => {
      const { pool, room, tent } = await tentInPool();
      const { app, bin, listing } = room;
      const csrfToken = await formToken(app);
      await toggleFeature(app, csrfToken, "warehouse", false);

      const getPaths = [
        stockItems.LIST,
        `${stockItems.LIST}?location_id=abc`,
        `${stockItems.LIST}/new`,
        `${stockItems.LIST}/${tent.id}`,
        `${stockItems.LIST}/${tent.id}/edit`,
        `${stockItems.LIST}/${tent.id}/delete`,
        stockLocations.LIST,
        `${stockLocations.LIST}/new`,
        `${stockLocations.LIST}/${bin.id}`,
        `${stockLocations.LIST}/${bin.id}/edit`,
        `${stockLocations.LIST}/${bin.id}/delete`,
        POOLS_LIST,
        `${POOLS_LIST}/new`,
        `${POOLS_LIST}/${pool.id}`,
        `${POOLS_LIST}/${pool.id}/edit`,
        `${POOLS_LIST}/${pool.id}/delete`,
        "/admin/stock/labels",
        "/admin/stock/scanner",
      ];
      for (const path of getPaths) {
        expect([path, (await app.get(path)).status]).toEqual([path, 404]);
      }

      const postPaths = [
        stockItems.LIST,
        `${stockItems.LIST}/${tent.id}`,
        `${stockItems.LIST}/${tent.id}/status`,
        `${stockItems.LIST}/${tent.id}/note`,
        `${stockItems.LIST}/${tent.id}/attributes`,
        `${stockItems.LIST}/${tent.id}/delete`,
        stockLocations.LIST,
        `${stockLocations.LIST}/${bin.id}`,
        `${stockLocations.LIST}/${bin.id}/status`,
        `${stockLocations.LIST}/${bin.id}/delete`,
        POOLS_LIST,
        `${POOLS_LIST}/${pool.id}`,
        `${POOLS_LIST}/${pool.id}/delete`,
        `/admin/listing/${listing.id}/stock`,
        `/admin/listing/${listing.id}/stock/pools`,
      ];
      for (const path of postPaths) {
        const response = await app.postRaw(path, { csrfToken });
        expect([path, response.status]).toEqual([path, 404]);
      }

      const { cookie } = await createTestEditorSession();
      const editor = createApp(inProcess, cookie);
      const editorCsrf = await testCsrfToken();
      for (const path of [stockItems.LIST, stockLocations.LIST, POOLS_LIST]) {
        expect([path, (await editor.get(path)).status]).toEqual([path, 403]);
        expect([
          path,
          (await editor.postRaw(path, { csrfToken: editorCsrf })).status,
        ]).toEqual([path, 403]);
      }

      const anon = createApp(inProcess);
      for (const path of [stockItems.LIST, stockLocations.LIST, POOLS_LIST]) {
        const redirected = await anon.get(path);
        expect([path, redirected.status, redirected.location]).toEqual([
          path,
          302,
          `/admin?return_url=${encodeURIComponent(path)}`,
        ]);
      }
    });
  },
);
