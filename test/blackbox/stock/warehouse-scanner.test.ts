/**
 * Black-box tests for the warehouse QR scanner (`/admin/stock/scanner`),
 * role-based scan redirects, `GET /api/admin/warehouse/inspect`, and
 * warehouse feature-off gates.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { childId, createdId, openApi } from "#test/blackbox/seed.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import { placeHold, releaseHold } from "#test/blackbox/stock/holds.ts";
import {
  addItem,
  itemBody,
  LIST,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import { createTestManagerSession } from "#test-utils/session.ts";

const SCANNER_HTML = "/admin/stock/scanner";
const RESERVED = `${LIST}?status=reserved`;
const INSPECT_API = "/api/admin/warehouse/inspect";
const SCAN_API = "/api/admin/warehouse/scan";

/** Count only the reads for the scan, not authentication or site settings. */
const inspectInOneRead = async <T>(
  attributes: boolean,
  inspect: () => Promise<T>,
): Promise<T> => {
  const queries: string[] = [];
  const restore = recordQueries(queries);
  try {
    const result = await inspect();
    const stockRead = /\b(?:FROM|JOIN) stock_(?:items|locations)\b/i;
    const optionRead =
      /\b(?:FROM|JOIN) attribute(?:s|_options|_option_links)\b/i;
    const reads = queries.filter(
      (sql) => stockRead.test(sql) || optionRead.test(sql),
    );
    expect(reads.map((sql) => optionRead.test(sql))).toEqual([attributes]);
    return result;
  } finally {
    restore();
  }
};

type InspectItemResponse = {
  allowed_events: string[];
  item: { id: number; revision: number; sku: string; status: string };
  kind: "stock_item";
};

type InspectLocationResponse = {
  allowed_events: string[];
  expected_items: Array<{ id: number; sku: string }>;
  kind: "stock_location";
};

