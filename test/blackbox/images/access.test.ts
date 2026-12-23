import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createSessionApi } from "#test/blackbox/api.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { openShop, uploadImage } from "#test/blackbox/seed.ts";
import { followTo, formToken } from "#test/blackbox/settings.ts";
import {
  seedSitePage,
  seedStockItem,
  seedStockLocation,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

const SITE_BLOCKED =
  "This image is used by public site content — only site editors can manage it.";
const WAREHOUSE_BLOCKED =
  "This image is used by warehouse stock — only staff can manage it.";

describeWithEnv(
  "blackbox > item image access boundaries",
  { db: true, storage: "local" },
  () => {
    it("blocks managers from attaching site images and editors from attaching warehouse images", async () => {
      const { api, app } = await openShop();
      const ownerCsrf = await formToken(app);
      const pageId = await seedSitePage(api, "About", "about");
      const locationId = await seedStockLocation(api, "BIN-1", "Shelf 1");
      const itemId = await seedStockItem(api, locationId, "SKU-1", "Widget");

      const siteImage = await uploadImage(api, "Site Hero");
      const warehouseImage = await uploadImage(api, "Shelf Photo");
      const sharedImage = await uploadImage(api, "Shared Photo");

      const linkSite = await app.postRaw(`/admin/site/pages/${pageId}/images`, {
        csrfToken: ownerCsrf,
        imageIds: String(siteImage.id),
      });
      await followTo(
        app,
        linkSite,
        `/admin/site/pages/${pageId}/images`,
        "Images updated",
      );

      const linkWarehouse = await api.put(
        `/api/admin/stock-items/${itemId}/images`,
        { image_ids: [warehouseImage.id] },
      );
      expect(linkWarehouse.status).toBe(200);

      const managerCookie = await createTestManagerSession();
      const managerApp = createApp(inProcess, managerCookie);
      const managerCsrf = await formToken(
        managerApp,
        `/admin/stock/items/${itemId}/images`,
      );
      const managerApi = createSessionApi(
        inProcess,
        managerCookie,
        managerCsrf,
      );

      for (const path of [
        `/api/admin/stock-items/${itemId}/images`,
        `/api/admin/stock-locations/${locationId}/images`,
      ]) {
        const res = await managerApi.put(path, { image_ids: [siteImage.id] });
        expect(res.status, path).toBe(403);
        expect(res.body, path).toEqual({ error: SITE_BLOCKED });
      }

      const managerHtml = await managerApp.postRaw(
        `/admin/stock/items/${itemId}/images`,
        { csrfToken: managerCsrf, imageIds: String(siteImage.id) },
      );
      await followTo(
        managerApp,
        managerHtml,
        `/admin/stock/items/${itemId}/images`,
        SITE_BLOCKED,
        "error",
      );

      const editorApp = createApp(
        inProcess,
        (await createTestEditorSession()).cookie,
      );
      const editorCsrf = await formToken(
        editorApp,
        `/admin/site/pages/${pageId}/images`,
      );
      const editorHtml = await editorApp.postRaw(
        `/admin/site/pages/${pageId}/images`,
        { csrfToken: editorCsrf, imageIds: String(warehouseImage.id) },
      );
      await followTo(
        editorApp,
        editorHtml,
        `/admin/site/pages/${pageId}/images`,
        WAREHOUSE_BLOCKED,
        "error",
      );

      // Existing links stayed intact and an unblocked image can still be attached.
      const itemImages = await api.get(
        `/api/admin/stock-items/${itemId}/images`,
      );
      expect(
        (itemImages.body as { images: { id: number }[] }).images.map(
          (img) => img.id,
        ),
      ).toEqual([warehouseImage.id]);

      const allowed = await managerApi.put(
        `/api/admin/stock-locations/${locationId}/images`,
        { image_ids: [sharedImage.id] },
      );
      expect(allowed.status).toBe(200);
    });
  },
);
