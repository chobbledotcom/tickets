/**
 * Black-box tests for permanent warehouse QR tokens, authenticated scan
 * redirects, Label tabs, printable label sheets, and JSON API parity.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { openApi } from "#test/blackbox/seed.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import {
  addItem,
  itemBody,
  LIST,
  PATH,
  stockRoom,
} from "#test/blackbox/stock-items.ts";
import { addLocation } from "#test/blackbox/stock-locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const LABELS_HTML = "/admin/stock/labels";
const LABELS_API = "/api/admin/warehouse/labels";
const SCAN_API = "/api/admin/warehouse/scan";

type StockApiRow = {
  id: number;
  name: string;
  revision: number;
  scan_token: string;
  scan_token_index?: unknown;
  sku?: string;
  path?: string;
};

type LabelApiPayload = {
  labels: Array<{
    code: string;
    id: number;
    kind: string;
    name: string;
    scan_token: string;
    scan_url: string;
    subtitle: string;
    svg: string;
  }>;
  preset: {
    columns: number;
    height_mm: number;
    id: string;
    rows: number;
    width_mm: number;
  };
};

describeWithEnv(
  "blackbox > stock QR labels and scan tokens",
  { db: true },
  () => {
    it("keeps permanent scan tokens across SKU and location renames and redirects authenticated scans without leaking existence when logged out", async () => {
      const room = await stockRoom();
      const createdItem = (await room.api.post(PATH, itemBody(room))).body as {
        item: StockApiRow;
      };
      const item = createdItem.item;
      expect(item.scan_token).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(Object.keys(item)).not.toContain("scan_token_index");

      const createdLoc = (
        await room.api.get(`/api/admin/stock-locations/${room.bin.id}`)
      ).body as { location: StockApiRow };
      const loc = createdLoc.location;
      expect(loc.scan_token).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(Object.keys(loc)).not.toContain("scan_token_index");

      // Rename item SKU and location code; scan tokens stay unchanged.
      const renamedItem = await room.api.put(`${PATH}/${item.id}`, {
        revision: item.revision,
        sku: "TENT-RENAMED",
      });
      expect(renamedItem.status).toBe(200);
      expect((renamedItem.body as { item: StockApiRow }).item.scan_token).toBe(
        item.scan_token,
      );

      const renamedLoc = await room.api.put(
        `/api/admin/stock-locations/${loc.id}`,
        { code: "B9", revision: loc.revision },
      );
      expect(renamedLoc.status).toBe(200);
      expect(
        (renamedLoc.body as { location: StockApiRow }).location.scan_token,
      ).toBe(loc.scan_token);

      // Authenticated scan redirects resolve to the renamed records.
      const itemScanPath = `/admin/stock/scan/i/${item.scan_token}`;
      const locScanPath = `/admin/stock/scan/l/${loc.scan_token}`;
      const itemRedirect = await room.app.get(itemScanPath);
      expect(itemRedirect.status).toBe(302);
      expect(itemRedirect.headers.get("location")).toBe(
        `/admin/stock/items/${item.id}`,
      );
      const locRedirect = await room.app.get(locScanPath);
      expect(locRedirect.status).toBe(302);
      expect(locRedirect.headers.get("location")).toBe(
        `/admin/stock/locations/${loc.id}`,
      );

      // Unknown or malformed scan tokens answer 404 when signed in.
      expect(
        (await room.app.get("/admin/stock/scan/i/UnknownToken1234567890"))
          .status,
      ).toBe(404);
      expect((await room.app.get("/admin/stock/scan/i/bad!token")).status).toBe(
        404,
      );

      // Unauthenticated scan redirects to login identically whether the token exists or not.
      const anon = createApp(inProcess);
      const anonReal = await anon.get(itemScanPath);
      const anonFake = await anon.get(
        "/admin/stock/scan/i/UnknownToken1234567890",
      );
      expect(anonReal.status).toBe(302);
      expect(anonFake.status).toBe(302);
      expect(anonReal.headers.get("location")).toBe(
        `/admin?return_url=${encodeURIComponent(itemScanPath)}`,
      );
      expect(anonFake.headers.get("location")).toBe(
        `/admin?return_url=${encodeURIComponent("/admin/stock/scan/i/UnknownToken1234567890")}`,
      );

      // JSON scan API resolves full URL, compact token, SKU, and location path.
      const byUrl = await room.api.get(
        `${SCAN_API}?q=${encodeURIComponent(`https://example.com${itemScanPath}`)}`,
      );
      expect(byUrl.status).toBe(200);
      expect(byUrl.body).toMatchObject({
        code: "TENT-RENAMED",
        id: item.id,
        kind: "stock_item",
        path: `/admin/stock/items/${item.id}`,
        scan_token: item.scan_token,
      });

      const byCompact = await room.api.get(
        `${SCAN_API}?q=${encodeURIComponent(`whl:${loc.scan_token}`)}`,
      );
      expect(byCompact.status).toBe(200);
      expect(byCompact.body).toMatchObject({
        code: "B9",
        id: loc.id,
        kind: "stock_location",
      });

      const bySku = await room.api.get(`${SCAN_API}?q=tent-renamed`);
      expect(bySku.status).toBe(200);
      expect(bySku.body).toMatchObject({ id: item.id, kind: "stock_item" });

      const byPath = await room.api.get(`${SCAN_API}?q=b9`);
      expect(byPath.status).toBe(200);
      expect(byPath.body).toMatchObject({ id: loc.id, kind: "stock_location" });

      expect((await room.api.get(SCAN_API)).status).toBe(400);
      expect((await room.api.get(`${SCAN_API}?q=`)).status).toBe(400);
      expect((await room.api.get(`${SCAN_API}?q=whi:`)).status).toBe(400);
      expect((await room.api.get(`${SCAN_API}?q=NOPE-99`)).status).toBe(404);
      expect(
        (await room.api.get(`${SCAN_API}?q=whi:UnknownToken1234567890`)).status,
      ).toBe(404);
    });

    it("renders Label tabs and batch printable sheets across all sources and presets with HTML/API parity", async () => {
      const room = await stockRoom();
      const zone = await addLocation(room.api, ["zone", "Z1"]);
      const shelf = await addLocation(room.api, ["shelf", "S1", "Z1"]);
      const parent = await addItem(
        room.api,
        itemBody(room, {
          location_id: zone.id,
          name: "PA System",
          sku: "PA-01",
        }),
      );
      const mid = await addItem(
        room.api,
        itemBody(room, {
          item_kind: "accessory",
          location_id: shelf.id,
          name: "Mixer",
          sku: "MIX-01",
        }),
      );
      const shared = await addItem(
        room.api,
        itemBody(room, {
          item_kind: "accessory",
          location_id: shelf.id,
          name: "Power Lead",
          sku: "LEAD-01",
        }),
      );
      // Diamond kit DAG: PA -> Mixer -> Power Lead AND PA -> Power Lead.
      await room.api.post(`${PATH}/${parent.id}/accessories`, {
        accessory_item_id: mid.id,
      });
      await room.api.post(`${PATH}/${mid.id}/accessories`, {
        accessory_item_id: shared.id,
      });
      await room.api.post(`${PATH}/${parent.id}/accessories`, {
        accessory_item_id: shared.id,
      });

      // Label tab on item and location pages shows inline QR SVG and print links.
      const itemTab = (
        await room.app.get(`/admin/stock/items/${parent.id}/label`)
      ).html;
      expectIncludesAll(itemTab, [
        "<svg",
        "/admin/stock/scan/i/",
        `id=${parent.id}&amp;preset=a4_3x8&amp;source=item&amp;include_kit=1`,
        "Print item and kit",
      ]);
      const locTab = (
        await room.app.get(`/admin/stock/locations/${zone.id}/label`)
      ).html;
      expectIncludesAll(locTab, [
        "<svg",
        "/admin/stock/scan/l/",
        `id=${zone.id}&amp;preset=a4_3x8&amp;source=location&amp;include_children=1`,
        "Print location and inside locations",
      ]);

      // Single item and item + deduplicated DAG kit.
      const singleItemApi = await room.api.get(
        `${LABELS_API}?source=item&id=${parent.id}&preset=thermal_50x25`,
      );
      expect(singleItemApi.status).toBe(200);
      const singlePayload = singleItemApi.body as LabelApiPayload;
      expect(singlePayload.preset.id).toBe("thermal_50x25");
      expect(singlePayload.labels.map((l) => l.code)).toEqual(["PA-01"]);
      expect(singlePayload.labels[0]?.svg).toContain("<svg");

      const kitApi = await room.api.get(
        `${LABELS_API}?source=item&id=${parent.id}&include_kit=1`,
      );
      expect(kitApi.status).toBe(200);
      expect(
        (kitApi.body as LabelApiPayload).labels.map((l) => l.code),
      ).toEqual(["PA-01", "MIX-01", "LEAD-01"]);

      // Single location and location + child bins.
      const singleLocApi = await room.api.get(
        `${LABELS_API}?source=location&id=${zone.id}&preset=thermal_62x29`,
      );
      expect(singleLocApi.status).toBe(200);
      expect(
        (singleLocApi.body as LabelApiPayload).labels.map((l) => l.code),
      ).toEqual(["Z1"]);

      const treeLocApi = await room.api.get(
        `${LABELS_API}?source=location&id=${zone.id}&include_children=1`,
      );
      expect(treeLocApi.status).toBe(200);
      expect(
        (treeLocApi.body as LabelApiPayload).labels.map((l) => l.code),
      ).toEqual(["Z1", "Z1/S1"]);

      // All locations sheet (HTML + API).
      const allLocsHtml = (
        await room.app.get(`${LABELS_HTML}?source=locations&preset=a4_3x8`)
      ).html;
      expectIncludesAll(allLocsHtml, [
        'data-label-preset="a4_3x8"',
        "data-print-trigger",
        "Z1/S1",
        "B1",
        "Shelf",
      ]);
      const allLocsApi = await room.api.get(`${LABELS_API}?source=locations`);
      expect(allLocsApi.status).toBe(200);
      expect(
        (allLocsApi.body as LabelApiPayload).labels.length,
      ).toBeGreaterThanOrEqual(3);

      // Filtered items sheet preserves PR 4 filters from the stock list link.
      const filteredList = (
        await room.app.get(`${LIST}?location_id=${shelf.id}`)
      ).html;
      expect(filteredList).toContain(
        `href="/admin/stock/labels?location_id=${shelf.id}"`,
      );
      const filteredHtml = (
        await room.app.get(`${LABELS_HTML}?location_id=${shelf.id}`)
      ).html;
      expectIncludesAll(filteredHtml, ["MIX-01", "LEAD-01"]);
      expect(filteredHtml).not.toContain("PA-01");

      // Empty filtered sheet renders empty note cleanly.
      const emptyHtml = (await room.app.get(`${LABELS_HTML}?q=NO-MATCH`)).html;
      expect(emptyHtml).toContain("No labels to print.");

      // Validation & not-found parity across HTML and JSON API.
      expect((await room.app.get(`${LABELS_HTML}?preset=bad`)).status).toBe(
        400,
      );
      expect((await room.api.get(`${LABELS_API}?preset=bad`)).status).toBe(400);
      expect(
        (await room.app.get(`${LABELS_HTML}?source=item&id=99999`)).status,
      ).toBe(404);
      expect(
        (await room.api.get(`${LABELS_API}?source=item&id=99999`)).status,
      ).toBe(404);
      expect(
        (await room.api.get(`${LABELS_API}?source=location&id=99999`)).status,
      ).toBe(404);
      expect(
        (
          await room.api.get(
            `${LABELS_API}?source=location&id=99999&include_children=1`,
          )
        ).status,
      ).toBe(404);
      expect(
        (await room.api.get(`${LABELS_API}?source=item&id=99999&include_kit=1`))
          .status,
      ).toBe(404);
    });

    it("hides scan and label routes when warehouse is off", async () => {
      const app = await loggedIn();
      const api = await openApi(app);
      expect((await app.get(LABELS_HTML)).status).toBe(404);
      expect(
        (await app.get("/admin/stock/scan/i/UnknownToken1234567890")).status,
      ).toBe(404);
      expect((await api.get(LABELS_API)).status).toBe(403);
      expect((await api.get(`${SCAN_API}?q=PA-01`)).status).toBe(403);
    });
  },
);