describeWithEnv(
  "blackbox > warehouse QR scanner roles and inspect",
  { db: true },
  () => {
    it("enforces role boundaries on scanner pages, redirects, inspect, move, and retire", async () => {
      const room = await stockRoom();
      const bin2 = await addLocation(room.api, ["bin", "B2"]);
      const item = await addItem(
        room.api,
        itemBody(room, { name: "Speaker", sku: "SPK-01" }),
      );
      const fullItem = (await room.api.get(`${PATH}/${item.id}`)).body as {
        item: { revision: number; scan_token: string };
      };
      const fullLoc = (
        await room.api.get(`/api/admin/stock-locations/${bin2.id}`)
      ).body as { location: { scan_token: string } };

      const manager = createApp(inProcess, await createTestManagerSession());
      const scannerCookie = (await createTestScannerSession()).cookie;
      const scanner = createApp(inProcess, scannerCookie);
      const anon = createApp(inProcess);

      const ownerPage = await room.app.get(SCANNER_HTML);
      expect(ownerPage.status).toBe(200);
      expectIncludesAll(ownerPage.html, [
        "stock-scanner-root",
        "stock-scanner.js",
        'data-can-edit="true"',
        'data-initial-query=""',
        "Retire",
      ]);
      expect(ownerPage.html).not.toMatch(/value="(?:reserve|release)"/);
      const prefilledScanner = await room.app.get(`${SCANNER_HTML}?q=SPK-01`);
      expect(prefilledScanner.status).toBe(200);
      expect(prefilledScanner.html).toContain('data-initial-query="SPK-01"');

      const scannerPage = await scanner.get(SCANNER_HTML);
      expect(scannerPage.status).toBe(200);
      expectIncludesAll(scannerPage.html, [
        "stock-scanner-root",
        'data-can-edit="false"',
      ]);
      expect(scannerPage.html).not.toContain('value="retire"');
      expect(scannerPage.html).not.toContain('href="/admin/stock/items/new"');
      expect(scannerPage.html).not.toContain('href="/admin/stock/locations"');
      expect((await scanner.get(RESERVED)).status).toBe(403);

      const doorsPage = await scanner.get("/admin/scanner");
      expect(doorsPage.status).toBe(200);
      expect(doorsPage.html).toContain(SCANNER_HTML);

      const stockMenu = (await manager.get("/admin/stock/items")).html;
      expectIncludesAll(stockMenu, [
        'href="/admin/stock/items/new"',
        'href="/admin/stock/locations"',
        `href="${RESERVED}"`,
        `href="${SCANNER_HTML}"`,
      ]);
      expect((await manager.get(RESERVED)).html).toContain(
        "No stock is reserved.",
      );
      const locations = (await manager.get("/admin/stock/locations")).html;
      expect(locations).toContain('href="/admin/stock/locations/new"');

      const itemScan = `/admin/stock/scan/i/${fullItem.item.scan_token}`;
      const locScan = `/admin/stock/scan/l/${fullLoc.location.scan_token}`;
      expect((await manager.get(itemScan)).headers.get("location")).toBe(
        `/admin/stock/items/${item.id}`,
      );
      expect((await manager.get(locScan)).headers.get("location")).toBe(
        `/admin/stock/locations/${bin2.id}`,
      );
      expect((await scanner.get(itemScan)).headers.get("location")).toBe(
        `/admin/stock/scanner?q=${encodeURIComponent(`whi:${fullItem.item.scan_token}`)}`,
      );
      expect((await scanner.get(locScan)).headers.get("location")).toBe(
        `/admin/stock/scanner?q=${encodeURIComponent(`whl:${fullLoc.location.scan_token}`)}`,
      );

      const staffInspect = (
        await room.api.get(`${INSPECT_API}?kind=stock_item&id=${item.id}`)
      ).body as InspectItemResponse;
      expect(staffInspect.kind).toBe("stock_item");
      expect(staffInspect.allowed_events).toContain("retire");

      const scannerInspectRes = await inspectInOneRead(false, () =>
        scanner.get(`${INSPECT_API}?kind=stock_item&id=${item.id}`),
      );
      expect(scannerInspectRes.status).toBe(200);
      const scannerInspect = JSON.parse(
        scannerInspectRes.html,
      ) as InspectItemResponse;
      expect(scannerInspect.allowed_events).not.toContain("retire");
      expect(scannerInspect.allowed_events).toContain("check_out");
      expect(scannerInspect).toMatchObject({ attributes: [] });

      const hold = await placeHold(room.api, item, "Private name");
      const scannerLocRes = await inspectInOneRead(false, () =>
        scanner.get(`${INSPECT_API}?kind=stock_location&id=${room.bin.id}`),
      );
      expect(scannerLocRes.status).toBe(200);
      const scannerLoc = JSON.parse(
        scannerLocRes.html,
      ) as InspectLocationResponse;
      expect(scannerLoc.allowed_events).toEqual([]);
      expect(scannerLoc.expected_items).toMatchObject([
        { id: item.id, sku: "SPK-01", status: "reserved" },
      ]);
      expect(scannerLocRes.html).not.toContain("attribute_option_ids");

      const csrfMatch = scannerPage.html.match(
        /<meta name="csrf-token" content="([^"]+)"/,
      );
      const scannerCsrf = csrfMatch?.[1] ?? "";
      const scannerPost = async (path: string, body: unknown) => {
        const res = await scanner.target(
          new Request(`http://localhost${path}`, {
            body: JSON.stringify(body),
            headers: {
              "content-type": "application/json",
              cookie: scannerCookie,
              host: "localhost",
              "x-csrf-token": scannerCsrf,
            },
            method: "POST",
          }),
        );
        return { body: await res.json(), status: res.status };
      };

      const scannerRetire = await scannerPost(`${PATH}/${item.id}/transition`, {
        event: "retire",
        idempotency_key: "scan-retire-refused-1",
        revision: fullItem.item.revision,
      });
      expect(scannerRetire.status).toBe(403);

      const snapshot = await inspectInOneRead(false, () =>
        room.api.get(`${PATH}/${item.id}`),
      );
      expect(snapshot.body).toEqual({ item: { ...item, status: "reserved" } });
      for (const code of [item.sku, `whi:${fullItem.item.scan_token}`]) {
        const scan = await scanner.get(
          `${SCAN_API}?q=${encodeURIComponent(code)}`,
        );
        expect(JSON.parse(scan.html)).toMatchObject({
          id: item.id,
          kind: "stock_item",
          status: "reserved",
        });
        expect(scan.html).not.toContain("Private name");
      }
      const held = await inspectInOneRead(false, () =>
        scanner.get(`${INSPECT_API}?kind=stock_item&id=${item.id}`),
      );
      expect(held.html).not.toContain("Private name");
      expect(held.html).not.toContain("attribute_option_ids");
      expect(JSON.parse(held.html)).toMatchObject({
        allowed_events: [
          "start_maintenance",
          "report_damaged",
          "report_missing",
        ],
        attributes: [],
        item: { id: item.id, revision: item.revision, status: "reserved" },
      });
      for (const [event, status] of [
        ["reserve", 400],
        ["release", 400],
        ["check_out", 409],
      ] as const) {
        const denied = await scannerPost(`${PATH}/${item.id}/transition`, {
          event,
          idempotency_key: `scan-denied-${event}`,
          revision: item.revision,
        });
        expect(denied.status).toBe(status);
      }

      const scannerMove = await scannerPost(`${PATH}/${item.id}/move`, {
        idempotency_key: "scan-move-allowed-1",
        location_id: bin2.id,
        revision: fullItem.item.revision,
      });
      const movedRev = item.revision + 1;
      expect(scannerMove).toMatchObject({
        body: { item: { id: item.id, revision: movedRev, status: "reserved" } },
        status: 200,
      });

      expect(savedItem(scannerMove)).not.toHaveProperty("attribute_option_ids");
      expect((await releaseHold(room.api, hold)).status).toBe(200);
      const scannerCheckout = await scannerPost(
        `${PATH}/${item.id}/transition`,
        {
          event: "check_out",
          idempotency_key: "scan-checkout-allowed-1",
          revision: movedRev,
        },
      );
      expect(scannerCheckout.status).toBe(200);

      expect((await anon.get(SCANNER_HTML)).status).toBe(302);
      expect(
        (await anon.get(`${INSPECT_API}?kind=stock_item&id=${item.id}`)).status,
      ).toBe(401);

      expect((await room.api.get(INSPECT_API)).status).toBe(400);
      expect(
        (await room.api.get(`${INSPECT_API}?kind=bogus&id=1`)).status,
      ).toBe(400);
      expect(
        (await room.api.get(`${INSPECT_API}?kind=stock_item&id=0`)).status,
      ).toBe(400);
      expect(
        (await room.api.get(`${INSPECT_API}?kind=stock_item&id=99999`)).status,
      ).toBe(404);
      expect(
        (await room.api.get(`${INSPECT_API}?kind=stock_location&id=99999`))
          .status,
      ).toBe(404);
    });

    it("returns attributes, kit accessories, and SKU-sorted bin items from inspect", async () => {
      const room = await stockRoom();
      await room.app.submit("/admin/features/attributes", { enabled: "true" });
      // Display order differs from option id order.
      const attribute = (name: string) =>
        createdId(room.api, "/api/admin/attributes", "attribute", {
          name,
          scope: "all",
        });
      const option = (id: number, text: string) =>
        childId(
          room.api,
          `/api/admin/attributes/${id}/options`,
          "attribute",
          "options",
          { text },
        );
      const finish = await attribute("Finish");
      const voltage = await attribute("Voltage");
      const optionId = await option(voltage, "240V");
      const secondOptionId = await option(finish, "Matte");
      const bin = await addLocation(room.api, ["bin", "Z9"], {
        attribute_option_ids: [optionId],
        name: "Rack Z9",
      });
      const parent = await addItem(
        room.api,
        itemBody(room, {
          attribute_option_ids: [secondOptionId, optionId],
          location_id: bin.id,
          name: "Powered Speaker",
          sku: "Z-SPK",
        }),
      );
      const cable = await addItem(
        room.api,
        itemBody(room, {
          item_kind: "accessory",
          location_id: bin.id,
          name: "IEC Lead",
          sku: "A-CABLE",
        }),
      );
      const attach = await room.api.post(`${PATH}/${parent.id}/accessories`, {
        accessory_item_id: cable.id,
        packed_inside_parent: true,
        quantity_required: 1,
        required_in_kit: true,
      });
      expect(attach.status).toBe(201);
      await placeHold(room.api, cable);

      const inspectedItem = (
        await inspectInOneRead(true, () =>
          room.api.get(`${INSPECT_API}?kind=stock_item&id=${parent.id}`),
        )
      ).body as {
        accessories: Array<{ accessory_item_id: number; sku: string }>;
        attributes: Array<{ attribute_name: string; option_text: string }>;
        item: { attribute_option_ids: number[] };
      };
      expect(inspectedItem.attributes).toEqual([
        { attribute_name: "Finish", option_text: "Matte" },
        { attribute_name: "Voltage", option_text: "240V" },
      ]);
      expect(inspectedItem.item.attribute_option_ids).toEqual([
        optionId,
        secondOptionId,
      ]);
      expect(inspectedItem.accessories.map((a) => a.sku)).toEqual(["A-CABLE"]);
      expect(inspectedItem).toMatchObject({
        accessories: [{ status: "reserved" }],
        kit_summary: { readiness: { reserved_count: 1 } },
      });

      const inspectedLoc = (
        await inspectInOneRead(true, () =>
          room.api.get(`${INSPECT_API}?kind=stock_location&id=${bin.id}`),
        )
      ).body as {
        expected_items: Array<{ sku: string }>;
        location: { attribute_option_ids: number[] };
      };
      expect(inspectedLoc.expected_items.map((row) => row.sku)).toEqual([
        "A-CABLE",
        "Z-SPK",
      ]);
      expect(inspectedLoc.location.attribute_option_ids).toEqual([optionId]);
      expect(inspectedLoc.expected_items).toMatchObject([
        { status: "reserved" },
        { status: "available" },
      ]);
    });

    it("hides warehouse scanner routes when warehouse feature is off", async () => {
      const app = await loggedIn();
      const api = await openApi(app);
      expect((await app.get(SCANNER_HTML)).status).toBe(404);
      expect((await app.get("/admin/scanner")).html).not.toContain(
        SCANNER_HTML,
      );
      expect(
        (await api.get(`${INSPECT_API}?kind=stock_item&id=1`)).status,
      ).toBe(403);
      expect((await api.get(`${SCAN_API}?q=X`)).status).toBe(403);
      expect(
        (
          await api.post(`${PATH}/1/move`, {
            location_id: 1,
            revision: 1,
          })
        ).status,
      ).toBe(403);
    });
  },
);
